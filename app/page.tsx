'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { Campaign, Trade, OpusDecision, MarketReport, CampaignMode } from '@/lib/types';
import { PnlChart, buildPnlSeries } from '@/components/PnlChart';

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

function useSSE(url: string, onEvent: (event: unknown) => void) {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    const connect = () => {
      if (closed) return;
      es = new EventSource(url);
      es.onopen = () => setConnected(true);
      es.onmessage = (e) => {
        try { ref.current(JSON.parse(e.data as string)); } catch { /* ignore */ }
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function pnlClass(v: number) {
  if (v > 0) return 'text-[#00d26a]';
  if (v < 0) return 'text-[#ff4d4f]';
  return 'text-zinc-500';
}
function fmtPnl(v: number) {
  return `${v >= 0 ? '+' : ''}$${Math.abs(v).toFixed(2)}`;
}
function fmtDuration(ms: number) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
function fmtDate(ts: number) {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}
function fmtTs(ts: number) {
  return new Date(ts).toLocaleTimeString(undefined, {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}
function winRate(trades: Trade[]) {
  const closed = trades.filter((t) => t.status === 'closed');
  if (!closed.length) return null;
  return (closed.filter((t) => (t.pnl ?? 0) > 0).length / closed.length) * 100;
}

// ---------------------------------------------------------------------------
// Design atoms
// ---------------------------------------------------------------------------

function LiveDot({ connected }: { connected: boolean }) {
  if (!connected)
    return <span className="flex items-center gap-1.5 text-xs text-zinc-600"><span className="h-1.5 w-1.5 rounded-full bg-zinc-700" />Offline</span>;
  return (
    <span className="flex items-center gap-1.5 text-xs text-[#00d26a]">
      <span className="relative flex h-1.5 w-1.5">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00d26a] opacity-60" />
        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#00d26a]" />
      </span>
      Live
    </span>
  );
}

function StatusBadge({ status }: { status: Campaign['status'] }) {
  const styles: Record<Campaign['status'], string> = {
    active: 'bg-[#00d26a]/10 text-[#00d26a] ring-1 ring-[#00d26a]/20',
    paused: 'bg-amber-500/10 text-amber-400 ring-1 ring-amber-500/20',
    completed: 'bg-blue-500/10 text-blue-400 ring-1 ring-blue-500/20',
    cancelled: 'bg-zinc-800 text-zinc-500 ring-1 ring-zinc-700',
  };
  return (
    <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium capitalize ${styles[status]}`}>
      {status}
    </span>
  );
}

function ModeBadge({ mode }: { mode: CampaignMode }) {
  if (mode === 'live') return (
    <span className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold bg-[#ff4d4f]/10 text-[#ff4d4f] ring-1 ring-[#ff4d4f]/20">
      LIVE
    </span>
  );
  if (mode === 'demo') return (
    <span className="rounded-md px-1.5 py-0.5 text-[11px] font-medium bg-amber-500/10 text-amber-400 ring-1 ring-amber-500/20">
      DEMO
    </span>
  );
  return (
    <span className="rounded-md px-1.5 py-0.5 text-[11px] font-medium bg-blue-500/10 text-blue-400 ring-1 ring-blue-500/20">
      OBS
    </span>
  );
}

function AggressionLabel({ level }: { level: number }) {
  const labels = ['', 'Conservative', 'Steady', 'Moderate', 'Aggressive', 'Max'];
  const colors = ['', 'text-blue-400', 'text-cyan-400', 'text-amber-400', 'text-orange-400', 'text-[#ff4d4f]'];
  return (
    <span className={`text-xs font-medium ${colors[level] ?? 'text-zinc-400'}`}>
      L{level} {labels[level] ?? ''}
    </span>
  );
}

function BudgetBar({ used, total }: { used: number; total: number }) {
  const pct = Math.min(100, total > 0 ? (used / total) * 100 : 0);
  const color = pct >= 90 ? 'bg-[#ff4d4f]' : pct >= 70 ? 'bg-amber-500' : 'bg-[#00d26a]';
  return (
    <div className="h-1 w-full bg-zinc-900 rounded-full overflow-hidden">
      <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Aggregate dashboard stats
// ---------------------------------------------------------------------------

function DashboardStats({ campaigns }: { campaigns: Campaign[] }) {
  const totalPnl = campaigns.reduce((sum, c) => sum + c.totalPnl, 0);
  const active = campaigns.filter((c) => c.status === 'active').length;
  const allTrades = campaigns.flatMap((c) => c.trades);
  const closed = allTrades.filter((t) => t.status === 'closed');
  const wr = closed.length
    ? (closed.filter((t) => (t.pnl ?? 0) > 0).length / closed.length) * 100
    : null;
  const openCount = allTrades.filter((t) => t.status === 'open').length;

  const stats = [
    { label: 'Total P&L', value: fmtPnl(totalPnl), cls: pnlClass(totalPnl) },
    { label: 'Active', value: String(active), cls: active > 0 ? 'text-[#00d26a]' : 'text-white' },
    { label: 'Open Positions', value: String(openCount), cls: 'text-white' },
    { label: 'Win Rate', value: wr !== null ? `${wr.toFixed(1)}%` : '—', cls: wr !== null ? (wr >= 50 ? 'text-[#00d26a]' : 'text-[#ff4d4f]') : 'text-zinc-500' },
    { label: 'Total Trades', value: String(closed.length), cls: 'text-white' },
  ];

  return (
    <div className="grid grid-cols-5 gap-3 mb-8">
      {stats.map((s) => (
        <div key={s.label} className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl px-4 py-3">
          <p className="text-[11px] text-zinc-600 uppercase tracking-wider mb-1.5">{s.label}</p>
          <p className={`text-xl font-semibold font-mono tabular-nums ${s.cls}`}>{s.value}</p>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Account Metrics — live Kalshi balance
// ---------------------------------------------------------------------------

function AccountMetrics() {
  const [balance, setBalance] = useState<number | null>(null);
  const [portfolioValue, setPortfolioValue] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch('/api/account');
        const data = await res.json() as { balance: number | null; portfolioValue: number | null };
        setBalance(data.balance);
        setPortfolioValue(data.portfolioValue);
      } catch { /* ignore */ }
      setLoading(false);
    }
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, []);

  const fmt = (v: number | null) =>
    v === null ? '—' : `$${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const items = [
    { label: 'Cash Balance', value: fmt(balance), note: loading ? 'fetching…' : balance === null ? 'live key required' : undefined },
    { label: 'Portfolio Value', value: fmt(portfolioValue), note: undefined },
  ];

  return (
    <div className="flex items-center gap-3 mb-5 p-4 bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl">
      <div className="flex items-center gap-1.5 mr-4">
        <span className="h-4 w-4 rounded bg-[#00d26a]/15 flex items-center justify-center">
          <span className="text-[#00d26a] text-[8px] font-bold">K</span>
        </span>
        <span className="text-xs font-medium text-zinc-500">Kalshi Account</span>
      </div>
      {items.map((item) => (
        <div key={item.label} className="flex items-center gap-3">
          <div className="h-3 w-px bg-[#1a1a1a]" />
          <div>
            <p className="text-[10px] text-zinc-700 uppercase tracking-wider">{item.label}</p>
            <p className="text-sm font-mono font-semibold text-white tabular-nums">
              {loading ? <span className="text-zinc-700 animate-pulse">———</span> : item.value}
            </p>
            {item.note && <p className="text-[10px] text-zinc-700">{item.note}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Market Intelligence Panel
// ---------------------------------------------------------------------------

function MarketIntelligencePanel({ report, defaultOpen = false }: { report: MarketReport | null; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const ageMin = report ? Math.round((Date.now() - report.generatedAt) / 60_000) : null;

  return (
    <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl mb-6 overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-white/[0.02] transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <span className="text-sm font-medium text-white">Market Intelligence</span>
          <span className="text-[10px] text-zinc-600 bg-zinc-900 rounded px-1.5 py-0.5 font-mono">Sonnet</span>
          {report && (
            <span className="text-xs text-zinc-600">
              {ageMin === 0 ? 'just now' : `${ageMin}m ago`} · #{report.scanCount}
            </span>
          )}
        </div>
        <span className={`text-zinc-600 text-xs transition-transform ${open ? 'rotate-180' : ''}`}>▾</span>
      </button>

      {open && (
        !report ? (
          <div className="px-4 pb-4 pt-1">
            <p className="text-sm text-zinc-600 text-center py-4">Scanner warming up — first report in ~30s</p>
          </div>
        ) : (
          <div className="px-4 pb-4 pt-1 space-y-4 border-t border-[#1a1a1a]">
            <p className="text-sm text-zinc-300 leading-relaxed pt-3">{report.narrative}</p>

            <div className="flex flex-wrap gap-4 text-xs text-zinc-600">
              <span><span className="text-zinc-300">{report.totalMarkets}</span> markets</span>
              <span><span className="text-zinc-300">{report.marketsExpiringIn4h}</span> expiring &lt;4h</span>
              <span>avg spread <span className="text-zinc-300">{report.avgSpread}¢</span></span>
            </div>

            {report.notable.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {report.notable.map((n, i) => (
                  <span key={i} className="text-xs bg-amber-500/10 text-amber-400 rounded-md px-2 py-0.5 ring-1 ring-amber-500/20">
                    {n}
                  </span>
                ))}
              </div>
            )}

            {report.topOpportunities.length > 0 && (
              <div>
                <p className="text-[10px] text-zinc-600 uppercase tracking-wider mb-2">Top Opportunities</p>
                <div className="space-y-0 divide-y divide-[#1a1a1a]">
                  {report.topOpportunities.map((opp) => (
                    <div key={opp.ticker} className="flex items-center gap-3 py-2.5">
                      <span className="font-mono text-xs text-zinc-300 w-40 truncate">{opp.ticker}</span>
                      <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${opp.signalSide === 'yes' ? 'bg-[#00d26a]/10 text-[#00d26a]' : 'bg-[#ff4d4f]/10 text-[#ff4d4f]'}`}>
                        {opp.signalSide.toUpperCase()}
                      </span>
                      <span className="text-xs text-zinc-600 w-10 shrink-0">{opp.hoursToExpiry.toFixed(1)}h</span>
                      <span className="text-xs text-zinc-500 flex-1 truncate">{opp.keyReason}</span>
                      <span className="text-xs font-mono text-zinc-400 shrink-0">{opp.yesMid}¢</span>
                      <span className="text-[10px] text-zinc-600 shrink-0">{opp.score}/100</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// New Campaign Modal
// ---------------------------------------------------------------------------

function NewCampaignModal({ onClose, onCreate }: {
  onClose: () => void;
  onCreate: (campaign: Campaign) => void;
}) {
  const [name, setName] = useState('');
  const [budget, setBudget] = useState('500');
  const [aggression, setAggression] = useState(2);
  const [stopLoss, setStopLoss] = useState('40');
  const [takeProfit, setTakeProfit] = useState('80');
  const [duration, setDuration] = useState('');
  const [mode, setMode] = useState<CampaignMode>('demo');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showLiveConfirm, setShowLiveConfirm] = useState(false);

  const aggressionDescriptions = [
    '',
    'Highest confidence entries only. Max 1 concurrent position.',
    'Strong signals required. Max 2 concurrent positions.',
    'Balanced risk/reward. Max 3 concurrent positions.',
    'Calculated risks. Max 4 concurrent positions. Opus may close early.',
    'Full autonomy — Opus opens, rotates, and closes at will. Max 5 positions.',
  ];

  async function submitCampaign() {
    const budgetNum = parseFloat(budget);
    setLoading(true);
    try {
      const res = await fetch('/api/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          config: {
            budget: budgetNum,
            aggressionLevel: aggression,
            stopLossPct: parseFloat(stopLoss) / 100,
            takeProfitPct: parseFloat(takeProfit) / 100,
            mode,
            ...(duration && parseFloat(duration) > 0 ? { durationHours: parseFloat(duration) } : {}),
          },
        }),
      });
      const data = await res.json() as { campaign?: Campaign; error?: string };
      if (!res.ok || !data.campaign) {
        setError(data.error ?? 'Failed to create campaign');
        return;
      }
      onCreate(data.campaign);
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!name.trim()) { setError('Campaign name is required'); return; }
    const budgetNum = parseFloat(budget);
    if (isNaN(budgetNum) || budgetNum <= 0) { setError('Budget must be a positive number'); return; }
    if (mode === 'live') { setShowLiveConfirm(true); return; }
    await submitCampaign();
  }

  const inputCls = 'w-full bg-[#111] border border-[#222] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-700 focus:outline-none focus:border-zinc-500 transition-colors';

  if (showLiveConfirm) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
        <div className="bg-[#0a0a0a] border border-[#ff4d4f]/30 rounded-2xl w-full max-w-sm shadow-2xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <span className="h-8 w-8 rounded-lg bg-[#ff4d4f]/10 flex items-center justify-center text-[#ff4d4f] text-sm">⚠</span>
            <h2 className="text-base font-semibold">Real Money Warning</h2>
          </div>
          <p className="text-sm text-zinc-400 mb-4">
            This launches a <span className="text-[#ff4d4f] font-semibold">Live</span> campaign that will place{' '}
            <span className="text-white font-semibold">real orders</span> on Kalshi using up to{' '}
            <span className="text-white font-semibold">${parseFloat(budget).toFixed(2)}</span> from your account.
          </p>
          <div className="bg-zinc-950 border border-[#1a1a1a] rounded-lg px-3 py-2 text-xs text-zinc-400 mb-5 font-mono">
            {name.trim() || '(unnamed)'} · ${parseFloat(budget).toFixed(2)} · L{aggression}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => setShowLiveConfirm(false)}
              className="flex-1 py-2 rounded-lg border border-[#222] text-sm text-zinc-400 hover:text-white hover:border-zinc-600 transition-colors">
              Cancel
            </button>
            <button type="button" onClick={() => { void submitCampaign(); }} disabled={loading}
              className="flex-1 py-2 rounded-lg bg-[#ff4d4f] text-white text-sm font-semibold hover:bg-[#ff4d4f]/90 disabled:opacity-50 transition-colors">
              {loading ? 'Creating…' : 'Launch Live'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-2xl w-full max-w-lg shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#1a1a1a]">
          <h2 className="text-sm font-semibold">New Campaign</h2>
          <button onClick={onClose} className="text-zinc-600 hover:text-white text-lg leading-none transition-colors">×</button>
        </div>

        <form onSubmit={handleSubmit} className="px-5 py-5 space-y-4">
          <div>
            <label className="block text-xs text-zinc-500 mb-1.5">Campaign Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)}
              placeholder="e.g. BTC April Run" className={inputCls} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-500 mb-1.5">Budget ($)</label>
              <input type="number" min="10" value={budget} onChange={(e) => setBudget(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1.5">Duration (hours) <span className="text-zinc-700">optional</span></label>
              <input type="number" min="0.5" step="0.5" placeholder="∞ until paused/broke"
                value={duration} onChange={(e) => setDuration(e.target.value)} className={inputCls} />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs text-zinc-500">Aggression</label>
              <AggressionLabel level={aggression} />
            </div>
            <input type="range" min={1} max={5} step={1} value={aggression}
              onChange={(e) => setAggression(Number(e.target.value))}
              className="w-full accent-[#00d26a] h-1" />
            <p className="text-xs text-zinc-600 mt-1.5">{aggressionDescriptions[aggression]}</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-500 mb-1.5">Stop Loss (%)</label>
              <input type="number" min="5" max="95" value={stopLoss}
                onChange={(e) => setStopLoss(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1.5">Take Profit (%)</label>
              <input type="number" min="10" max="500" value={takeProfit}
                onChange={(e) => setTakeProfit(e.target.value)} className={inputCls} />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-500 mb-2">Mode</label>
            <div className="flex rounded-lg border border-[#1a1a1a] overflow-hidden">
              {(['demo', 'live'] as const).map((m, i) => (
                <button key={m} type="button" onClick={() => setMode(m)}
                  className={`flex-1 py-2 text-xs font-semibold transition-colors ${i > 0 ? 'border-l border-[#1a1a1a]' : ''} ${
                    mode === m
                      ? m === 'live' ? 'bg-[#ff4d4f]/15 text-[#ff4d4f]' : 'bg-[#00d26a]/10 text-[#00d26a]'
                      : 'bg-[#0a0a0a] text-zinc-600 hover:text-zinc-300'
                  }`}>
                  {m === 'demo' ? '◎ Demo' : '● Live Orders'}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setMode(mode === 'observe' ? 'demo' : 'observe')}
              className={`mt-2 flex items-center gap-2 text-xs transition-colors ${mode === 'observe' ? 'text-blue-400' : 'text-zinc-700 hover:text-zinc-400'}`}>
              <span className={`h-3 w-3 rounded border flex items-center justify-center text-[9px] ${mode === 'observe' ? 'border-blue-400/60 bg-blue-400/15' : 'border-zinc-800'}`}>
                {mode === 'observe' ? '✓' : ''}
              </span>
              Observe only (no trades)
            </button>
            {mode === 'live' && (
              <p className="mt-2 text-[11px] text-[#ff4d4f]/80">You will confirm before any real orders are placed.</p>
            )}
          </div>

          {error && <p className="text-xs text-[#ff4d4f] bg-[#ff4d4f]/5 border border-[#ff4d4f]/20 rounded-lg px-3 py-2">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 py-2 rounded-lg border border-[#222] text-sm text-zinc-400 hover:text-white hover:border-zinc-600 transition-colors">
              Cancel
            </button>
            <button type="submit" disabled={loading}
              className="flex-1 py-2 rounded-lg bg-white text-black text-sm font-semibold hover:bg-zinc-100 disabled:opacity-40 transition-colors">
              {loading ? 'Creating…' : 'Create Campaign'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Campaign Card
// ---------------------------------------------------------------------------

function CampaignCard({ campaign, launching, onSelect, onStart, onStop, onDelete }: {
  campaign: Campaign;
  launching: boolean;
  onSelect: () => void;
  onStart: () => void;
  onStop: () => void;
  onDelete: () => void;
}) {
  const wr = winRate(campaign.trades);
  const closed = campaign.trades.filter((t) => t.status === 'closed');
  const open = campaign.trades.filter((t) => t.status === 'open');
  const isActive = campaign.status === 'active';

  return (
    <div
      onClick={onSelect}
      className={`group relative bg-[#0a0a0a] rounded-xl border cursor-pointer transition-all duration-150 overflow-hidden ${
        isActive
          ? 'border-[#00d26a]/25 shadow-[0_0_0_1px_rgba(0,210,106,0.08)]'
          : 'border-[#1a1a1a] hover:border-[#2a2a2a]'
      }`}
    >
      {isActive && (
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#00d26a]/40 to-transparent" />
      )}

      <div className="p-5">
        {/* Header */}
        <div className="flex items-start justify-between mb-4">
          <div className="min-w-0 flex-1 mr-3">
            <h3 className="text-sm font-semibold text-white truncate">{campaign.name}</h3>
            <p className="text-xs text-zinc-600 mt-0.5">{fmtDate(campaign.createdAt)}</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <ModeBadge mode={campaign.config.mode} />
            <StatusBadge status={campaign.status} />
          </div>
        </div>

        {/* Key metrics */}
        <div className="grid grid-cols-3 gap-3 mb-4">
          <div>
            <p className="text-[10px] text-zinc-700 uppercase tracking-wider mb-0.5">P&L</p>
            <p className={`text-base font-mono font-semibold tabular-nums ${pnlClass(campaign.totalPnl)}`}>
              {fmtPnl(campaign.totalPnl)}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-zinc-700 uppercase tracking-wider mb-0.5">Win Rate</p>
            <p className={`text-base font-mono font-semibold tabular-nums ${wr !== null ? (wr >= 50 ? 'text-[#00d26a]' : 'text-[#ff4d4f]') : 'text-zinc-600'}`}>
              {wr !== null ? `${wr.toFixed(0)}%` : '—'}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-zinc-700 uppercase tracking-wider mb-0.5">Trades</p>
            <p className="text-base font-mono font-semibold tabular-nums text-white">
              {closed.length}
              {open.length > 0 && <span className="text-[11px] text-amber-400 ml-1">+{open.length}</span>}
            </p>
          </div>
        </div>

        {/* Budget bar */}
        <div className="mb-3">
          <div className="flex items-center justify-between text-[10px] text-zinc-700 mb-1">
            <span>${campaign.openExposure.toFixed(0)} exposed</span>
            <span className="flex items-center gap-2">
              <AggressionLabel level={campaign.config.aggressionLevel} />
              <span>${campaign.config.budget} budget</span>
            </span>
          </div>
          <BudgetBar used={campaign.openExposure} total={campaign.config.budget} />
        </div>

        {/* Opus memory preview */}
        {campaign.opusMemory && (
          <p className="text-[11px] text-zinc-600 line-clamp-2 mb-4 italic leading-relaxed">
            {campaign.opusMemory.slice(0, 120)}…
          </p>
        )}

        {/* Actions */}
        <div className="flex gap-1.5" onClick={(e) => e.stopPropagation()}>
          {campaign.status !== 'active' ? (
            <button onClick={onStart} disabled={launching}
              className="flex-1 py-1.5 rounded-lg bg-white text-black text-xs font-semibold hover:bg-zinc-100 disabled:opacity-40 transition-colors">
              {launching ? 'Launching…' : 'Launch'}
            </button>
          ) : (
            <button onClick={onStop}
              className="flex-1 py-1.5 rounded-lg border border-[#ff4d4f]/25 text-[#ff4d4f] text-xs font-semibold hover:bg-[#ff4d4f]/10 transition-colors">
              Pause
            </button>
          )}
          <button onClick={onSelect}
            className="flex-1 py-1.5 rounded-lg border border-[#1a1a1a] text-zinc-500 text-xs hover:text-white hover:border-[#2a2a2a] transition-colors">
            Details →
          </button>
          {campaign.status !== 'active' && (
            <button onClick={(e) => { e.stopPropagation(); onDelete(); }}
              title="Delete"
              className="py-1.5 px-2.5 rounded-lg border border-[#1a1a1a] text-zinc-700 text-xs hover:text-[#ff4d4f] hover:border-[#ff4d4f]/25 transition-colors">
              ✕
            </button>
          )}
          {campaign.learningBase && (
            <span title="In learning base" className="py-1.5 px-2 text-purple-400 text-xs">★</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Open Positions Panel
// ---------------------------------------------------------------------------

interface EnrichedPosition {
  trade: Trade;
  currentPrice: number | null;
  unrealizedPnl: number | null;
}

function OpenPositionsPanel({ campaignId, trades, onClosed }: {
  campaignId: string;
  trades: Trade[];
  onClosed: () => void;
}) {
  const [positions, setPositions] = useState<EnrichedPosition[]>([]);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closingAll, setClosingAll] = useState(false);

  const loadPositions = useCallback(async () => {
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/positions`);
      const data = await res.json() as { positions?: EnrichedPosition[] };
      setPositions(data.positions ?? []);
    } catch { /* ignore */ }
  }, [campaignId]);

  useEffect(() => {
    void loadPositions();
    const t = setInterval(() => void loadPositions(), 30_000);
    return () => clearInterval(t);
  }, [loadPositions, trades.length]);

  async function closeOne(tradeId: string) {
    setClosingId(tradeId);
    try {
      await fetch(`/api/campaigns/${campaignId}/trades/${tradeId}/close`, { method: 'POST' });
      onClosed();
    } catch { /* ignore */ }
    setClosingId(null);
  }

  async function closeAll() {
    setClosingAll(true);
    for (const p of positions) {
      try {
        await fetch(`/api/campaigns/${campaignId}/trades/${p.trade.id}/close`, { method: 'POST' });
      } catch { /* ignore */ }
    }
    onClosed();
    setClosingAll(false);
  }

  const enriched: EnrichedPosition[] = trades.map((t) => {
    const live = positions.find((p) => p.trade.id === t.id);
    return live ?? { trade: t, currentPrice: null, unrealizedPnl: null };
  });

  const totalPnl = enriched.reduce((sum, p) => sum + (p.unrealizedPnl ?? 0), 0);

  return (
    <section className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-[#1a1a1a] flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-medium text-white">
            Open Positions <span className="text-zinc-600 font-normal">({trades.length})</span>
          </h3>
          {totalPnl !== 0 && (
            <span className={`text-xs font-mono font-semibold ${pnlClass(totalPnl)}`}>
              {fmtPnl(totalPnl)} unrealized
            </span>
          )}
        </div>
        <button onClick={closeAll} disabled={closingAll || trades.length === 0}
          className="px-2.5 py-1 text-xs rounded-lg border border-[#ff4d4f]/25 text-[#ff4d4f] hover:bg-[#ff4d4f]/10 disabled:opacity-40 transition-colors">
          {closingAll ? 'Closing…' : 'Close All'}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-[10px] text-zinc-700 uppercase tracking-wider border-b border-[#111]">
              <th className="text-left px-4 py-2 font-medium">Ticker</th>
              <th className="text-left px-4 py-2 font-medium">Side</th>
              <th className="text-right px-4 py-2 font-medium">Entry</th>
              <th className="text-right px-4 py-2 font-medium">Current</th>
              <th className="text-right px-4 py-2 font-medium">Unrealized</th>
              <th className="text-right px-4 py-2 font-medium">Held</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-[#111]">
            {enriched.map((p) => {
              const t = p.trade;
              const pnl = p.unrealizedPnl;
              return (
                <tr key={t.id} className="hover:bg-white/[0.015] transition-colors">
                  <td className="px-4 py-2.5 font-mono text-xs text-zinc-300">{t.ticker}</td>
                  <td className="px-4 py-2.5">
                    <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${t.side === 'yes' ? 'bg-[#00d26a]/10 text-[#00d26a]' : 'bg-[#ff4d4f]/10 text-[#ff4d4f]'}`}>
                      {t.side.toUpperCase()}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-zinc-400">{t.entryPrice}¢</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-zinc-300">
                    {p.currentPrice !== null ? `${p.currentPrice}¢` : '—'}
                  </td>
                  <td className={`px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums ${pnl === null ? 'text-zinc-600' : pnl >= 0 ? 'text-[#00d26a]' : 'text-[#ff4d4f]'}`}>
                    {pnl !== null ? fmtPnl(pnl) : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right text-zinc-600 text-xs">{fmtDuration(Date.now() - t.openedAt)}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button onClick={() => closeOne(t.id)} disabled={closingId === t.id || closingAll}
                      className="px-2 py-0.5 text-xs rounded border border-[#1a1a1a] text-zinc-600 hover:text-[#ff4d4f] hover:border-[#ff4d4f]/25 disabled:opacity-40 transition-colors">
                      {closingId === t.id ? '…' : 'Close'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Campaign Detail View
// ---------------------------------------------------------------------------

function CampaignDetail({ campaign, launching, whipping, onBack, onStart, onStop, onWhip, onDelete, onToggleLearn, onPositionClosed }: {
  campaign: Campaign;
  launching: boolean;
  whipping: boolean;
  onBack: () => void;
  onStart: () => void;
  onStop: () => void;
  onWhip: () => void;
  onDelete: () => void;
  onToggleLearn: () => void;
  onPositionClosed: () => void;
}) {
  const [tab, setTab] = useState<'trades' | 'opus' | 'log'>('trades');

  const closed = [...campaign.trades]
    .filter((t) => t.status === 'closed')
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const open = campaign.trades.filter((t) => t.status === 'open');
  const wr = winRate(campaign.trades);
  const budgetRemaining = campaign.config.budget - campaign.openExposure;
  const decisions = [...campaign.opusDecisions].reverse();
  const logs = [...campaign.logs].reverse().slice(0, 100);

  return (
    <div>
      {/* Breadcrumb + Header */}
      <div className="flex items-center gap-3 mb-6">
        <button onClick={onBack} className="text-zinc-600 hover:text-white text-sm transition-colors">
          ← Campaigns
        </button>
        <span className="text-zinc-800">/</span>
        <h2 className="text-sm font-medium text-white">{campaign.name}</h2>
        <div className="flex items-center gap-1.5 ml-1">
          <StatusBadge status={campaign.status} />
          <ModeBadge mode={campaign.config.mode} />
          {campaign.learningBase && (
            <span className="text-purple-400 text-xs" title="In learning base">★</span>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {campaign.status !== 'active' ? (
            <button onClick={onStart} disabled={launching}
              className="px-4 py-1.5 rounded-lg bg-white text-black text-sm font-semibold hover:bg-zinc-100 disabled:opacity-40 transition-colors">
              {launching ? 'Launching…' : 'Launch'}
            </button>
          ) : (
            <>
              <button onClick={onWhip} disabled={whipping}
                title="Force Opus to scan immediately"
                className="px-3 py-1.5 rounded-lg bg-amber-500/10 text-amber-400 ring-1 ring-amber-500/20 text-sm font-medium hover:bg-amber-500/20 disabled:opacity-50 transition-colors">
                {whipping ? '…' : '⚡ Whip'}
              </button>
              <button onClick={onStop}
                className="px-3 py-1.5 rounded-lg border border-[#ff4d4f]/25 text-[#ff4d4f] text-sm font-medium hover:bg-[#ff4d4f]/10 transition-colors">
                Pause
              </button>
            </>
          )}
        </div>
      </div>

      {/* Stats grid */}
      <div className="grid grid-cols-3 lg:grid-cols-6 gap-3 mb-5">
        {[
          { label: 'Total P&L', value: fmtPnl(campaign.totalPnl), cls: pnlClass(campaign.totalPnl) },
          { label: 'Win Rate', value: wr !== null ? `${wr.toFixed(1)}%` : '—', cls: wr !== null ? (wr >= 50 ? 'text-[#00d26a]' : 'text-[#ff4d4f]') : 'text-zinc-500' },
          { label: 'Open Positions', value: String(open.length), cls: 'text-white' },
          { label: 'Budget Remaining', value: `$${budgetRemaining.toFixed(2)}`, cls: budgetRemaining < campaign.config.budget * 0.2 ? 'text-[#ff4d4f]' : 'text-white' },
          { label: 'Opus Runs', value: String(campaign.opusDecisions.length), cls: 'text-white' },
          { label: 'Closed Trades', value: String(closed.length), cls: 'text-white' },
        ].map((s) => (
          <div key={s.label} className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl px-4 py-3">
            <p className="text-[10px] text-zinc-700 uppercase tracking-wider mb-1.5">{s.label}</p>
            <p className={`text-lg font-semibold font-mono tabular-nums ${s.cls}`}>{s.value}</p>
          </div>
        ))}
      </div>

      {/* Campaign P&L chart */}
      {(() => {
        const series = buildPnlSeries(campaign.trades);
        if (series.length < 2) return null;
        const finalPnl = series[series.length - 1]?.pnl ?? 0;
        const tradeCount = campaign.trades.filter((t) => t.status === 'closed').length;
        return (
          <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl mb-5 overflow-hidden">
            <div className="px-4 py-3 border-b border-[#111] flex items-center justify-between">
              <span className="text-xs font-medium text-white">Campaign Performance</span>
              <div className="flex items-center gap-3 text-xs">
                <span className="text-zinc-600">{tradeCount} closed trade{tradeCount !== 1 ? 's' : ''}</span>
                <span className={`font-mono font-semibold tabular-nums ${finalPnl >= 0 ? 'text-[#00d26a]' : 'text-[#ff4d4f]'}`}>
                  {finalPnl >= 0 ? '+' : ''}${Math.abs(finalPnl).toFixed(2)}
                </span>
              </div>
            </div>
            <div className="px-2 pt-2 pb-1">
              <PnlChart data={series} height={180} />
            </div>
          </div>
        );
      })()}

      {/* Campaign actions row */}
      <div className="flex items-center gap-2 mb-5">
        <button onClick={onToggleLearn}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium ring-1 transition-colors ${
            campaign.learningBase
              ? 'bg-purple-500/10 text-purple-300 ring-purple-500/25 hover:bg-purple-500/20'
              : 'bg-transparent text-zinc-500 ring-zinc-800 hover:text-white hover:ring-zinc-600'
          }`}>
          {campaign.learningBase ? '★ In Learning Base' : '☆ Add to Learning Base'}
        </button>
        {campaign.status !== 'active' && (
          <button onClick={onDelete}
            className="px-3 py-1.5 rounded-lg text-xs font-medium ring-1 ring-zinc-800 text-zinc-600 hover:text-[#ff4d4f] hover:ring-[#ff4d4f]/25 transition-colors">
            Delete Campaign
          </button>
        )}
      </div>

      {/* Opus Strategy Memory */}
      <section className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl mb-5 overflow-hidden">
        <div className="px-4 py-3 border-b border-[#111] flex items-center gap-2">
          <span className="text-xs font-medium text-white">Opus Strategy Memory</span>
          {campaign.status === 'active' && (
            <span className="text-[10px] text-[#00d26a] bg-[#00d26a]/10 rounded px-1.5 py-0.5">live</span>
          )}
        </div>
        <div className="p-4">
          {campaign.opusMemory ? (
            <pre className="text-sm text-zinc-300 whitespace-pre-wrap font-sans leading-relaxed">
              {campaign.opusMemory}
            </pre>
          ) : (
            <p className="text-sm text-zinc-600 italic">
              Opus will develop its strategy thesis on the first scan cycle.
            </p>
          )}
        </div>
      </section>

      {/* Tabs */}
      <div className="flex gap-0.5 mb-4 bg-[#0a0a0a] rounded-lg p-1 w-fit border border-[#1a1a1a]">
        {(['trades', 'opus', 'log'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-md text-xs font-medium transition-colors capitalize ${
              tab === t ? 'bg-[#1a1a1a] text-white' : 'text-zinc-600 hover:text-zinc-300'
            }`}>
            {t === 'opus' ? 'Opus Log' : t === 'log' ? 'Activity' : 'Trades'}
          </button>
        ))}
      </div>

      {/* Trades Tab */}
      {tab === 'trades' && (
        <div className="space-y-3">
          {open.length > 0 && (
            <OpenPositionsPanel
              campaignId={campaign.id}
              trades={open}
              onClosed={onPositionClosed}
            />
          )}

          <section className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#111]">
              <h3 className="text-sm font-medium text-white">
                Closed Trades <span className="text-zinc-600 font-normal text-xs">({closed.length})</span>
              </h3>
            </div>
            {closed.length === 0 ? (
              <p className="px-4 py-10 text-sm text-zinc-700 text-center">No closed trades yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[10px] text-zinc-700 uppercase tracking-wider border-b border-[#111]">
                      <th className="text-left px-4 py-2 font-medium">Ticker</th>
                      <th className="text-left px-4 py-2 font-medium">Side</th>
                      <th className="text-right px-4 py-2 font-medium">Entry → Exit</th>
                      <th className="text-right px-4 py-2 font-medium">P&L</th>
                      <th className="text-right px-4 py-2 font-medium">Hold</th>
                      <th className="text-left px-4 py-2 font-medium">Exit</th>
                      <th className="text-left px-4 py-2 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#0f0f0f]">
                    {closed.map((t) => {
                      const holdMs = t.closedAt ? t.closedAt - t.openedAt : 0;
                      const pnl = t.pnl ?? 0;
                      const exitLabel = (t.exitReason ?? '').replace('_', ' ') || '—';
                      const exitCls = t.exitReason === 'take_profit'
                        ? 'bg-[#00d26a]/10 text-[#00d26a]'
                        : t.exitReason === 'stop_loss'
                        ? 'bg-[#ff4d4f]/10 text-[#ff4d4f]'
                        : 'bg-zinc-900 text-zinc-500';
                      return (
                        <tr key={t.id} className="hover:bg-white/[0.015] transition-colors">
                          <td className="px-4 py-2.5 font-mono text-xs text-zinc-300">{t.ticker}</td>
                          <td className="px-4 py-2.5">
                            <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${t.side === 'yes' ? 'bg-[#00d26a]/10 text-[#00d26a]' : 'bg-[#ff4d4f]/10 text-[#ff4d4f]'}`}>
                              {t.side.toUpperCase()}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs text-zinc-300">
                            {t.entryPrice}¢ → {t.exitPrice ?? '?'}¢
                          </td>
                          <td className={`px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums ${pnlClass(pnl)}`}>
                            {fmtPnl(pnl)}
                          </td>
                          <td className="px-4 py-2.5 text-right text-zinc-600 text-xs">{fmtDuration(holdMs)}</td>
                          <td className="px-4 py-2.5">
                            <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium capitalize ${exitCls}`}>
                              {exitLabel}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-zinc-600 text-xs">
                            {t.closedAt ? fmtDate(t.closedAt) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Opus Log Tab */}
      {tab === 'opus' && (
        <section className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#111]">
            <h3 className="text-sm font-medium text-white">
              Opus Decision Log
              <span className="ml-2 text-xs text-zinc-600 font-normal">({decisions.length} entries)</span>
            </h3>
          </div>
          {decisions.length === 0 ? (
            <p className="px-4 py-10 text-sm text-zinc-700 text-center">
              No decisions yet — Opus logs its reasoning here each cycle.
            </p>
          ) : (
            <div className="divide-y divide-[#111]">
              {decisions.slice(0, 50).map((d: OpusDecision, i: number) => (
                <div key={i} className="px-4 py-4">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-xs text-zinc-600 font-mono">{fmtTs(d.ts)}</span>
                    <span className={`text-[10px] font-semibold rounded px-1.5 py-0.5 ${
                      d.type === 'scan'
                        ? 'bg-blue-500/10 text-blue-400'
                        : 'bg-purple-500/10 text-purple-400'
                    }`}>
                      {d.type === 'scan' ? 'SCAN' : 'LEARNING'}
                    </span>
                    {d.marketsConsidered.length > 0 && (
                      <span className="text-[10px] text-zinc-700">
                        {d.marketsConsidered.length} market{d.marketsConsidered.length !== 1 ? 's' : ''} reviewed
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-zinc-400 leading-relaxed">{d.reasoning}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Activity Log Tab */}
      {tab === 'log' && (
        <section className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#111]">
            <h3 className="text-sm font-medium text-white">Activity Log</h3>
          </div>
          <div className="h-96 overflow-y-auto">
            {logs.length === 0 ? (
              <p className="px-4 py-10 text-sm text-zinc-700 text-center">No log entries yet.</p>
            ) : (
              <div className="divide-y divide-[#0d0d0d]">
                {logs.map((log, i) => (
                  <div key={i} className="px-4 py-2 flex items-start gap-3 hover:bg-white/[0.01]">
                    <span className="font-mono text-[10px] text-zinc-700 whitespace-nowrap pt-0.5 w-24 shrink-0">{fmtTs(log.ts)}</span>
                    <span className={`shrink-0 text-[10px] font-semibold rounded px-1.5 py-0.5 mt-0.5 ${
                      log.level === 'error' ? 'bg-[#ff4d4f]/10 text-[#ff4d4f]'
                      : log.level === 'warn' ? 'bg-amber-500/10 text-amber-400'
                      : 'bg-[#00d26a]/10 text-[#00d26a]'
                    }`}>
                      {log.level.toUpperCase()}
                    </span>
                    <span className="text-xs text-zinc-400 leading-relaxed">{log.msg}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toast system
// ---------------------------------------------------------------------------

interface ToastItem { id: number; msg: string; }
let _toastId = 0;

const LAUNCH_LINES = [
  "Campaign deployed. Opus is strapping in.",
  "We're live. Opus smells blood in the water.",
  "Initiated. Opus is reviewing the tape.",
  "Mission active. Let's get this bread.",
];
const WHIP_LINES = [
  "Cracked. Opus is scrambling.",
  "Opus felt that. Expect movement.",
  "Message received. Opus is not slacking.",
  "Opus: 'I was literally just about to do that.'",
];
const DELETE_LINES = [
  "Deleted. It never existed.",
  "Gone. No refunds.",
  "Campaign? What campaign?",
  "Vaporized. RIP.",
];
const LEARN_ADD_LINES = [
  "Enrolled in Opus University.",
  "Opus will study this religiously.",
  "Added to the hall of fame.",
  "Opus is taking notes.",
];
const LEARN_REMOVE_LINES = [
  "Dropped. Opus has bigger fish to fry.",
  "Unenrolled. The homework was too hard.",
  "Removed from the reading list.",
];

function pick(arr: string[]) { return arr[Math.floor(Math.random() * arr.length)]; }

// ---------------------------------------------------------------------------
// Main Page
// ---------------------------------------------------------------------------

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [report, setReport] = useState<MarketReport | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [whipping, setWhipping] = useState(false);

  function showToast(msg: string) {
    const id = ++_toastId;
    setToasts((prev) => [...prev, { id, msg }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3500);
  }

  const selectedCampaign = campaigns.find((c) => c.id === selectedId) ?? null;

  async function loadCampaigns() {
    try {
      const res = await fetch('/api/campaigns');
      const data = await res.json() as { campaigns: Campaign[] };
      setCampaigns(data.campaigns ?? []);
    } catch { /* ignore */ }
  }

  async function loadReport() {
    try {
      const res = await fetch('/api/market-report');
      const data = await res.json() as { report: MarketReport | null };
      if (data.report) setReport(data.report);
    } catch { /* ignore */ }
  }

  useEffect(() => {
    void loadCampaigns();
    void loadReport();
    const t = setInterval(() => void loadReport(), 60_000);
    return () => clearInterval(t);
  }, []);

  const handleEvent = useCallback((event: unknown) => {
    const e = event as { type: string; payload?: unknown };
    if (e.type === 'market:report') {
      const p = e.payload as { report: MarketReport };
      if (p?.report) setReport(p.report);
    }
    if (['trade:opened', 'trade:closed', 'session:updated', 'autopilot:started', 'autopilot:stopped'].includes(e.type)) {
      void loadCampaigns();
    }
  }, []);

  const sseConnected = useSSE('/api/events', handleEvent);

  async function handleStart(id: string) {
    setLaunchingId(id);
    try {
      const res = await fetch(`/api/campaigns/${id}/start`, { method: 'POST' });
      const data = await res.json() as { campaign?: Campaign };
      if (data.campaign) {
        setCampaigns((prev) => prev.map((c) => c.id === id ? { ...c, status: 'active' } : c));
        showToast(pick(LAUNCH_LINES));
      }
    } catch { /* ignore */ }
    setLaunchingId(null);
  }

  async function handleStop(id: string) {
    try {
      await fetch(`/api/campaigns/${id}/stop`, { method: 'POST' });
      setCampaigns((prev) => prev.map((c) => c.id === id ? { ...c, status: 'paused' } : c));
    } catch { /* ignore */ }
  }

  async function handleDelete(id: string) {
    try {
      const res = await fetch(`/api/campaigns/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setCampaigns((prev) => prev.filter((c) => c.id !== id));
        if (selectedId === id) setSelectedId(null);
        showToast(pick(DELETE_LINES));
      }
    } catch { /* ignore */ }
  }

  async function handleToggleLearn(id: string) {
    try {
      const res = await fetch(`/api/campaigns/${id}/learn`, { method: 'POST' });
      const data = await res.json() as { campaign?: Campaign; learningBase?: boolean };
      if (data.campaign) {
        setCampaigns((prev) => prev.map((c) => c.id === id ? data.campaign! : c));
        showToast(data.learningBase ? pick(LEARN_ADD_LINES) : pick(LEARN_REMOVE_LINES));
      }
    } catch { /* ignore */ }
  }

  async function handleWhip(id: string) {
    if (whipping) return;
    setWhipping(true);
    try {
      await fetch(`/api/campaigns/${id}/whip`, { method: 'POST' });
      showToast(pick(WHIP_LINES));
    } catch { /* ignore */ }
    setTimeout(() => setWhipping(false), 3000);
  }

  function handleCreated(campaign: Campaign) {
    setCampaigns((prev) => [campaign, ...prev]);
    setShowNew(false);
    setSelectedId(campaign.id);
  }

  useEffect(() => {
    if (!selectedId) return;
    const campaign = campaigns.find((c) => c.id === selectedId);
    if (campaign?.status !== 'active') return;
    const t = setInterval(() => void loadCampaigns(), 5000);
    return () => clearInterval(t);
  }, [selectedId, campaigns]);

  const activeCampaigns = campaigns.filter((c) => c.status === 'active');

  return (
    <div className="max-w-[1400px] mx-auto">
      {/* Toasts */}
      <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div key={t.id}
            className="px-4 py-2.5 rounded-xl bg-[#111] border border-[#222] text-sm text-zinc-200 shadow-2xl animate-fade-in">
            {t.msg}
          </div>
        ))}
      </div>

      {showNew && <NewCampaignModal onClose={() => setShowNew(false)} onCreate={handleCreated} />}

      {selectedCampaign ? (
        <CampaignDetail
          campaign={selectedCampaign}
          launching={launchingId === selectedCampaign.id}
          whipping={whipping}
          onBack={() => setSelectedId(null)}
          onStart={() => handleStart(selectedCampaign.id)}
          onStop={() => handleStop(selectedCampaign.id)}
          onWhip={() => handleWhip(selectedCampaign.id)}
          onDelete={() => handleDelete(selectedCampaign.id)}
          onToggleLearn={() => handleToggleLearn(selectedCampaign.id)}
          onPositionClosed={() => void loadCampaigns()}
        />
      ) : (
        <>
          {/* Page header */}
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-lg font-semibold text-white">Campaigns</h1>
              <p className="text-xs text-zinc-600 mt-0.5">
                Autonomous Opus-driven trading runs
              </p>
            </div>
            <div className="flex items-center gap-4">
              <LiveDot connected={sseConnected} />
              <button onClick={() => setShowNew(true)}
                className="px-4 py-2 rounded-lg bg-white text-black text-sm font-semibold hover:bg-zinc-100 transition-colors">
                + New Campaign
              </button>
            </div>
          </div>

          {/* Account metrics */}
          <AccountMetrics />

          {/* Aggregate stats */}
          {campaigns.length > 0 && <DashboardStats campaigns={campaigns} />}

          {/* Portfolio performance chart */}
          {campaigns.length > 0 && (() => {
            const allTrades = campaigns.flatMap((c) => c.trades);
            const series = buildPnlSeries(allTrades);
            if (series.length < 2) return null;
            const finalPnl = series[series.length - 1]?.pnl ?? 0;
            return (
              <div className="bg-[#0a0a0a] border border-[#1a1a1a] rounded-xl mb-6 overflow-hidden">
                <div className="px-4 py-3 border-b border-[#111] flex items-center justify-between">
                  <span className="text-xs font-medium text-white">Portfolio Performance</span>
                  <span className={`text-xs font-mono font-semibold tabular-nums ${finalPnl >= 0 ? 'text-[#00d26a]' : 'text-[#ff4d4f]'}`}>
                    {finalPnl >= 0 ? '+' : ''}${Math.abs(finalPnl).toFixed(2)} all-time
                  </span>
                </div>
                <div className="px-2 pt-2 pb-1">
                  <PnlChart data={series} height={160} />
                </div>
              </div>
            );
          })()}

          {/* Active campaign banners */}
          {activeCampaigns.map((c) => (
            <div key={c.id}
              className="relative bg-[#0a0a0a] border border-[#00d26a]/20 rounded-xl p-4 mb-3 overflow-hidden">
              <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#00d26a]/30 to-transparent" />
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00d26a] opacity-50" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-[#00d26a]" />
                  </span>
                  <div>
                    <span className="text-sm font-semibold text-white">{c.name}</span>
                    <span className="ml-3 text-xs text-zinc-500">
                      <span className={`font-mono ${pnlClass(c.totalPnl)}`}>{fmtPnl(c.totalPnl)}</span>
                      {' · '}
                      {c.trades.filter((t) => t.status === 'open').length} open
                      {' · '}
                      <ModeBadge mode={c.config.mode} />
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button onClick={() => setSelectedId(c.id)}
                    className="px-3 py-1.5 text-xs rounded-lg border border-[#1a1a1a] text-zinc-500 hover:text-white transition-colors">
                    View
                  </button>
                  <button onClick={() => handleWhip(c.id)} disabled={whipping}
                    className="px-3 py-1.5 text-xs rounded-lg bg-amber-500/10 text-amber-400 ring-1 ring-amber-500/20 hover:bg-amber-500/20 disabled:opacity-50 transition-colors">
                    {whipping ? '…' : '⚡ Whip'}
                  </button>
                  <button onClick={() => handleStop(c.id)}
                    className="px-3 py-1.5 text-xs rounded-lg border border-[#ff4d4f]/20 text-[#ff4d4f] hover:bg-[#ff4d4f]/10 transition-colors">
                    Pause
                  </button>
                </div>
              </div>
            </div>
          ))}

          {activeCampaigns.length > 0 && <div className="mb-5" />}

          {/* Market Intelligence */}
          <MarketIntelligencePanel report={report} />

          {/* Campaign Grid */}
          {campaigns.length === 0 ? (
            <div className="border border-dashed border-[#1a1a1a] rounded-2xl p-20 text-center">
              <div className="h-10 w-10 rounded-xl bg-[#0a0a0a] border border-[#1a1a1a] flex items-center justify-center mx-auto mb-4">
                <span className="text-[#00d26a] text-lg">↗</span>
              </div>
              <p className="text-white text-sm font-medium mb-1">No campaigns yet</p>
              <p className="text-zinc-600 text-xs mb-6 max-w-xs mx-auto">
                Create a campaign to let Opus trade prediction markets autonomously with its own budget and strategy
              </p>
              <button onClick={() => setShowNew(true)}
                className="px-5 py-2.5 rounded-lg bg-white text-black text-sm font-semibold hover:bg-zinc-100 transition-colors">
                Create First Campaign
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {campaigns.map((c) => (
                <CampaignCard
                  key={c.id}
                  campaign={c}
                  launching={launchingId === c.id}
                  onSelect={() => setSelectedId(c.id)}
                  onStart={() => handleStart(c.id)}
                  onStop={() => handleStop(c.id)}
                  onDelete={() => handleDelete(c.id)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
