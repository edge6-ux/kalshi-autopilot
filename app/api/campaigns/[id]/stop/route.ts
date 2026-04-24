import { NextRequest, NextResponse } from 'next/server';
import { pauseCampaign, getCampaign } from '@/lib/campaigns';

export const dynamic = 'force-dynamic';

export async function POST(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const campaign = getCampaign(params.id);
    if (!campaign) {
      return NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
    }

    const { autopilot } = await import('@/lib/autopilot');
    autopilot.stop(params.id, 'manual');

    const paused = pauseCampaign(params.id, 'paused');
    return NextResponse.json({ campaign: paused, isRunning: autopilot.isRunning() });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
