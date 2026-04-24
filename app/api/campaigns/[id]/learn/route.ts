import { NextRequest, NextResponse } from 'next/server';
import { getCampaign, toggleLearningBase } from '@/lib/campaigns';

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
    const updated = toggleLearningBase(params.id);
    return NextResponse.json({ campaign: updated, learningBase: updated.learningBase });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
