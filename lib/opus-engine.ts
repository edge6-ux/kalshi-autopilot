// Opus trading intelligence. Reads Haiku's market report (not raw data) so
// it only fires when actionable — on campaign launch, once every 15 minutes
// while a campaign is active, and after each trade closes to update memory.

import Anthropic from '@anthropic-ai/sdk';
import type { Campaign, Trade, OpusDecision, MarketReport } from './types';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = 'claude-opus-4-7';

export interface OpusTradeDecision {
  ticker: string;
  side: 'yes' | 'no';
  confidence: number; // 0–100
  reasoning: string;
}

export interface OpusCloseDecision {
  ticker: string;
  reasoning: string;
}

export interface OpusScanResult {
  decisions: OpusTradeDecision[];
  closes: OpusCloseDecision[];
  updatedMemory: string;
  opusDecision: OpusDecision;
}

// ---------------------------------------------------------------------------
// Prompt helpers
// ---------------------------------------------------------------------------

const TRADER_SYSTEM = `You are an expert prediction market trader on Kalshi. You trade across all market categories — crypto price levels, sports outcomes, political events, economic indicators, and more. You think probabilistically, adapt quickly from outcomes, and make precise, decisive trading calls. You reason about market microstructure, time-to-expiry dynamics, and category-specific factors. You are direct and avoid hedging language.`;

const LEARNER_SYSTEM = `You are an expert prediction market trader maintaining a living strategy document. After each trade outcome, you update your notes concisely — preserving what works, discarding what doesn't, and building a compounding edge.`;

function formatReport(report: MarketReport): string {
  const age = Math.round((Date.now() - report.generatedAt) / 60_000);
  const lines: string[] = [
    `Market Intelligence Report (${age}min old, scan #${report.scanCount})`,
    ``,
    `NARRATIVE: ${report.narrative}`,
    ``,
    `STATS: ${report.totalMarkets} markets | ${report.marketsExpiringIn4h} expiring <4h | avg spread ${report.avgSpread}¢`,
  ];

  if (report.notable.length > 0) {
    lines.push(``, `NOTABLE:`);
    for (const n of report.notable) lines.push(`  • ${n}`);
  }

  if (report.topOpportunities.length > 0) {
    lines.push(``, `TOP OPPORTUNITIES:`);
    for (const opp of report.topOpportunities) {
      lines.push(
        ``,
        `${opp.ticker} — ${opp.title}`,
        `  Signal: ${opp.signalSide.toUpperCase()} | Score: ${opp.score}/100 | YES mid: ${opp.yesMid}¢ (spread ${opp.spread}¢)`,
        `  Volume 24h: ${opp.volume24h} | Expires in: ${opp.hoursToExpiry.toFixed(1)}h`,
        `  Why: ${opp.keyReason}`,
      );
    }
  }

  return lines.join('\n');
}

function formatRecentOutcomes(campaign: Campaign, limit = 8): string {
  const closed = [...campaign.trades]
    .filter((t) => t.status === 'closed')
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
    .slice(0, limit);

  if (!closed.length) return 'No closed trades yet.';

  return closed.map((t) => {
    const holdH = t.closedAt
      ? ((t.closedAt - t.openedAt) / 3_600_000).toFixed(1)
      : '?';
    const pnl = t.pnl ?? 0;
    return `${t.ticker} ${t.side.toUpperCase()} ${t.entryPrice}¢→${t.exitPrice ?? '?'}¢ | ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} | ${holdH}h | ${t.exitReason}`;
  }).join('\n');
}

function formatOpenPositions(campaign: Campaign): string {
  const open = campaign.trades.filter((t) => t.status === 'open');
  if (!open.length) return 'None.';
  return open.map((t) => {
    const holdH = ((Date.now() - t.openedAt) / 3_600_000).toFixed(1);
    return `${t.ticker} ${t.side.toUpperCase()} @ ${t.entryPrice}¢ | held ${holdH}h | entry score ${t.entryScore}`;
  }).join('\n');
}

// ---------------------------------------------------------------------------
// Public: analyze the Haiku market report and decide entries
// ---------------------------------------------------------------------------

export async function analyzeReport(
  report: MarketReport,
  campaign: Campaign,
  globalMemo?: string,
): Promise<OpusScanResult> {
  const openCount = campaign.trades.filter((t) => t.status === 'open').length;
  const maxPositions = campaign.config.aggressionLevel;
  const slotsAvailable = Math.max(0, maxPositions - openCount);
  const budgetRemaining = campaign.config.budget - campaign.openExposure;

  const aggressionLabel: Record<number, string> = {
    1: 'Very conservative — highest confidence only',
    2: 'Conservative — strong signals required',
    3: 'Moderate — balanced risk/reward',
    4: 'Aggressive — calculated risks welcome',
    5: 'Very aggressive — maximize activity, actively manage positions',
  };

  const userPrompt = `## Your Strategy Memory
${campaign.opusMemory || 'No strategy notes yet — this is your first look at the market. Form your initial thesis.'}${globalMemo ? `\n\n## Global Learning Base (synthesized from exemplary campaigns)\n${globalMemo}` : ''}

## Campaign State
- Budget remaining: $${budgetRemaining.toFixed(2)} of $${campaign.config.budget}
- Aggression level: ${campaign.config.aggressionLevel}/5 — ${aggressionLabel[campaign.config.aggressionLevel] ?? ''}
- Slots available for new positions: ${slotsAvailable} of ${maxPositions}
- Stop loss: ${(campaign.config.stopLossPct * 100).toFixed(0)}% | Take profit: ${(campaign.config.takeProfitPct * 100).toFixed(0)}%

## Current Open Positions
${formatOpenPositions(campaign)}

## Recent Trade Outcomes
${formatRecentOutcomes(campaign)}

## Haiku Market Intelligence
${formatReport(report)}

## Instructions
You have two tasks: manage existing positions and open new ones.

**Closes**: If any open position's thesis has been invalidated, conditions have materially changed, or a better opportunity warrants rotating capital — close it. Be decisive. The stop-loss/take-profit system handles routine exits; use closes only when early exit is clearly the right call.

**New entries**: Open up to ${slotsAvailable} new position(s) from the top opportunities. Quality over quantity.

JSON only — no markdown:
{
  "closes": [
    { "ticker": "TICKER", "reasoning": "Why to exit now, not wait for SL/TP." }
  ],
  "decisions": [
    {
      "ticker": "TICKER",
      "side": "yes",
      "confidence": 75,
      "reasoning": "One or two sentences."
    }
  ],
  "strategyUpdate": "Updated strategy notes (plain text, max 500 words). Specific patterns, not generic advice. Preserve what works."
}

Empty arrays if nothing is warranted. Closes before decisions.`;

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 2200,
    system: [
      { type: 'text', text: TRADER_SYSTEM, cache_control: { type: 'ephemeral' } },
    ] as Anthropic.Messages.TextBlockParam[],
    messages: [{ role: 'user', content: userPrompt }],
  });

  const text = response.content[0]?.type === 'text' ? response.content[0].text : '{}';

  let parsed: { decisions?: OpusTradeDecision[]; closes?: OpusCloseDecision[]; strategyUpdate?: string };
  try {
    const match = text.match(/\{[\s\S]*\}/);
    parsed = match ? JSON.parse(match[0]) : {};
  } catch (err) {
    throw new Error(`Opus parse error: ${(err as Error).message} | raw: ${text.slice(0, 200)}`);
  }

  const decisions = (parsed.decisions ?? []).filter(
    (d) => d.ticker && (d.side === 'yes' || d.side === 'no'),
  );

  const closes = (parsed.closes ?? []).filter((c) => c.ticker && c.reasoning);

  const allActions = [
    ...closes.map((c) => `CLOSE ${c.ticker}: ${c.reasoning}`),
    ...decisions.map((d) => `${d.ticker} ${d.side.toUpperCase()} (${d.confidence}%): ${d.reasoning}`),
  ];

  const opusDecision: OpusDecision = {
    ts: Date.now(),
    type: 'scan',
    reasoning: allActions.length > 0 ? allActions.join(' | ') : 'No actions this cycle.',
    marketsConsidered: report.topOpportunities.map((o) => o.ticker),
    decisionsJson: JSON.stringify({ decisions, closes }),
  };

  return {
    decisions,
    closes,
    updatedMemory: parsed.strategyUpdate ?? campaign.opusMemory,
    opusDecision,
  };
}

// ---------------------------------------------------------------------------
// Public: update strategy memory after a trade closes
// ---------------------------------------------------------------------------

export async function learnFromTrade(
  trade: Trade,
  campaign: Campaign,
): Promise<{ updatedMemory: string; opusDecision: OpusDecision }> {
  const pnl = trade.pnl ?? 0;
  const holdH = trade.closedAt
    ? ((trade.closedAt - trade.openedAt) / 3_600_000).toFixed(1)
    : '?';

  const userPrompt = `## Closed Trade
- Ticker: ${trade.ticker}
- Side: ${trade.side.toUpperCase()}
- Entry: ${trade.entryPrice}¢ → Exit: ${trade.exitPrice ?? '?'}¢
- P&L: ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}
- Hold time: ${holdH}h
- Exit reason: ${trade.exitReason}
- Opus confidence at entry: ${trade.entryScore}/100

## Your Current Strategy Notes
${campaign.opusMemory || 'No notes yet.'}

## Recent Context (last 5)
${formatRecentOutcomes(campaign, 5)}

Update your strategy notes to incorporate this outcome. Plain text only, max 500 words. Be specific — what pattern does this confirm or refute? Preserve what's working. Cut what isn't.`;

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 700,
    system: [
      { type: 'text', text: LEARNER_SYSTEM, cache_control: { type: 'ephemeral' } },
    ] as Anthropic.Messages.TextBlockParam[],
    messages: [{ role: 'user', content: userPrompt }],
  });

  const text = response.content[0]?.type === 'text' ? response.content[0].text.trim() : '';

  return {
    updatedMemory: text || campaign.opusMemory,
    opusDecision: {
      ts: Date.now(),
      type: 'strategy_update',
      reasoning: `Trade closed: ${trade.ticker} ${trade.side.toUpperCase()} ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} after ${holdH}h (${trade.exitReason})`,
      marketsConsidered: [trade.ticker],
      decisionsJson: JSON.stringify({ tradeId: trade.id, pnl, exitReason: trade.exitReason }),
    },
  };
}
