'use client';

import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  CartesianGrid,
} from 'recharts';
import type { Trade } from '@/lib/types';

export interface PnlPoint {
  ts: number;
  pnl: number;
  label?: string;
}

/** Build cumulative P&L series from a flat list of trades across one or more campaigns. */
export function buildPnlSeries(trades: Trade[]): PnlPoint[] {
  const closed = trades
    .filter((t) => t.status === 'closed' && t.closedAt)
    .sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));

  if (!closed.length) return [];

  // Anchor at zero just before the first trade
  const points: PnlPoint[] = [{ ts: closed[0].closedAt! - 1000, pnl: 0 }];
  let cumulative = 0;
  for (const t of closed) {
    cumulative += t.pnl ?? 0;
    points.push({ ts: t.closedAt!, pnl: Math.round(cumulative * 100) / 100, label: t.ticker });
  }
  return points;
}

function fmtAxisDate(ts: number) {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function fmtTooltipDate(ts: number) {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function CustomTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const p: PnlPoint = payload[0].payload as PnlPoint;
  const pnl = p.pnl;
  return (
    <div className="bg-[#111] border border-[#222] rounded-lg px-3 py-2 shadow-2xl">
      <p className="text-[10px] text-zinc-600 mb-1">{fmtTooltipDate(p.ts)}</p>
      {p.label && <p className="text-[10px] text-zinc-500 mb-0.5">{p.label}</p>}
      <p className={`text-sm font-mono font-semibold ${pnl >= 0 ? 'text-[#00d26a]' : 'text-[#ff4d4f]'}`}>
        {pnl >= 0 ? '+' : ''}${Math.abs(pnl).toFixed(2)}
      </p>
    </div>
  );
}

interface PnlChartProps {
  data: PnlPoint[];
  height?: number;
  /** Show X axis labels */
  showAxis?: boolean;
}

export function PnlChart({ data, height = 160, showAxis = true }: PnlChartProps) {
  if (data.length < 2) {
    return (
      <div className="flex items-center justify-center text-zinc-700 text-xs" style={{ height }}>
        Not enough trade history to chart yet
      </div>
    );
  }

  const finalPnl = data[data.length - 1]?.pnl ?? 0;
  const allPositive = data.every((d) => d.pnl >= 0);
  const lineColor = finalPnl >= 0 ? '#00d26a' : '#ff4d4f';
  const gradientId = `pnlGrad-${Math.random().toString(36).slice(2, 7)}`;

  const minPnl = Math.min(...data.map((d) => d.pnl));
  const maxPnl = Math.max(...data.map((d) => d.pnl));
  // zero-line position as fraction of total range (for split gradient)
  const range = maxPnl - minPnl || 1;
  const zeroPct = allPositive ? '0%' : `${Math.round(((maxPnl) / range) * 100)}%`;

  // Deduplicate axis labels to avoid crowding
  const tickCount = Math.min(5, data.length);

  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={lineColor} stopOpacity={0.18} />
            <stop offset={zeroPct} stopColor={lineColor} stopOpacity={0.05} />
            <stop offset="95%" stopColor={lineColor} stopOpacity={0} />
          </linearGradient>
        </defs>

        <CartesianGrid vertical={false} stroke="#111" strokeDasharray="0" />

        {showAxis && (
          <XAxis
            dataKey="ts"
            type="number"
            domain={['dataMin', 'dataMax']}
            scale="time"
            tickFormatter={fmtAxisDate}
            tick={{ fill: '#3f3f46', fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            tickCount={tickCount}
            interval="preserveStartEnd"
          />
        )}

        <YAxis
          tickFormatter={(v: number) => `$${v >= 0 ? '' : '-'}${Math.abs(v).toFixed(0)}`}
          tick={{ fill: '#3f3f46', fontSize: 10 }}
          axisLine={false}
          tickLine={false}
          width={42}
          domain={['auto', 'auto']}
        />

        <ReferenceLine y={0} stroke="#1f1f1f" strokeWidth={1} />

        <Tooltip content={<CustomTooltip />} cursor={{ stroke: '#333', strokeWidth: 1 }} />

        <Area
          type="monotone"
          dataKey="pnl"
          stroke={lineColor}
          strokeWidth={1.5}
          fill={`url(#${gradientId})`}
          dot={false}
          activeDot={{ r: 3, fill: lineColor, stroke: '#000', strokeWidth: 2 }}
          animationDuration={400}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
