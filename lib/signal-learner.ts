// Outcome-based weight adjustment. Every closed trade feeds back into a
// per-signal multiplier that nudges future scoring toward signals that have
// actually paid off in live trading.

import fs from 'fs';
import path from 'path';

import type {
  SignalScore,
  SignalWeight,
  TradeOutcome,
} from './types';

const DATA_DIR = path.join(process.cwd(), 'data');
const OUTCOMES_FILE = path.join(DATA_DIR, 'outcomes.json');
const WEIGHTS_FILE = path.join(DATA_DIR, 'signal-weights.json');

const MULTIPLIER_FLOOR = 0.6;
const MULTIPLIER_CAP = 1.6;
const RECALC_EVERY = 5; // recompute a signal's multiplier every 5 new outcomes

// The canonical set of signals produced by signal-engine.ts. We pre-seed
// weights so a fresh install has stable defaults.
const DEFAULT_SIGNAL_NAMES = [
  'spreadMispricing',
  'expiryMomentum',
  'orderbookImbalance',
  'volumeSurge',
  'probabilityExtreme',
  'openInterestWeight',
];

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonSync<T>(file: string, fallback: T): T {
  ensureDataDir();
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(fallback, null, 2), 'utf-8');
    return fallback;
  }
  try {
    const raw = fs.readFileSync(file, 'utf-8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonSync(file: string, data: unknown): void {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8');
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function defaultWeights(): SignalWeight[] {
  return DEFAULT_SIGNAL_NAMES.map((name) => ({
    name,
    multiplier: 1.0,
    sampleCount: 0,
    winRate: 0,
    avgPnl: 0,
  }));
}

function readOutcomes(): TradeOutcome[] {
  return readJsonSync<TradeOutcome[]>(OUTCOMES_FILE, []);
}

function readWeights(): SignalWeight[] {
  const weights = readJsonSync<SignalWeight[]>(WEIGHTS_FILE, defaultWeights());
  // Ensure every default signal has an entry, even if the file was written
  // before a new signal was added.
  const byName = new Map(weights.map((w) => [w.name, w]));
  for (const name of DEFAULT_SIGNAL_NAMES) {
    if (!byName.has(name)) {
      byName.set(name, {
        name,
        multiplier: 1.0,
        sampleCount: 0,
        winRate: 0,
        avgPnl: 0,
      });
    }
  }
  return Array.from(byName.values());
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function recordOutcome(outcome: TradeOutcome): void {
  const outcomes = readOutcomes();
  outcomes.push(outcome);
  writeJsonSync(OUTCOMES_FILE, outcomes);

  // Recompute multipliers for any signal that has crossed another
  // RECALC_EVERY boundary.
  const weights = readWeights();
  let dirty = false;

  for (const weight of weights) {
    if (!outcome.signalNames.includes(weight.name)) continue;
    const priorCount = weight.sampleCount;
    // We recount from scratch each time below, so the trigger condition is
    // based on the new total that will be produced.
    const newCount = outcomes.filter((o) =>
      o.signalNames.includes(weight.name),
    ).length;
    if (
      newCount > priorCount &&
      (newCount % RECALC_EVERY === 0 || priorCount === 0)
    ) {
      dirty = true;
    }
  }

  if (dirty) {
    recalcWeights();
  } else {
    // Even without crossing a recalc boundary, keep sampleCount / win / pnl
    // summaries fresh so the dashboard shows live numbers.
    const refreshed = computeWeights(outcomes, weights, /*recompute*/ false);
    writeJsonSync(WEIGHTS_FILE, refreshed);
  }
}

export function getWeights(): SignalWeight[] {
  return readWeights();
}

export function recalcWeights(): void {
  const outcomes = readOutcomes();
  const weights = readWeights();
  const next = computeWeights(outcomes, weights, /*recompute*/ true);
  writeJsonSync(WEIGHTS_FILE, next);
}

/**
 * Returns the composite score with each signal's contribution multiplied by
 * its learned weight. Result is clamped to [0, 100] just like the base score.
 */
export function applyWeights(
  score: SignalScore,
  weights: SignalWeight[],
): number {
  const byName = new Map(weights.map((w) => [w.name, w.multiplier]));
  let total = 0;
  for (const s of score.signals) {
    const mult = byName.get(s.name) ?? 1.0;
    total += s.contribution * mult;
  }
  return clamp(total, 0, 100);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function computeWeights(
  outcomes: TradeOutcome[],
  existing: SignalWeight[],
  recompute: boolean,
): SignalWeight[] {
  const byName = new Map(existing.map((w) => [w.name, { ...w }]));

  // Ensure every signal referenced in history has an entry.
  for (const o of outcomes) {
    for (const n of o.signalNames) {
      if (!byName.has(n)) {
        byName.set(n, {
          name: n,
          multiplier: 1.0,
          sampleCount: 0,
          winRate: 0,
          avgPnl: 0,
        });
      }
    }
  }

  for (const weight of byName.values()) {
    const relevant = outcomes.filter((o) => o.signalNames.includes(weight.name));
    const sampleCount = relevant.length;
    const winRate =
      sampleCount === 0
        ? 0
        : relevant.filter((o) => o.pnl > 0).length / sampleCount;
    const avgPnl =
      sampleCount === 0
        ? 0
        : relevant.reduce((acc, o) => acc + o.pnl, 0) / sampleCount;

    weight.sampleCount = sampleCount;
    weight.winRate = winRate;
    weight.avgPnl = avgPnl;

    if (recompute && sampleCount > 0) {
      weight.multiplier = clamp(
        0.6 + (winRate - 0.5) * 2.0 + avgPnl * 0.1,
        MULTIPLIER_FLOOR,
        MULTIPLIER_CAP,
      );
    }
  }

  return Array.from(byName.values());
}
