'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { SignalBreakdown, Market, SignalScore } from '@/lib/types';

interface ScoredMarket {
  market: Market;
  rawScore: number;
  weightedScore: number;
  signals: SignalScore;
}

function useSSE(url: string, onEvent: (event: unknown) => void) {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    const connect = () => {
      if (closed) return;
      es = new EventSource(url);
      es.onopen = () => setConnected(true);
      es.onmessage = (e) => {
        try { onEventRef.current(JSON.parse(e.data as string)); } catch { /* ignore */ }
      };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (!closed) setTimeout(connect, 3000);
      };
    };
    connect();
    return () => { closed = true; es?.close(); setConnected(false); };
  }, [url]);

  return connected;
}

function scoreBadgeClass(score: number): string {
  if (score >= 66) return 'bg-[#00d26a]/20 text-[#00d26a]';
  if (score >= 40) return 'bg-yellow-400/20 text-yellow-400';
  return 'bg-[#ff4d4f]/20 text-[#ff4d4f]';
}

function formatTimeAgo(ts: number | null): string {
  if (!ts) return 'Never';
  const secs = Math.floor((Date.now() - ts) / 1000);
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  return `${Math.floor(secs / 3600)}h ago`;
}

function formatTimeToExpiry(closeTime: string): string {
  const diff = new Date(closeTime).getTime() - Date.now();
  if (diff <= 0) return 'Expired';
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  if (h > 48) return `${Math.floor(h / 24)}d`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatVolume(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

function LiveIndicator({ connected }: { connected: boolean }) {
  if (!connected) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-gray-500">
        <span className="h-2 w-2 rounded-full bg-gray-600" />
        Disconnected
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-xs text-[#00d26a]">
      <span className="relative flex h-2 w-2">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00d26a] opacity-75" />
        <span className="relative inline-flex rounded-full h-2 w-2 bg-[#00d26a]" />
      </span>
      LIVE
    </span>
  );
}

function SignalBadge({ signal }: { signal: SignalBreakdown }) {
  const color =
    signal.direction === 'yes'
      ? 'bg-[#00d26a]/10 text-[#00d26a]'
      : signal.direction === 'no'
        ? 'bg-[#ff4d4f]/10 text-[#ff4d4f]'
        : 'bg-gray-700/50 text-gray-400';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-mono ${color}`}>
      {signal.name}
      {signal.contribution !== 0 && (
        <span className="ml-1 opacity-70">
          {signal.contribution > 0 ? '+' : ''}
          {signal.contribution.toFixed(1)}
        </span>
      )}
    </span>
  );
}

function MarketCard({ sm }: { sm: ScoredMarket }) {
  const { market, weightedScore, signals } = sm;
  const topSignals: SignalBreakdown[] = [...(signals.signals ?? [])]
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))
    .slice(0, 3);

  return (
    <div className="rounded-xl border border-[#1e1e2e] bg-[#13131a] p-4 flex flex-col gap-3 hover:border-[#2e2e4e] transition-colors">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-xs text-gray-500 uppercase tracking-wider">{market.ticker}</p>
          <p className="mt-0.5 text-sm font-medium text-gray-100 line-clamp-2 leading-snug">{market.title}</p>
        </div>
        <span className={`flex-shrink-0 rounded-full px-2 py-0.5 text-xs font-mono font-semibold ${scoreBadgeClass(weightedScore)}`}>
          {weightedScore.toFixed(0)}
        </span>
      </div>

      <div>
        <div className="flex justify-between text-xs text-gray-500 mb-1">
          <span>Implied Prob</span>
          <span className="font-mono">{((signals.impliedProb ?? 0) * 100).toFixed(1)}%</span>
        </div>
        <div className="h-1.5 rounded-full bg-[#1e1e2e] overflow-hidden">
          <div
            className="h-full rounded-full bg-[#00d26a] transition-all"
            style={{ width: `${Math.min(100, (signals.impliedProb ?? 0) * 100).toFixed(1)}%` }}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-1">
        {topSignals.map((s) => <SignalBadge key={s.name} signal={s} />)}
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg bg-[#0a0a0f] px-3 py-2">
          <p className="text-gray-500 mb-0.5">YES</p>
          <p className="font-mono text-gray-200">{market.yes_bid}¢ / {market.yes_ask}¢</p>
        </div>
        <div className="rounded-lg bg-[#0a0a0f] px-3 py-2">
          <p className="text-gray-500 mb-0.5">NO</p>
          <p className="font-mono text-gray-200">{market.no_bid}¢ / {market.no_ask}¢</p>
        </div>
      </div>

      <div className="flex justify-between text-xs text-gray-500 pt-1 border-t border-[#1e1e2e]">
        <span>Vol 24h: {formatVolume(market.volume_24h)}</span>
        <span>Expires {formatTimeToExpiry(market.close_time)}</span>
      </div>
    </div>
  );
}

const CATEGORIES = ['all', 'sports', 'econ', 'politics', 'weather'] as const;
type Category = (typeof CATEGORIES)[number];

export default function ScannerPage() {
  const [markets, setMarkets] = useState<ScoredMarket[]>([]);
  const [lastScan, setLastScan] = useState<number | null>(null);
  const [category, setCategory] = useState<Category>('all');
  const [lastScanDisplay, setLastScanDisplay] = useState('Never');

  useEffect(() => {
    const id = setInterval(() => setLastScanDisplay(formatTimeAgo(lastScan)), 10_000);
    setLastScanDisplay(formatTimeAgo(lastScan));
    return () => clearInterval(id);
  }, [lastScan]);

  useEffect(() => {
    fetch('/api/scanner')
      .then((r) => r.json())
      .then((data: { markets: ScoredMarket[]; lastScan: number | null }) => {
        setMarkets(data.markets ?? []);
        setLastScan(data.lastScan);
      })
      .catch(console.error);
  }, []);

  const handleEvent = useCallback((event: unknown) => {
    const e = event as { type: string; payload: unknown };
    if (e.type === 'scan:complete') {
      const p = e.payload as { markets: ScoredMarket[]; timestamp: number };
      setMarkets(p.markets ?? []);
      setLastScan(p.timestamp ?? Date.now());
    }
  }, []);

  const sseConnected = useSSE('/api/events', handleEvent);

  const displayed = markets
    .filter((sm) => category === 'all' || sm.market.category === category)
    .sort((a, b) => b.weightedScore - a.weightedScore);

  return (
    <div className="max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-4">
          <h1 className="text-xl font-semibold text-gray-100">Market Scanner</h1>
          <LiveIndicator connected={sseConnected} />
        </div>
        <span className="text-xs text-gray-500">Last scan: {lastScanDisplay}</span>
      </div>

      <div className="rounded-xl border border-[#1e1e2e] bg-[#13131a] p-4 mb-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-1">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`rounded-lg px-3 py-1 text-xs capitalize transition-colors ${
                category === cat
                  ? 'bg-[#00d26a]/20 text-[#00d26a]'
                  : 'text-gray-400 hover:text-gray-200 hover:bg-[#1e1e2e]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
        <div className="ml-auto text-xs text-gray-500">
          {displayed.length} market{displayed.length !== 1 ? 's' : ''}
        </div>
      </div>

      {displayed.length === 0 ? (
        <div className="rounded-xl border border-[#1e1e2e] bg-[#13131a] p-12 text-center text-gray-500">
          No markets yet — Haiku scans in the background once a campaign is active.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {displayed.map((sm) => (
            <MarketCard key={sm.market.ticker} sm={sm} />
          ))}
        </div>
      )}
    </div>
  );
}
