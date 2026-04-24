// Daily Opus review of learning-base campaigns. Runs once every 24 hours when
// the autopilot is active. Reads all campaigns flagged as learning examples,
// synthesizes patterns across their trade histories, and writes a global
// strategy memo that gets injected into every future Opus analysis.

import fs from 'fs';
import path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import { getLearningBaseCampaigns } from './campaigns';
import type { Campaign } from './types';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = 'claude-opus-4-7';
const REVIEW_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MEMO_PATH = path.join(process.cwd(), 'data', 'global-memo.json');

interface GlobalMemo {
  memo: string;
  updatedAt: number;
  sourceCampaigns: string[];
}

function readMemo(): GlobalMemo | null {
  try {
    return JSON.parse(fs.readFileSync(MEMO_PATH, 'utf8')) as GlobalMemo;
  } catch {
    return null;
  }
}

function writeMemo(memo: GlobalMemo): void {
  fs.mkdirSync(path.dirname(MEMO_PATH), { recursive: true });
  fs.writeFileSync(MEMO_PATH, JSON.stringify(memo, null, 2));
}

export function getGlobalMemo(): GlobalMemo | null {
  return readMemo();
}

function formatCampaignForReview(c: Campaign): string {
  const closed = c.trades.filter((t) => t.status === 'closed');
  if (!closed.length) return '';

  const wins = closed.filter((t) => (t.pnl ?? 0) > 0).length;
  const totalPnl = closed.reduce((acc, t) => acc + (t.pnl ?? 0), 0);
  const winRate = closed.length > 0 ? ((wins / closed.length) * 100).toFixed(1) : '0';

  const tradeLines = closed
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
    .slice(0, 30)
    .map((t) => {
      const holdH = t.closedAt
        ? ((t.closedAt - t.openedAt) / 3_600_000).toFixed(1)
        : '?';
      const pnl = t.pnl ?? 0;
      return `  ${t.ticker} ${t.side.toUpperCase()} ${t.entryPrice}¢→${t.exitPrice ?? '?'}¢ | ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} | ${holdH}h | ${t.exitReason ?? '?'}`;
    })
    .join('\n');

  return [
    `Campaign: "${c.name}" (${c.config.mode}, aggression ${c.config.aggressionLevel}/5, budget $${c.config.budget})`,
    `Results: ${closed.length} trades | ${winRate}% win rate | total P&L ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}`,
    `Opus notes: ${c.opusMemory ? c.opusMemory.slice(0, 400) : 'none'}`,
    `Recent trades:`,
    tradeLines,
  ].join('\n');
}

async function runReview(): Promise<void> {
  const campaigns = getLearningBaseCampaigns();
  if (!campaigns.length) return;

  const hasTrades = campaigns.filter((c) => c.trades.some((t) => t.status === 'closed'));
  if (!hasTrades.length) return;

  const sections = hasTrades.map(formatCampaignForReview).filter(Boolean).join('\n\n---\n\n');

  const prompt = `You are an expert prediction market trading analyst. You have been given the trade histories of ${hasTrades.length} exemplary campaign(s) selected by the operator as learning examples. Your job is to extract durable, cross-campaign patterns that Opus should apply to all future trading decisions.

## Exemplary Campaigns

${sections}

## Instructions

Synthesize the patterns across these campaigns into a concise global strategy memo. Focus on:
- What market types, categories, or setups consistently produced wins
- What entry conditions (price levels, spreads, expiry timing) worked best
- What mistakes or patterns led to losses
- Any timing patterns (hold duration, time-to-expiry at entry)
- Risk sizing insights

Write 300–500 words of specific, actionable strategy guidance. No generic advice. Be direct.`;

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 800,
    messages: [{ role: 'user', content: prompt }],
  });

  const text = response.content[0]?.type === 'text' ? response.content[0].text.trim() : '';
  if (!text) return;

  writeMemo({
    memo: text,
    updatedAt: Date.now(),
    sourceCampaigns: hasTrades.map((c) => c.name),
  });

  console.log(`[daily-review] Global memo updated from ${hasTrades.length} campaign(s)`);
}

class DailyReviewer {
  private interval: NodeJS.Timeout | null = null;
  private lastRunAt = 0;

  start(): void {
    if (this.interval) return;
    // Check every hour; run when 24h have elapsed.
    this.interval = setInterval(() => void this.maybeRun(), 60 * 60 * 1000);
    void this.maybeRun();
  }

  stop(): void {
    if (this.interval) { clearInterval(this.interval); this.interval = null; }
  }

  isRunning(): boolean { return this.interval !== null; }

  private async maybeRun(): Promise<void> {
    if (Date.now() - this.lastRunAt < REVIEW_INTERVAL_MS) return;
    this.lastRunAt = Date.now();
    try {
      await runReview();
    } catch (err) {
      console.error('[daily-review] Error:', (err as Error).message);
    }
  }
}

const globalAny = globalThis as unknown as { _dailyReviewer?: DailyReviewer };
export const dailyReviewer: DailyReviewer = globalAny._dailyReviewer ?? new DailyReviewer();
if (!globalAny._dailyReviewer) globalAny._dailyReviewer = dailyReviewer;
