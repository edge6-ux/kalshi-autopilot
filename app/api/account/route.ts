import { NextResponse } from 'next/server';
import { kalshi, KalshiError } from '@/lib/kalshi-client';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { balance, portfolioValue } = await kalshi.getBalance();
    return NextResponse.json({ balance, portfolioValue });
  } catch (err) {
    const status = err instanceof KalshiError ? err.status : 0;
    // 401/403 means no live API key — return nulls so the UI degrades gracefully
    if (status === 401 || status === 403 || status === 0) {
      return NextResponse.json({ balance: null, portfolioValue: null });
    }
    return NextResponse.json({ balance: null, portfolioValue: null, error: String(err) });
  }
}
