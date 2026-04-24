// Autopilot control endpoint. Supports campaign-aware start (preferred)
// and legacy session-based start (scanner page backward compat).

import { NextRequest, NextResponse } from 'next/server';
import {
  getActiveCampaign,
  createCampaign,
  startCampaign,
  pauseCampaign,
} from '@/lib/campaigns';

export const dynamic = 'force-dynamic';

type Action = 'start' | 'stop' | 'enable-live' | 'disable-live';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      action: Action;
      campaignId?: string;
      config?: { budget?: number; aggressionLevel?: number; stopLossPct?: number; takeProfitPct?: number };
    };
    const { action, campaignId, config } = body;

    const { autopilot } = await import('@/lib/autopilot');

    switch (action) {
      case 'start': {
        let id = campaignId;

        if (!id) {
          // Legacy path: scanner page passes a config object without a campaign.
          // Re-use the active campaign, or create an auto-campaign.
          const active = getActiveCampaign();
          if (active) {
            id = active.id;
          } else {
            const auto = createCampaign('Auto Session', {
              budget: config?.budget ?? 1000,
              aggressionLevel: config?.aggressionLevel ?? 2,
              stopLossPct: config?.stopLossPct ?? 0.4,
              takeProfitPct: config?.takeProfitPct ?? 0.8,
              mode: 'demo',
            });
            id = auto.id;
          }
        }

        startCampaign(id);
        autopilot.start(id);
        break;
      }

      case 'stop': {
        const activeId = autopilot.activeCampaignId;
        autopilot.stop('manual');
        if (activeId) pauseCampaign(activeId, 'paused');
        break;
      }

      case 'enable-live':
      case 'disable-live':
        // Live trading is now a per-campaign config field.
        // These legacy actions are no-ops — configure via the campaign form.
        break;
    }

    return NextResponse.json({
      success: true,
      isRunning: autopilot.isRunning(),
      activeCampaignId: autopilot.activeCampaignId,
    });
  } catch (err) {
    console.error('[autopilot] POST error:', err);
    return NextResponse.json({ error: 'Autopilot action failed' }, { status: 500 });
  }
}
