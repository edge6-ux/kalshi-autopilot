// Kalshi REST API wrapper. Server-only — the API key is read from env and
// must never leak into client bundles.

import crypto from 'crypto';
import type {
  GetMarketsParams,
  GetMarketsResponse,
  Market,
  Orderbook,
  OrderbookLevel,
  OrderRequest,
  OrderResponse,
  Position,
  PricePoint,
} from './types';

const LIVE_BASE = 'https://api.elections.kalshi.com/trade-api/v2';
const DEMO_BASE = 'https://demo-api.kalshi.co/trade-api/v2';
const RATE_LIMIT_PER_SECOND = 10;

/** Typed error thrown by the Kalshi client on non-2xx responses. */
export class KalshiError extends Error {
  public readonly status: number;
  public readonly body: string;

  constructor(status: number, message: string, body = '') {
    super(message);
    this.name = 'KalshiError';
    this.status = status;
    this.body = body;
  }
}

class RateLimiter {
  private timestamps: number[] = [];

  constructor(private readonly maxPerSecond: number) {}

  async acquire(): Promise<void> {
    const now = Date.now();
    this.timestamps = this.timestamps.filter((t) => now - t < 1000);

    if (this.timestamps.length >= this.maxPerSecond) {
      const oldest = this.timestamps[0];
      const waitMs = 1000 - (now - oldest) + 1;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return this.acquire();
    }

    this.timestamps.push(Date.now());
  }
}

const sharedLimiter = new RateLimiter(RATE_LIMIT_PER_SECOND);

export class KalshiClient {
  private readonly baseUrl: string;
  private readonly keyId: string | undefined;
  private readonly privateKey: string | undefined;

  constructor(opts: { baseUrl?: string; apiKey?: string; demo?: boolean } = {}) {
    if (opts.demo) {
      this.baseUrl = opts.baseUrl ?? process.env.KALSHI_DEMO_API_BASE ?? DEMO_BASE;
      // Demo mode is local simulation — no API key needed for orders.
    } else {
      this.baseUrl = opts.baseUrl ?? process.env.KALSHI_API_BASE ?? LIVE_BASE;
      this.keyId = opts.apiKey ?? process.env.KALSHI_API_KEY;
      // Private key for RSA-PSS signing. Newlines encoded as \n in env var.
      const raw = process.env.KALSHI_PRIVATE_KEY ?? '';
      this.privateKey = raw.replace(/\\n/g, '\n');
    }
  }

  // Build RSA-PSS auth headers for authenticated endpoints.
  // Signs: timestamp_ms + METHOD + /path (no query string, no host).
  private authHeaders(method: string, path: string): Record<string, string> {
    if (!this.keyId || !this.privateKey) return {};
    const ts = Date.now().toString();
    // Kalshi expects the full URL path (e.g. /trade-api/v2/portfolio/positions) in the signature.
    const basePath = new URL(this.baseUrl).pathname;
    const pathOnly = (basePath + path).split('?')[0];
    const message = `${ts}${method}${pathOnly}`;
    const sign = crypto.createSign('SHA256');
    sign.update(message);
    const sig = sign.sign(
      { key: this.privateKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
      'base64',
    );
    return {
      'KALSHI-ACCESS-KEY': this.keyId,
      'KALSHI-ACCESS-TIMESTAMP': ts,
      'KALSHI-ACCESS-SIGNATURE': sig,
    };
  }

  // -------------------------------------------------------------------------
  // Public methods
  // -------------------------------------------------------------------------

  async getMarkets(params: GetMarketsParams = {}): Promise<GetMarketsResponse> {
    const query = this.buildQuery(params as Record<string, unknown>);
    const data = await this.request<{ markets?: Record<string, unknown>[]; cursor?: string }>(
      'GET',
      `/markets${query}`,
    );
    return {
      markets: (data.markets ?? []).map((m) => this.normalizeMarket(m)),
      cursor: data.cursor,
    };
  }

  async getOrderbook(ticker: string): Promise<Orderbook> {
    const data = await this.request<Record<string, unknown>>(
      'GET',
      `/markets/${encodeURIComponent(ticker)}/orderbook`,
    );

    // New format: { orderbook_fp: { yes_dollars: [[price, size], ...], no_dollars: [...] } }
    const fp = data.orderbook_fp as Record<string, [string, string][]> | undefined;
    if (fp) {
      const toLevel = (pairs: [string, string][] = []): OrderbookLevel[] =>
        pairs.map(([price, delta]) => ({
          price: Math.round(parseFloat(price) * 100),
          delta: Math.round(parseFloat(delta)),
        }));
      return {
        yes: toLevel(fp.yes_dollars),
        no: toLevel(fp.no_dollars),
      };
    }

    // Legacy format fallback
    const ob = data.orderbook as Orderbook | undefined;
    if (ob) return ob;
    return {
      yes: (data.yes as OrderbookLevel[]) ?? [],
      no: (data.no as OrderbookLevel[]) ?? [],
    };
  }

  async getBalance(): Promise<{ balance: number; portfolioValue: number }> {
    const data = await this.request<Record<string, unknown>>('GET', '/portfolio/balance');
    // v2 API returns dollars as floats
    const balance = typeof data.balance === 'number' ? data.balance : 0;
    const portfolioValue = typeof data.portfolio_value === 'number' ? data.portfolio_value : balance;
    return { balance, portfolioValue };
  }

  async getPositions(): Promise<Position[]> {
    const data = await this.request<{ positions?: Position[] }>(
      'GET',
      '/portfolio/positions',
    );
    return data.positions ?? [];
  }

  async placeOrder(order: OrderRequest): Promise<OrderResponse> {
    const data = await this.request<{ order?: OrderResponse } & OrderResponse>(
      'POST',
      '/portfolio/orders',
      order,
    );
    if (data.order) return data.order;
    return {
      order_id: data.order_id,
      status: data.status,
    };
  }

  async getMarketHistory(ticker: string, limit = 100): Promise<PricePoint[]> {
    const query = this.buildQuery({ limit });
    const data = await this.request<{ history?: PricePoint[] }>(
      'GET',
      `/markets/${encodeURIComponent(ticker)}/history${query}`,
    );
    return data.history ?? [];
  }

  // -------------------------------------------------------------------------
  // Internal
  // -------------------------------------------------------------------------

  // Normalize new API response (prices in dollars 0-1) to internal format (cents 0-100).
  private normalizeMarket(raw: Record<string, unknown>): Market {
    const d2c = (v: unknown) => Math.round(parseFloat(String(v ?? '0')) * 100);
    const fp = (v: unknown) => parseFloat(String(v ?? '0'));
    const eventTicker = String(raw.event_ticker ?? raw.series_ticker ?? '');
    return {
      ticker: String(raw.ticker ?? ''),
      title: String(raw.title ?? ''),
      status: String(raw.status ?? ''),
      yes_bid: d2c(raw.yes_bid_dollars),
      yes_ask: d2c(raw.yes_ask_dollars),
      no_bid: d2c(raw.no_bid_dollars),
      no_ask: d2c(raw.no_ask_dollars),
      volume: fp(raw.volume_fp),
      volume_24h: fp(raw.volume_24h_fp),
      open_interest: fp(raw.open_interest_fp),
      close_time: String(raw.close_time ?? ''),
      category: this.deriveCategory(eventTicker),
      series_ticker: eventTicker,
      result: String(raw.result ?? ''),
    };
  }

  private deriveCategory(eventTicker: string): string {
    const u = eventTicker.toUpperCase();
    if (u.includes('BTC') || u.includes('ETH') || u.includes('CRYPTO')) return 'crypto';
    if (u.includes('NBA') || u.includes('NFL') || u.includes('MLB') || u.includes('NHL') ||
        u.includes('ATP') || u.includes('WTA') || u.includes('SPORT') || u.includes('SOCCER') ||
        u.includes('EPL') || u.includes('GOLF')) return 'sports';
    if (u.includes('PRES') || u.includes('SENATE') || u.includes('HOUSE') || u.includes('GOV') ||
        u.includes('ELECT') || u.includes('MAYOR') || u.includes('CONGRESS')) return 'politics';
    if (u.includes('FED') || u.includes('CPI') || u.includes('GDP') || u.includes('INX') ||
        u.includes('SPY') || u.includes('ECON') || u.includes('UNEMP') || u.includes('RATE')) return 'econ';
    return 'other';
  }

  private buildQuery(params: Record<string, unknown>): string {
    const entries = Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== '',
    );
    if (entries.length === 0) return '';
    const qs = new URLSearchParams();
    for (const [k, v] of entries) qs.set(k, String(v));
    return `?${qs.toString()}`;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    await sharedLimiter.acquire();

    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...this.authHeaders(method, path),
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch (err) {
      throw new KalshiError(
        0,
        `Network error calling Kalshi: ${(err as Error).message}`,
      );
    }

    const text = await res.text();

    if (!res.ok) {
      let msg = `Kalshi ${method} ${path} failed with ${res.status}`;
      try {
        const parsed = JSON.parse(text) as { message?: string; error?: string };
        if (parsed.message) msg = parsed.message;
        else if (parsed.error) msg = parsed.error;
      } catch {
        if (text.length < 300) msg = text;
      }
      throw new KalshiError(res.status, msg, text);
    }

    if (text.length === 0) return {} as T;

    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw new KalshiError(
        res.status,
        `Invalid JSON from Kalshi: ${(err as Error).message}`,
        text,
      );
    }
  }
}

// Default shared instances.
export const kalshi = new KalshiClient();
export const kalshiDemo = new KalshiClient({ demo: true });
