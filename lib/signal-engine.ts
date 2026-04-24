// Data-driven opportunity scoring. No sport-specific or category-specific
// logic — every signal is derived purely from orderbook + market metadata.

import type {
  Market,
  Orderbook,
  SignalBreakdown,
  SignalScore,
} from './types';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function impliedProbability(market: Market): number {
  return (market.yes_bid + market.yes_ask) / 200;
}

function topLevelsSum(levels: Orderbook['yes'], n = 5): number {
  if (!levels || levels.length === 0) return 0;
  // Sort by price descending (most aggressive bids first) before summing
  // the top N. The Kalshi API already returns sorted levels but we don't
  // want to depend on that.
  const sorted = [...levels].sort((a, b) => b.price - a.price).slice(0, n);
  return sorted.reduce((acc, lvl) => acc + (lvl.delta ?? 0), 0);
}

// ---------------------------------------------------------------------------
// Individual signals
// ---------------------------------------------------------------------------

/**
 * Wide spread + healthy volume often signals mispricing that can be arbed or
 * faded. Very tight spreads suggest an efficient market with less edge.
 */
function spreadMispricing(
  market: Market,
  _orderbook: Orderbook,
): SignalBreakdown {
  const spread = market.yes_ask - market.yes_bid;
  const volume24h = market.volume_24h ?? 0;

  let contribution = 0;
  if (spread > 8 && volume24h > 500) {
    // Scale from 0 at spread=8 up to +25 at spread=25+.
    const magnitude = clamp((spread - 8) / 17, 0, 1);
    contribution = Math.round(magnitude * 25);
  } else if (spread < 3) {
    contribution = -10;
  }

  return {
    name: 'spreadMispricing',
    value: spread,
    contribution,
    direction: 'neutral',
  };
}

/**
 * Markets that haven't converged as expiry approaches create urgency-driven
 * edges. The closer to expiry without price collapse, the more it rewards
 * taking a side.
 */
function expiryMomentum(market: Market): SignalBreakdown {
  const now = Date.now();
  const closeMs = new Date(market.close_time).getTime();
  const hoursToExpiry = isNaN(closeMs) ? Infinity : (closeMs - now) / 3_600_000;
  const prob = impliedProbability(market);

  let contribution = 0;
  if (
    Number.isFinite(hoursToExpiry) &&
    hoursToExpiry < 6 &&
    hoursToExpiry > 0 &&
    prob >= 0.2 &&
    prob <= 0.8
  ) {
    contribution = 35;
  } else if (
    Number.isFinite(hoursToExpiry) &&
    hoursToExpiry < 24 &&
    hoursToExpiry > 0 &&
    prob > 0.1 &&
    prob < 0.9
  ) {
    contribution = 20;
  }

  return {
    name: 'expiryMomentum',
    value: hoursToExpiry,
    contribution,
    direction: prob > 0.5 ? 'yes' : 'no',
  };
}

/**
 * Heavy one-sided orderbook liquidity suggests informed flow on that side.
 * Illiquid books on both sides get penalized.
 */
function orderbookImbalance(orderbook: Orderbook): SignalBreakdown {
  const yesLiquidity = topLevelsSum(orderbook?.yes ?? [], 5);
  const noLiquidity = topLevelsSum(orderbook?.no ?? [], 5);
  const total = yesLiquidity + noLiquidity;

  let contribution = 0;
  let direction: 'yes' | 'no' | 'neutral' = 'neutral';
  let imbalance = 0;

  if (total <= 0) {
    // Illiquid market.
    contribution = -15;
  } else {
    imbalance = (yesLiquidity - noLiquidity) / total;
    const magnitude = Math.abs(imbalance);
    if (magnitude > 0.3) {
      contribution = Math.round(clamp((magnitude - 0.3) / 0.7, 0, 1) * 20);
      direction = imbalance > 0 ? 'yes' : 'no';
    }
  }

  return {
    name: 'orderbookImbalance',
    value: imbalance,
    contribution,
    direction,
  };
}

/**
 * A large fraction of lifetime volume happening in the last 24h indicates
 * fresh activity / new information. Completely dead markets are penalized.
 */
function volumeSurge(market: Market): SignalBreakdown {
  const volume = market.volume ?? 0;
  const volume24h = market.volume_24h ?? 0;
  const surgeRatio = volume24h / (volume + 1);

  let contribution = 0;
  if (surgeRatio > 0.4 && volume24h > 100) {
    contribution = 15;
  } else if (volume === 0 && volume24h === 0) {
    contribution = -20;
  }

  return {
    name: 'volumeSurge',
    value: surgeRatio,
    contribution,
    direction: 'neutral',
  };
}

/**
 * Markets already pinned near 0 or 100 offer almost no edge. Markets pricing
 * close to a coin flip have the most EV potential when we have any signal at
 * all.
 */
function probabilityExtreme(market: Market): SignalBreakdown {
  const prob = impliedProbability(market);

  let contribution = 0;
  if (prob < 0.05 || prob > 0.95) {
    contribution = -15;
  } else if (prob >= 0.35 && prob <= 0.65) {
    contribution = 10;
  }

  return {
    name: 'probabilityExtreme',
    value: prob,
    contribution,
    direction: 'neutral',
  };
}

/**
 * Open interest is a sanity check for whether the market is real / deep.
 */
function openInterestWeight(market: Market): SignalBreakdown {
  const oi = market.open_interest ?? 0;

  let contribution = 0;
  if (oi > 1000) contribution = 5;
  else if (oi < 50) contribution = -5;

  return {
    name: 'openInterestWeight',
    value: oi,
    contribution,
    direction: 'neutral',
  };
}

// ---------------------------------------------------------------------------
// Composite scoring
// ---------------------------------------------------------------------------

export function scoreMarket(
  market: Market,
  orderbook: Orderbook,
): SignalScore {
  const signals: SignalBreakdown[] = [
    spreadMispricing(market, orderbook),
    expiryMomentum(market),
    orderbookImbalance(orderbook),
    volumeSurge(market),
    probabilityExtreme(market),
    openInterestWeight(market),
  ];

  const raw = signals.reduce((acc, s) => acc + s.contribution, 0);
  const score = clamp(raw, 0, 100);
  const impliedProb = impliedProbability(market);
  const confidence = clamp(score / 100, 0, 1);

  return {
    ticker: market.ticker,
    score,
    signals,
    impliedProb,
    confidence,
  };
}
