// Campaign state management. Each campaign is an autonomous trading run with
// its own budget, Opus memory, and trade history. Persisted to data/campaigns.json.

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type {
  Campaign,
  CampaignConfig,
  CampaignMode,
  CampaignStatus,
  Trade,
  LogLevel,
  OpusDecision,
} from './types';

const DATA_DIR = path.join(process.cwd(), 'data');
const CAMPAIGNS_FILE = path.join(DATA_DIR, 'campaigns.json');
const MAX_LOGS = 500;

const AGGRESSION_PCT: Record<number, number> = {
  1: 0.02,
  2: 0.04,
  3: 0.06,
  4: 0.10,
  5: 0.15,
};

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readAll(): Campaign[] {
  ensureDataDir();
  if (!fs.existsSync(CAMPAIGNS_FILE)) return [];
  try {
    const raw = fs.readFileSync(CAMPAIGNS_FILE, 'utf-8');
    if (!raw.trim()) return [];
    return JSON.parse(raw) as Campaign[];
  } catch {
    return [];
  }
}

function writeAll(campaigns: Campaign[]): void {
  ensureDataDir();
  fs.writeFileSync(CAMPAIGNS_FILE, JSON.stringify(campaigns, null, 2), 'utf-8');
}

function recomputeExposure(trades: Trade[]): number {
  return trades
    .filter((t) => t.status === 'open')
    .reduce((acc, t) => acc + (t.entryPrice / 100) * t.count, 0);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getCampaigns(): Campaign[] {
  return readAll().sort((a, b) => b.createdAt - a.createdAt);
}

export function getCampaign(id: string): Campaign | null {
  return readAll().find((c) => c.id === id) ?? null;
}

export function getActiveCampaign(): Campaign | null {
  return readAll().find((c) => c.status === 'active') ?? null;
}

export function createCampaign(name: string, config: CampaignConfig): Campaign {
  const campaign: Campaign = {
    id: randomUUID(),
    name,
    config,
    status: 'paused',
    createdAt: Date.now(),
    trades: [],
    totalPnl: 0,
    openExposure: 0,
    opusMemory: '',
    opusDecisions: [],
    logs: [],
  };
  const all = readAll();
  all.push(campaign);
  writeAll(all);
  return campaign;
}

export function startCampaign(id: string): Campaign {
  const all = readAll();
  const campaign = all.find((c) => c.id === id);
  if (!campaign) throw new Error(`Campaign ${id} not found`);
  campaign.status = 'active';
  if (!campaign.startedAt) campaign.startedAt = Date.now();
  writeAll(all);
  return campaign;
}

export function getActiveCampaigns(): Campaign[] {
  return readAll().filter((c) => c.status === 'active');
}

export function pauseCampaign(id: string, status: CampaignStatus = 'paused'): Campaign {
  const all = readAll();
  const campaign = all.find((c) => c.id === id);
  if (!campaign) throw new Error(`Campaign ${id} not found`);
  campaign.status = status;
  if (status === 'completed' || status === 'cancelled') {
    campaign.endedAt = Date.now();
  }
  writeAll(all);
  return campaign;
}

export function updateOpusMemory(
  id: string,
  memory: string,
  decision: OpusDecision,
): Campaign {
  const all = readAll();
  const campaign = all.find((c) => c.id === id);
  if (!campaign) throw new Error(`Campaign ${id} not found`);
  campaign.opusMemory = memory;
  campaign.opusDecisions.push(decision);
  // Keep last 200 decisions.
  if (campaign.opusDecisions.length > 200) {
    campaign.opusDecisions = campaign.opusDecisions.slice(-200);
  }
  writeAll(all);
  return campaign;
}

export function openCampaignTrade(
  campaignId: string,
  trade: Omit<Trade, 'id' | 'status' | 'openedAt'>,
): Trade {
  const all = readAll();
  const campaign = all.find((c) => c.id === campaignId);
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);

  const newTrade: Trade = {
    ...trade,
    id: randomUUID(),
    status: 'open',
    openedAt: Date.now(),
  };
  campaign.trades.push(newTrade);
  campaign.openExposure = recomputeExposure(campaign.trades);
  campaign.logs.push({
    ts: Date.now(),
    msg: `Opened ${newTrade.side.toUpperCase()} ${newTrade.count}x ${newTrade.ticker} @ ${newTrade.entryPrice}¢ (confidence ${newTrade.entryScore})`,
    level: 'info',
  });
  writeAll(all);
  return newTrade;
}

export function closeCampaignTrade(
  campaignId: string,
  tradeId: string,
  exitPrice: number,
  exitReason: string,
): Trade {
  const all = readAll();
  const campaign = all.find((c) => c.id === campaignId);
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);

  const trade = campaign.trades.find((t) => t.id === tradeId);
  if (!trade) throw new Error(`Trade ${tradeId} not found`);
  if (trade.status === 'closed') return trade;

  const pnl = ((exitPrice - trade.entryPrice) * trade.count) / 100;
  trade.exitPrice = exitPrice;
  trade.status = 'closed';
  trade.closedAt = Date.now();
  trade.pnl = pnl;
  trade.exitReason = exitReason;

  campaign.totalPnl = campaign.trades
    .filter((t) => t.status === 'closed')
    .reduce((acc, t) => acc + (t.pnl ?? 0), 0);
  campaign.openExposure = recomputeExposure(campaign.trades);

  const sign = pnl >= 0 ? '+' : '';
  campaign.logs.push({
    ts: Date.now(),
    msg: `Closed ${trade.ticker} @ ${exitPrice}¢ (${exitReason}) P&L=${sign}$${pnl.toFixed(2)}`,
    level: pnl >= 0 ? 'info' : 'warn',
  });

  if (campaign.logs.length > MAX_LOGS) {
    campaign.logs = campaign.logs.slice(-MAX_LOGS);
  }

  writeAll(all);
  return trade;
}

export function addCampaignLog(
  campaignId: string,
  msg: string,
  level: LogLevel = 'info',
): void {
  const all = readAll();
  const campaign = all.find((c) => c.id === campaignId);
  if (!campaign) return;
  campaign.logs.push({ ts: Date.now(), msg, level });
  if (campaign.logs.length > MAX_LOGS) {
    campaign.logs = campaign.logs.slice(-MAX_LOGS);
  }
  writeAll(all);
}

export function getPositionSize(confidence: number, campaign: Campaign): number {
  const basePct = AGGRESSION_PCT[campaign.config.aggressionLevel] ?? AGGRESSION_PCT[2];
  const scaled =
    campaign.config.budget * basePct * (Math.max(0, Math.min(100, confidence)) / 100);
  const remaining = Math.max(0, campaign.config.budget - campaign.openExposure);
  return Math.max(0, Math.min(scaled, remaining));
}

export function deleteCampaign(id: string): void {
  const all = readAll();
  const idx = all.findIndex((c) => c.id === id);
  if (idx === -1) throw new Error(`Campaign ${id} not found`);
  if (all[idx].status === 'active') throw new Error('Cannot delete an active campaign — pause it first');
  all.splice(idx, 1);
  writeAll(all);
}

export function toggleLearningBase(id: string): Campaign {
  const all = readAll();
  const campaign = all.find((c) => c.id === id);
  if (!campaign) throw new Error(`Campaign ${id} not found`);
  campaign.learningBase = !campaign.learningBase;
  writeAll(all);
  return campaign;
}

export function getLearningBaseCampaigns(): Campaign[] {
  return readAll().filter((c) => c.learningBase);
}
