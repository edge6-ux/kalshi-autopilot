// Manually close an open trade. Fetches live price, submits sell order in live mode,
// then records the close.
import { NextRequest, NextResponse } from 'next/server';
import { getCampaign, closeCampaignTrade } from '@/lib/campaigns';
import { kalshi, KalshiError } from '@/lib/kalshi-client';
import { emit } from '@/lib/events';

export const dynamic = 'force-dynamic';

export async function POST(
  _req: NextRequest,
  { params }: { params: { id: string; tradeId: string } },
) {
  try {
    const campaign = getCampaign(params.id);
    if (!campaign) {
      return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
    }

    const trade = campaign.trades.find((t) => t.id === params.tradeId);
    if (!trade) {
      return NextResponse.json({ error: 'Trade not found' }, { status: 404 });
    }
    if (trade.status === 'closed') {
      return NextResponse.json({ error: 'Trade is already closed' }, { status: 400 });
    }

    // Get live exit price from orderbook.
    let exitPrice = trade.entryPrice; // fallback to entry if orderbook unavailable
    try {
      const ob = await kalshi.getOrderbook(trade.ticker);
      const levels = trade.side === 'yes' ? ob.yes : ob.no;
      const sorted = [...levels].sort((a, b) => b.price - a.price);
      if (sorted[0]?.price) exitPrice = sorted[0].price;
    } catch {
      // use entry price as fallback
    }

    // Live mode: submit sell order to Kalshi.
    if (campaign.config.mode === 'live') {
      try {
        await kalshi.placeOrder({
          ticker: trade.ticker,
          action: 'sell',
          side: trade.side,
          type: 'market',
          count: trade.count,
        });
      } catch (err) {
        const msg = err instanceof KalshiError ? err.message : String(err);
        return NextResponse.json({ error: `Sell order failed: ${msg}` }, { status: 502 });
      }
    }

    const closed = closeCampaignTrade(params.id, params.tradeId, exitPrice, 'manual');
    emit('trade:closed', { trade: closed, pnl: closed.pnl ?? 0 });
    emit('session:updated', { campaignId: params.id });

    return NextResponse.json({ trade: closed });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
