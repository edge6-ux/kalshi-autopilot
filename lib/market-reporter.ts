// Background market intelligence reporter. Runs independently of campaigns.
// Haiku scans Kalshi markets every 5 minutes and distills them into a structured
// report. At aggression 5, scans all categories; otherwise BTC-focused.
// Opus reads this report instead of raw market data — cheaper and richer context.

import Anthropic from '@anthropic-ai/sdk';
import fs from 'fs';
import path from 'path';
import { kalshi, KalshiError } from './kalshi-client';
import { scoreMarket } from './signal-engine';
import { applyWeights, getWeights } from './signal-learner';
import { emit } from './events';
import { getActiveCampaign } from './campaigns';
import type { Market, Orderbook, MarketReport, MarketOpportunity } from './types';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const SCANNER_MODEL = 'claude-sonnet-4-6';
const REPORT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_MARKETS_BTC = 300;
const MAX_MARKETS_FULL = 500;
const PAGE_SIZE = 200;
const CONCURRENCY = 8;
const TOP_N_FOR_HAIKU = 15;

// Aggression level at which Opus gets the full Kalshi universe, not just BTC.
const FULL_SCAN_AGGRESSION = 5;

const DATA_DIR = path.join(process.cwd(), 'data');
const REPORT_FILE = path.join(DATA_DIR, 'market-report.json');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function isBtcMarket(m: Market): boolean {
  const t = m.ticker.toLowerCase();
  const s = (m.series_ticker ?? '').toLowerCase();
  const title = m.title.toLowerCase();
  return t.includes('btc') || t.includes('kxbtc') || s.includes('btc') ||
    title.includes('bitcoin') || title.includes(' btc');
}

async function pMap<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

interface ScoredRaw {
  market: Market;
  orderbook: Orderbook;
  weightedScore: number;
  signalSide: 'yes' | 'no';
}

function isFullScanMode(): boolean {
  try {
    const campaign = getActiveCampaign();
    return (campaign?.config.aggressionLevel ?? 0) >= FULL_SCAN_AGGRESSION;
  } catch {
    return false;
  }
}

async function fetchPage(params: {
  minCloseTs: number;
  maxCloseTs?: number;
  seriesTicker?: string;
  max: number;
}): Promise<Market[]> {
  const collected: Market[] = [];
  let cursor: string | undefined;
  while (collected.length < params.max) {
    const page = await kalshi.getMarkets({
      status: 'open',
      limit: PAGE_SIZE,
      cursor,
      ...(params.seriesTicker ? { series_ticker: params.seriesTicker } : {}),
      min_close_ts: params.minCloseTs,
      ...(params.maxCloseTs ? { max_close_ts: params.maxCloseTs } : {}),
    });
    if (!page.markets.length) break;
    collected.push(...page.markets);
    if (!page.cursor) break;
    cursor = page.cursor;
  }
  return collected.slice(0, params.max);
}

async function fetchAndScoreMarkets(fullMode: boolean): Promise<ScoredRaw[]> {
  const now = Date.now();
  let collected: Market[];

  if (fullMode) {
    // Two-pass: prioritize near-expiry live events (sports games in progress,
    // imminent economic releases, hourly crypto closes). The Kalshi API paginates
    // in creation/alpha order so a single unbounded query buries near-expiry
    // markets deep in the results — a windowed query surfaces them immediately.
    const nearMin = Math.floor((now + 30 * 60_000) / 1000);        // 30 min floor
    const nearMax = Math.floor((now + 6 * 3_600_000) / 1000);      // up to 6h out
    const farMin  = Math.floor((now + 6 * 3_600_000) / 1000);      // 6h–48h window
    const farMax  = Math.floor((now + 48 * 3_600_000) / 1000);

    const [nearBatch, farBatch] = await Promise.all([
      fetchPage({ minCloseTs: nearMin, maxCloseTs: nearMax, max: 200 }),
      fetchPage({ minCloseTs: farMin,  maxCloseTs: farMax,  max: 300 }),
    ]);

    // Deduplicate by ticker (near-batch wins).
    const seen = new Set<string>();
    collected = [];
    for (const m of [...nearBatch, ...farBatch]) {
      if (!seen.has(m.ticker)) { seen.add(m.ticker); collected.push(m); }
    }
  } else {
    // BTC mode: single query, 2h floor so near-certain hourly closes are excluded.
    const minCloseTs = Math.floor((now + 2 * 3_600_000) / 1000);
    collected = await fetchPage({
      minCloseTs,
      seriesTicker: 'KXBTC',
      max: MAX_MARKETS_BTC,
    });
    collected = collected.filter(isBtcMarket);
  }

  const weights = getWeights();

  const results = await pMap(collected, CONCURRENCY, async (m) => {
    try {
      const ob = await kalshi.getOrderbook(m.ticker);
      const signals = scoreMarket(m, ob);
      const score = applyWeights(signals, weights);

      let yesPoints = 0;
      let noPoints = 0;
      for (const s of signals.signals) {
        if (s.contribution <= 0) continue;
        if (s.direction === 'yes') yesPoints += s.contribution;
        else if (s.direction === 'no') noPoints += s.contribution;
      }
      const signalSide: 'yes' | 'no' = yesPoints >= noPoints ? 'yes' : 'no';

      return { market: m, orderbook: ob, weightedScore: score, signalSide } as ScoredRaw;
    } catch {
      return null;
    }
  });

  return results
    .filter((r): r is ScoredRaw => r !== null)
    .sort((a, b) => b.weightedScore - a.weightedScore);
}

function formatForHaiku(markets: ScoredRaw[]): string {
  return markets.map((m) => {
    const mid = ((m.market.yes_bid + m.market.yes_ask) / 2).toFixed(0);
    const spread = m.market.yes_ask - m.market.yes_bid;
    const hoursToExpiry = ((new Date(m.market.close_time).getTime() - Date.now()) / 3_600_000).toFixed(1);
    const yesDepth = (m.orderbook.yes ?? []).reduce((s, l) => s + l.delta, 0);
    const noDepth = (m.orderbook.no ?? []).reduce((s, l) => s + l.delta, 0);
    return [
      `${m.market.ticker} — ${m.market.title}`,
      `  Score: ${m.weightedScore.toFixed(0)}/100 | Signal: ${m.signalSide.toUpperCase()}`,
      `  YES: bid ${m.market.yes_bid}¢ / ask ${m.market.yes_ask}¢ (mid ${mid}¢, spread ${spread}¢)`,
      `  Volume 24h: ${m.market.volume_24h} | OI: ${m.market.open_interest} | Book depth: ${yesDepth}Y/${noDepth}N | Expires in: ${hoursToExpiry}h`,
    ].join('\n');
  }).join('\n\n');
}

async function generateReport(
  markets: ScoredRaw[],
  previousReport: MarketReport | null,
  scanCount: number,
  fullMode: boolean,
): Promise<MarketReport> {
  // Prefer narrow-spread, near-expiry markets — wide spreads eat any edge.
  // Sort by score first, then use spread and time-to-expiry as tiebreakers.
  const sorted = [...markets].sort((a, b) => {
    if (b.weightedScore !== a.weightedScore) return b.weightedScore - a.weightedScore;
    const spreadA = a.market.yes_ask - a.market.yes_bid;
    const spreadB = b.market.yes_ask - b.market.yes_bid;
    if (spreadA !== spreadB) return spreadA - spreadB; // tighter spread wins
    const expiryA = new Date(a.market.close_time).getTime();
    const expiryB = new Date(b.market.close_time).getTime();
    return expiryA - expiryB; // sooner expiry wins
  });
  const top = sorted.slice(0, TOP_N_FOR_HAIKU);

  const prevContext = previousReport
    ? `\nPrevious scan found ${previousReport.totalMarkets} markets. Top ticker was ${previousReport.topOpportunities[0]?.ticker ?? 'none'}.`
    : '';

  const marketScope = fullMode
    ? 'all Kalshi prediction markets (crypto, sports, politics, econ, and more)'
    : 'BTC prediction markets';

  const prompt = `You are a market intelligence analyst. Analyze these ${marketScope} and produce a concise report for a trading strategist.${prevContext}

NOTE: Volume 24h and OI may show 0 for recently-opened markets — use "Book depth" (Y=YES contracts available, N=NO contracts available) as the true liquidity indicator. A market with 0 volume but 1000+ book depth is tradeable.${fullMode ? '\nFULL MODE: Markets across all categories are included. Near-expiry live events (sports games in progress, imminent economic releases) are HIGH PRIORITY — they have real orderbook activity and defined outcomes.' : ''}

TOP MARKETS (by signal score):
${formatForHaiku(top)}

TOTAL STATS:
- Total markets found: ${markets.length}
- Markets expiring in <4h: ${markets.filter(m => (new Date(m.market.close_time).getTime() - Date.now()) < 4 * 3_600_000).length}${fullMode ? ' (these are PRIME targets in full mode — live events with clear near-term resolution)' : ''}
- Avg spread: ${(markets.reduce((a, m) => a + (m.market.yes_ask - m.market.yes_bid), 0) / Math.max(1, markets.length)).toFixed(1)}¢

Respond with JSON only:
{
  "narrative": "2-3 sentence market overview. Be specific: mention key tickers, price levels, categories, dominant theme.",
  "topOpportunities": [
    {
      "ticker": "TICKER",
      "title": "market title",
      "signalSide": "yes" or "no",
      "score": 0-100,
      "yesMid": <cents>,
      "spread": <cents>,
      "volume24h": <number>,
      "hoursToExpiry": <number>,
      "keyReason": "one specific sentence why this is interesting"
    }
  ],
  "notable": ["any notable market condition worth flagging — max 3 items"]
}

Return top 5 opportunities max. Include markets with strong book depth even if volume is 0. Be specific and factual.`;

  const response = await client.messages.create({
    model: SCANNER_MODEL,
    max_tokens: 1500,
    system: [
      {
        type: 'text',
        text: 'You are a concise market intelligence analyst. Return JSON only, no markdown fencing.',
        cache_control: { type: 'ephemeral' },
      },
    ] as Anthropic.Messages.TextBlockParam[],
    messages: [{ role: 'user', content: prompt }],
  });

  const text = response.content[0]?.type === 'text' ? response.content[0].text : '{}';

  let parsed: { narrative?: string; topOpportunities?: Partial<MarketOpportunity>[]; notable?: string[] };
  try {
    const match = text.match(/\{[\s\S]*\}/);
    parsed = match ? JSON.parse(match[0]) : {};
  } catch {
    parsed = {};
  }

  // Cross-reference parsed opportunities with raw market data to fill exact ask prices.
  const marketByTicker = new Map(markets.map((m) => [m.market.ticker, m.market]));
  const topOpportunities: MarketOpportunity[] = (parsed.topOpportunities ?? [])
    .filter((o) => o.ticker)
    .map((o) => {
      const raw = marketByTicker.get(o.ticker!);
      return {
        ticker: o.ticker!,
        title: o.title ?? raw?.title ?? '',
        signalSide: (o.signalSide === 'no' ? 'no' : 'yes') as 'yes' | 'no',
        score: o.score ?? 0,
        yesMid: o.yesMid ?? (raw ? Math.round((raw.yes_bid + raw.yes_ask) / 2) : 0),
        yesAsk: raw?.yes_ask ?? o.yesMid ?? 0,
        noAsk: raw?.no_ask ?? (raw ? 100 - (raw.yes_bid) : 0),
        spread: o.spread ?? (raw ? raw.yes_ask - raw.yes_bid : 0),
        volume24h: o.volume24h ?? raw?.volume_24h ?? 0,
        hoursToExpiry: o.hoursToExpiry ?? (raw ? (new Date(raw.close_time).getTime() - Date.now()) / 3_600_000 : 0),
        keyReason: o.keyReason ?? '',
      };
    });

  const expiringIn4h = markets.filter(
    (m) => new Date(m.market.close_time).getTime() - Date.now() < 4 * 3_600_000,
  ).length;

  const avgSpread =
    markets.length > 0
      ? markets.reduce((a, m) => a + (m.market.yes_ask - m.market.yes_bid), 0) / markets.length
      : 0;

  return {
    generatedAt: Date.now(),
    scanCount,
    narrative: parsed.narrative ?? 'No market data available.',
    topOpportunities,
    totalMarkets: markets.length,
    marketsExpiringIn4h: expiringIn4h,
    avgSpread: parseFloat(avgSpread.toFixed(1)),
    notable: parsed.notable ?? [],
  };
}

// ---------------------------------------------------------------------------
// Reporter singleton
// ---------------------------------------------------------------------------

class MarketReporter {
  private interval: NodeJS.Timeout | null = null;
  private scanCount = 0;
  private inFlight = false;

  start(): void {
    if (this.interval) return;
    void this.runScan();
    this.interval = setInterval(() => void this.runScan(), REPORT_INTERVAL_MS);
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  isRunning(): boolean {
    return this.interval !== null;
  }

  getLatestReport(): MarketReport | null {
    ensureDataDir();
    if (!fs.existsSync(REPORT_FILE)) return null;
    try {
      const raw = fs.readFileSync(REPORT_FILE, 'utf-8');
      return raw.trim() ? (JSON.parse(raw) as MarketReport) : null;
    } catch {
      return null;
    }
  }

  private async runScan(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const fullMode = isFullScanMode();
      const markets = await fetchAndScoreMarkets(fullMode);
      const previous = this.getLatestReport();
      this.scanCount++;
      const report = await generateReport(markets, previous, this.scanCount, fullMode);
      ensureDataDir();
      fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf-8');

      // Emit diagnostics so campaign logs show what the scanner found.
      const expiringCount = markets.filter(
        (m) => new Date(m.market.close_time).getTime() - Date.now() < 4 * 3_600_000,
      ).length;
      const topScore = markets[0]?.weightedScore ?? 0;
      const modeTag = fullMode ? 'full' : 'BTC';
      console.log(
        `[market-reporter] scan #${this.scanCount} [${modeTag}]: ${markets.length} markets, ` +
        `${expiringCount} expiring <4h, top score ${topScore.toFixed(0)}, ` +
        `${report.topOpportunities.length} opps surfaced`,
      );

      emit('market:report', { report });
    } catch (err) {
      if (err instanceof KalshiError && (err.status === 401 || err.status === 403)) {
        console.error('[market-reporter] Auth error — stopping reporter:', err.message);
        this.stop();
        return;
      }
      console.error('[market-reporter] scan error:', err);
    } finally {
      this.inFlight = false;
    }
  }
}

const globalAny = globalThis as unknown as { _marketReporter?: MarketReporter };
export const marketReporter: MarketReporter =
  globalAny._marketReporter ?? new MarketReporter();
if (!globalAny._marketReporter) globalAny._marketReporter = marketReporter;
