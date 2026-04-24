import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { marketReporter } = await import('@/lib/market-reporter');

    // Auto-start the reporter if it isn't running yet.
    if (!marketReporter.isRunning()) {
      marketReporter.start();
    }

    const report = marketReporter.getLatestReport();
    return NextResponse.json({ report, isRunning: marketReporter.isRunning() });
  } catch (err) {
    return NextResponse.json({ report: null, isRunning: false, error: String(err) });
  }
}
