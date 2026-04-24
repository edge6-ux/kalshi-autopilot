import { NextRequest, NextResponse } from 'next/server';
import { startCampaign, getCampaign } from '@/lib/campaigns';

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

    const started = startCampaign(params.id);
    const { autopilot } = await import('@/lib/autopilot');
    autopilot.start(params.id);

    return NextResponse.json({ campaign: started, isRunning: autopilot.isRunning() });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
