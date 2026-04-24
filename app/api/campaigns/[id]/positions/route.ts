// Returns open trades for a campaign enriched with live orderbook prices.
import { NextRequest, NextResponse } from 'next/server';
import { getCampaign } from '@/lib/campaigns';
import { kalshi } from '@/lib/kalshi-client';
import type { Trade } from '@/lib/types';

export const dynamic = 'force-dynamic';

export interface EnrichedPosition {
  trade: Trade;
  currentPrice: number | null; // cents, best bid on the held side
  unrealizedPnl: number | null; // dollars
}

function bestBid(yes: { price: number }[], no: { price: number }[], side: 'yes' | 'no'): number | null {
  const levels = side === 'yes' ? yes : no;
  if (!levels?.length) return null;
  const sorted = [...levels].sort((a, b) => b.price - a.price);
  return typeof sorted[0]?.price === 'number' ? sorted[0].price : null;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const campaign = getCampaign(params.id);
    if (!campaign) {
      return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
    }

    const openTrades = campaign.trades.filter((t) => t.status === 'open');
    const positions: EnrichedPosition[] = [];

    for (const trade of openTrades) {
      let currentPrice: number | null = null;
      try {
        const ob = await kalshi.getOrderbook(trade.ticker);
        currentPrice = bestBid(ob.yes, ob.no, trade.side);
      } catch {
        // leave currentPrice null — still return the trade
      }

      const unrealizedPnl =
        currentPrice !== null
          ? ((currentPrice - trade.entryPrice) * trade.count) / 100
          : null;

      positions.push({ trade, currentPrice, unrealizedPnl });
    }

    return NextResponse.json({ positions });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
