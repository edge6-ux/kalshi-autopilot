import { NextRequest, NextResponse } from 'next/server';
import { getCampaign } from '@/lib/campaigns';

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
    if (campaign.status !== 'active') {
      return NextResponse.json({ error: 'Campaign is not active' }, { status: 400 });
    }

    const { autopilot } = await import('@/lib/autopilot');
    if (!autopilot.isRunning(params.id)) {
      return NextResponse.json({ error: 'Autopilot is not running for this campaign' }, { status: 400 });
    }

    autopilot.forceOpusRun(params.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
