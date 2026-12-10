import type { ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * Chart palette (validated with the dataviz validator, light surface): categorical hues are used
 * in this fixed order and follow the entity, never its rank. Slot 1 is also the single-series
 * colour. Slots 2–5 sit below 3:1 contrast, so every multi-colour chart carries a value legend.
 */
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17'] as const;
export const OTHER = '#a3a3a3';
const AXIS = { fontSize: 11, fill: '#797d76' };
const GRID = '#ece7dd';

type Formatter = (value: number) => string;

function ChartTooltip({ active, payload, label, format, labelFormat }: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number; color?: string; dataKey?: string; payload?: Record<string, unknown> }>;
  label?: string | number;
  format: Formatter;
  labelFormat?: (label: string | number) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-cafe-sand bg-white px-3 py-2 text-xs shadow-lg">
      {label !== undefined && <p className="mb-1 font-semibold text-cafe-ink">{labelFormat ? labelFormat(label) : label}</p>}
      {payload.map((entry) => (
        <p key={String(entry.dataKey ?? entry.name)} className="flex items-center gap-2 text-cafe-ink">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: entry.color }} />
          <span className="text-cafe-muted">{entry.name}</span>
          <span className="ms-auto font-semibold">{format(Number(entry.value ?? 0))}</span>
        </p>
      ))}
    </div>
  );
}

export function ChartFrame({ title, description, children, actions, height = 260 }: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  height?: number;
}) {
  return (
    <section className="min-w-0 rounded-2xl border border-cafe-sand/80 bg-white p-4 shadow-card">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-cafe-ink">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-cafe-muted">{description}</p>}
        </div>
        {actions}
      </div>
      <div style={{ height }}>{children}</div>
    </section>
  );
}

export function EmptyChart({ text }: { text: string }) {
  return <div className="grid h-full place-items-center rounded-xl border border-dashed border-cafe-sand text-xs text-cafe-muted">{text}</div>;
}

/** Line chart over time; an optional comparison series is drawn as a neutral dashed line. */
export function TrendChart({ data, xKey, series, format, xFormat, emptyText }: {
  data: Array<Record<string, string | number | null>>;
  xKey: string;
  series: Array<{ key: string; name: string; color?: string; dashed?: boolean }>;
  format: Formatter;
  xFormat?: (value: string | number) => string;
  emptyText: string;
}) {
  if (!data.length) return <EmptyChart text={emptyText} />;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey={xKey} tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} tickFormatter={xFormat} minTickGap={16} />
        <YAxis tick={AXIS} tickLine={false} axisLine={false} width={72} tickFormatter={(value: number) => format(value)} />
        <Tooltip content={<ChartTooltip format={format} labelFormat={xFormat} />} cursor={{ stroke: '#c9c1b2', strokeWidth: 1 }} />
        {series.map((entry, index) => (
          <Line
            key={entry.key}
            type="monotone"
            dataKey={entry.key}
            name={entry.name}
            stroke={entry.dashed ? OTHER : entry.color ?? SERIES[index % SERIES.length]}
            strokeWidth={2}
            strokeDasharray={entry.dashed ? '5 4' : undefined}
            dot={data.length <= 31 ? { r: 3, strokeWidth: 2, stroke: '#fff' } : false}
            activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Single-series bar chart (magnitude). `highlightKey` marks one bar (e.g. the peak hour). */
export function BarSeries({ data, xKey, valueKey, name, format, xFormat, emptyText, highlightIndex, layout = 'vertical-bars' }: {
  data: Array<Record<string, string | number | null>>;
  xKey: string;
  valueKey: string;
  name: string;
  format: Formatter;
  xFormat?: (value: string | number) => string;
  emptyText: string;
  highlightIndex?: number;
  layout?: 'vertical-bars' | 'horizontal-bars';
}) {
  if (!data.length) return <EmptyChart text={emptyText} />;
  const horizontal = layout === 'horizontal-bars';
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barCategoryGap={2}>
        <CartesianGrid stroke={GRID} vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis type="number" tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(value: number) => format(value)} />
            <YAxis type="category" dataKey={xKey} tick={AXIS} tickLine={false} axisLine={false} width={110} tickFormatter={xFormat} />
          </>
        ) : (
          <>
            <XAxis dataKey={xKey} tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} tickFormatter={xFormat} interval="preserveStartEnd" />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={72} tickFormatter={(value: number) => format(value)} />
          </>
        )}
        <Tooltip content={<ChartTooltip format={format} labelFormat={xFormat} />} cursor={{ fill: 'rgba(37,125,224,0.06)' }} />
        <Bar dataKey={valueKey} name={name} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false}>
          {data.map((_, index) => (
            <Cell key={index} fill={highlightIndex === undefined || highlightIndex === index ? SERIES[0] : '#9ec3ef'} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/**
 * Share of a whole. At most six named slices in fixed colour order; the rest fold into "Other".
 * Always rendered with a legend that states each value and share (identity is never colour-only).
 */
export function DonutChart({ data, format, emptyText, otherLabel }: {
  data: Array<{ key: string; name: string; value: number }>;
  format: Formatter;
  emptyText: string;
  otherLabel: string;
}) {
  const positive = data.filter((entry) => entry.value > 0);
  if (!positive.length) return <EmptyChart text={emptyText} />;
  const named = positive.slice(0, SERIES.length);
  const rest = positive.slice(SERIES.length);
  const slices = [
    ...named.map((entry, index) => ({ ...entry, color: SERIES[index]! })),
    ...(rest.length ? [{ key: '__other', name: otherLabel, value: rest.reduce((sum, entry) => sum + entry.value, 0), color: OTHER }] : []),
  ];
  const total = slices.reduce((sum, entry) => sum + entry.value, 0);
  return (
    <div className="grid h-full grid-cols-1 items-center gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="h-full min-h-[150px]">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={slices} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="88%" paddingAngle={1.5} stroke="#fff" strokeWidth={2} isAnimationActive={false}>
              {slices.map((entry) => <Cell key={entry.key} fill={entry.color} />)}
            </Pie>
            <Tooltip content={<ChartTooltip format={format} />} />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="scrollbar-thin max-h-full space-y-1.5 overflow-y-auto text-xs">
        {slices.map((entry) => (
          <li key={entry.key} className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: entry.color }} />
            <bdi className="min-w-0 flex-1 truncate text-cafe-ink">{entry.name}</bdi>
            <span className="font-semibold text-cafe-ink">{format(entry.value)}</span>
            <span className="w-11 text-end text-cafe-muted">{Math.round((entry.value / total) * 1000) / 10}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ranked list with proportional bars (HTML, so long product names wrap and stay readable). */
export function RankingList({ rows, format, emptyText, secondary }: {
  rows: Array<{ key: string; name: string; value: number; note?: ReactNode }>;
  format: Formatter;
  emptyText: string;
  secondary?: (row: { key: string; name: string; value: number }) => ReactNode;
}) {
  if (!rows.length) return <p className="py-6 text-center text-xs text-cafe-muted">{emptyText}</p>;
  const max = Math.max(...rows.map((row) => Math.abs(row.value)), 1);
  return (
    <ol className="space-y-2.5">
      {rows.map((row, index) => (
        <li key={row.key} className="text-xs">
          <div className="mb-1 flex items-baseline gap-2">
            <span className="w-5 shrink-0 text-cafe-muted">{index + 1}</span>
            <bdi className="min-w-0 flex-1 truncate font-medium text-cafe-ink" title={row.name}>{row.name}</bdi>
            {row.note}
            <span className="font-semibold text-cafe-ink">{format(row.value)}</span>
          </div>
          <div className="ms-7 h-1.5 rounded-full bg-cafe-cream">
            <div className="h-1.5 rounded-full" style={{ width: `${Math.max(2, (Math.abs(row.value) / max) * 100)}%`, background: row.value < 0 ? '#ec4647' : SERIES[0] }} />
          </div>
          {secondary && <div className="ms-7 mt-0.5 text-[11px] text-cafe-muted">{secondary(row)}</div>}
        </li>
      ))}
    </ol>
  );
}
