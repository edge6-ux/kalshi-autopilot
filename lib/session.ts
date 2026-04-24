// Session state: budget, open exposure, trade log, and operator config.
// Persisted to /data/session.json. Runs server-side only.

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

import type {
  SessionConfig,
  SessionState,
  Trade,
  LogLevel,
} from './types';

const DATA_DIR = path.join(process.cwd(), 'data');
const SESSION_FILE = path.join(DATA_DIR, 'session.json');
const MAX_LOGS = 500;

const DEFAULT_CONFIG: SessionConfig = {
  budget: 1000,
  aggressionLevel: 2,
  categoryFilter: 'all',
  stopLossPct: 0.4,
  takeProfitPct: 0.8,
  isRunning: false,
};

const AGGRESSION_PCT: Record<number, number> = {
  1: 0.02,
  2: 0.04,
  3: 0.06,
  4: 0.1,
  5: 0.15,
};

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function defaultState(): SessionState {
  return {
    config: { ...DEFAULT_CONFIG },
    trades: [],
    startedAt: Date.now(),
    totalPnl: 0,
    openExposure: 0,
    logs: [],
  };
}

function readSession(): SessionState {
  ensureDataDir();
  if (!fs.existsSync(SESSION_FILE)) {
    const initial = defaultState();
    fs.writeFileSync(SESSION_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(SESSION_FILE, 'utf-8');
    if (!raw.trim()) return defaultState();
    const parsed = JSON.parse(raw) as Partial<SessionState>;
    // Fill in missing fields defensively so older session files keep working.
    return {
      config: { ...DEFAULT_CONFIG, ...(parsed.config ?? {}) },
      trades: parsed.trades ?? [],
      startedAt: parsed.startedAt ?? Date.now(),
      totalPnl: parsed.totalPnl ?? 0,
      openExposure: parsed.openExposure ?? 0,
      logs: parsed.logs ?? [],
    };
  } catch {
    return defaultState();
  }
}

function writeSession(state: SessionState): void {
  ensureDataDir();
  // Trim logs so the file doesn't grow unbounded.
  if (state.logs.length > MAX_LOGS) {
    state.logs = state.logs.slice(-MAX_LOGS);
  }
  fs.writeFileSync(SESSION_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

function recomputeOpenExposure(trades: Trade[]): number {
  return trades
    .filter((t) => t.status === 'open')
    .reduce((acc, t) => acc + (t.entryPrice / 100) * t.count, 0);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getSession(): SessionState {
  return readSession();
}

export function saveSession(state: SessionState): void {
  writeSession(state);
}

export function updateConfig(partial: Partial<SessionConfig>): SessionState {
  const state = readSession();
  state.config = { ...state.config, ...partial };
  writeSession(state);
  return state;
}

export function openTrade(
  trade: Omit<Trade, 'id' | 'status' | 'openedAt'>,
): Trade {
  const state = readSession();
  const newTrade: Trade = {
    ...trade,
    id: randomUUID(),
    status: 'open',
    openedAt: Date.now(),
  };
  state.trades.push(newTrade);
  state.openExposure = recomputeOpenExposure(state.trades);
  state.logs.push({
    ts: Date.now(),
    msg: `Opened ${newTrade.side.toUpperCase()} ${newTrade.count} @ ${newTrade.entryPrice}c on ${newTrade.ticker} (score ${newTrade.entryScore})`,
    level: 'info',
  });
  writeSession(state);
  return newTrade;
}

export function closeTrade(
  id: string,
  exitPrice: number,
  exitReason: string,
): Trade {
  const state = readSession();
  const trade = state.trades.find((t) => t.id === id);
  if (!trade) {
    throw new Error(`closeTrade: no trade with id ${id}`);
  }
  if (trade.status === 'closed') {
    return trade;
  }

  // P&L in dollars. For a YES position we profit when exitPrice > entry; for
  // a NO position we bought at (100 - entryPrice-effective)... Kalshi stores
  // the price you paid on the chosen side, so P&L is simply (exit - entry)
  // * count / 100 regardless of side because we always record the price of
  // the side we bought.
  const direction = trade.side === 'yes' ? 1 : 1;
  const pnl = ((exitPrice - trade.entryPrice) * direction * trade.count) / 100;

  trade.exitPrice = exitPrice;
  trade.status = 'closed';
  trade.closedAt = Date.now();
  trade.pnl = pnl;
  trade.exitReason = exitReason;

  state.totalPnl = state.trades
    .filter((t) => t.status === 'closed')
    .reduce((acc, t) => acc + (t.pnl ?? 0), 0);
  state.openExposure = recomputeOpenExposure(state.trades);

  state.logs.push({
    ts: Date.now(),
    msg: `Closed ${trade.ticker} @ ${exitPrice}c (${exitReason}) PnL=${pnl.toFixed(2)}`,
    level: pnl >= 0 ? 'info' : 'warn',
  });
  writeSession(state);
  return trade;
}

/**
 * Dollar amount to allocate for a new position given the score and current
 * aggression. Scales the aggression base by score/100 and clips to the
 * remaining free budget.
 */
export function getPositionSize(
  score: number,
  config: SessionConfig,
): number {
  const basePct =
    AGGRESSION_PCT[config.aggressionLevel] ?? AGGRESSION_PCT[2];
  const scaled = config.budget * basePct * (Math.max(0, Math.min(100, score)) / 100);

  // Respect remaining budget.
  const state = readSession();
  const remaining = Math.max(0, config.budget - state.openExposure);
  return Math.max(0, Math.min(scaled, remaining));
}

export function addLog(msg: string, level: LogLevel = 'info'): void {
  const state = readSession();
  state.logs.push({ ts: Date.now(), msg, level });
  writeSession(state);
}
