import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // Lazy import to avoid filesystem ops at module load time.
    const { autopilot } = await import('@/lib/autopilot');

    const markets = autopilot?.markets ?? [];
    // lastScan is a getter on the class (returns number | null).
    const lastScan = autopilot?.lastScan ?? null;

    return NextResponse.json({ markets, lastScan });
  } catch (err) {
    console.error('[scanner] GET error:', err);
    return NextResponse.json({ markets: [], lastScan: null });
  }
}
