import { NextResponse } from 'next/server';
import { kalshi } from '@/lib/kalshi-client';

export const dynamic = 'force-dynamic';

export async function GET() {
  const results: Record<string, unknown> = {};

  const keyId = process.env.KALSHI_API_KEY ?? '';
  const hasPrivateKey = !!(process.env.KALSHI_PRIVATE_KEY);

  results['config'] = {
    keyId: keyId ? `${keyId.slice(0, 8)}…` : '(not set)',
    hasPrivateKey,
    base: process.env.KALSHI_API_BASE,
  };

  // Test public read (no auth needed)
  try {
    const markets = await kalshi.getMarkets({ status: 'open', limit: 1 });
    results['GET /markets'] = { ok: true, count: markets.markets.length };
  } catch (e) { results['GET /markets'] = { error: String(e) }; }

  // Test authenticated read
  try {
    const positions = await kalshi.getPositions();
    results['GET /portfolio/positions'] = { ok: true, count: positions.length };
  } catch (e) { results['GET /portfolio/positions'] = { error: String(e) }; }

  return NextResponse.json(results);
}
