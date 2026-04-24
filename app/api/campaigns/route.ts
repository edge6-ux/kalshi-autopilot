import { NextRequest, NextResponse } from 'next/server';
import { getCampaigns, createCampaign } from '@/lib/campaigns';
import type { CampaignConfig, CampaignMode } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json({ campaigns: getCampaigns() });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as { name?: string; config?: Partial<CampaignConfig & { liveTradingEnabled?: boolean }> };
    const { name, config } = body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: 'name is required' }, { status: 400 });
    }

    const validModes: CampaignMode[] = ['observe', 'demo', 'live'];
    const mode: CampaignMode =
      config?.mode && validModes.includes(config.mode)
        ? config.mode
        : config?.liveTradingEnabled ? 'live' : 'demo'; // backward compat

    const fullConfig: CampaignConfig = {
      budget: config?.budget ?? 1000,
      aggressionLevel: Math.min(5, Math.max(1, config?.aggressionLevel ?? 2)),
      stopLossPct: config?.stopLossPct ?? 0.4,
      takeProfitPct: config?.takeProfitPct ?? 0.8,
      mode,
      ...(config?.durationHours && config.durationHours > 0
        ? { durationHours: config.durationHours }
        : {}),
    };

    const campaign = createCampaign(name.trim(), fullConfig);
    return NextResponse.json({ campaign }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
