import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { getSession } = await import('@/lib/session');
    const state = getSession();
    return NextResponse.json(state);
  } catch (err) {
    console.error('[session] GET error:', err);
    return NextResponse.json({ error: 'Failed to read session' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      budget?: number;
      aggressionLevel?: number;
      categoryFilter?: string;
      stopLossPct?: number;
      takeProfitPct?: number;
    };

    // --- Validation ---
    if (body.aggressionLevel !== undefined) {
      const agg = body.aggressionLevel;
      if (!Number.isInteger(agg) || agg < 1 || agg > 5) {
        return NextResponse.json(
          { error: 'aggressionLevel must be an integer between 1 and 5' },
          { status: 400 },
        );
      }
    }

    if (body.budget !== undefined) {
      if (typeof body.budget !== 'number' || body.budget <= 0) {
        return NextResponse.json(
          { error: 'budget must be a positive number' },
          { status: 400 },
        );
      }
    }

    const VALID_CATEGORIES = new Set(['all', 'sports', 'econ', 'politics', 'weather']);
    if (body.categoryFilter !== undefined && !VALID_CATEGORIES.has(body.categoryFilter)) {
      return NextResponse.json(
        { error: `categoryFilter must be one of: ${[...VALID_CATEGORIES].join(', ')}` },
        { status: 400 },
      );
    }

    const { updateConfig } = await import('@/lib/session');

    const updated = updateConfig({
      ...(body.budget !== undefined && { budget: body.budget }),
      ...(body.aggressionLevel !== undefined && { aggressionLevel: body.aggressionLevel }),
      ...(body.categoryFilter !== undefined && {
        // Cast validated — we checked the set above.
        categoryFilter: body.categoryFilter as import('@/lib/types').CategoryFilter,
      }),
      ...(body.stopLossPct !== undefined && { stopLossPct: body.stopLossPct }),
      ...(body.takeProfitPct !== undefined && { takeProfitPct: body.takeProfitPct }),
    });

    return NextResponse.json(updated);
  } catch (err) {
    console.error('[session] POST error:', err);
    return NextResponse.json({ error: 'Failed to update session' }, { status: 500 });
  }
}
