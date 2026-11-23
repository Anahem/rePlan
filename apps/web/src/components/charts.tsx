import { useId, useState, type ReactNode } from 'react';

/** Short date for axes: "24 Nov". */
export const shortDate = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

const W = 340;
const H = 160;
const PAD = { l: 36, r: 8, t: 8, b: 22 };
const innerW = W - PAD.l - PAD.r;
const innerH = H - PAD.t - PAD.b;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

function Frame({
  label,
  max,
  format,
  children,
  tooltip,
}: {
  label: string;
  max: number;
  format: (v: number) => string;
  children: ReactNode;
  tooltip: ReactNode;
}) {
  const ticks = [0, max / 2, max];
  return (
    <figure className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full touch-pan-y" role="img" aria-label={label}>
        {ticks.map((v) => {
          const y = PAD.t + innerH - (v / max) * innerH;
          return (
            <g key={v}>
              <line
                x1={PAD.l}
                x2={W - PAD.r}
                y1={y}
                y2={y}
                stroke="var(--chart-grid)"
                strokeWidth={1}
              />
              <text
                x={PAD.l - 4}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-500 text-[9px] dark:fill-slate-400"
              >
                {format(v)}
              </text>
            </g>
          );
        })}
        {children}
      </svg>
      {tooltip}
    </figure>
  );
}

function Tip({ x, children }: { x: number; children: ReactNode }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-lg bg-slate-900 px-2 py-1 text-xs whitespace-nowrap text-white shadow dark:bg-slate-100 dark:text-slate-900"
      style={{ left: `${Math.min(85, Math.max(15, (x / W) * 100))}%` }}
    >
      {children}
    </div>
  );
}

export interface Bar {
  key: string;
  label: string;
  value: number | null;
  detail?: string;
  /** Shaded as a paused period. */
  paused?: boolean;
}

/** One series of bars (weeks, usually) with a hover/tap tooltip. */
export function BarChart({
  label,
  bars,
  format = (v) => String(Math.round(v)),
  max: fixedMax,
}: {
  label: string;
  bars: Bar[];
  format?: (v: number) => string;
  max?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = fixedMax ?? niceMax(Math.max(0, ...bars.map((b) => b.value ?? 0)));
  const step = innerW / Math.max(1, bars.length);
  const bw = Math.max(2, Math.min(24, step - 2));
  const h = hover !== null ? bars[hover] : undefined;
  const every = Math.ceil(bars.length / 6);
  return (
    <Frame
      label={label}
      max={max}
      format={format}
      tooltip={
        h && (
          <Tip x={PAD.l + step * (hover! + 0.5)}>
            {h.label}: {h.value === null ? 'none' : format(h.value)}
            {h.detail ? ` · ${h.detail}` : ''}
            {h.paused ? ' · paused' : ''}
          </Tip>
        )
      }
    >
      {bars.map((b, i) => {
        const x = PAD.l + step * i;
        const bh = b.value ? (b.value / max) * innerH : 0;
        return (
          <g
            key={b.key}
            onPointerEnter={() => setHover(i)}
            onPointerDown={() => setHover(i)}
            onPointerLeave={() => setHover((c) => (c === i ? null : c))}
          >
            {b.paused && (
              <rect x={x} y={PAD.t} width={step} height={innerH} fill="var(--chart-band)" />
            )}
            {bh > 0 && (
              <path
                d={`M${x + (step - bw) / 2},${PAD.t + innerH} v${-(bh - Math.min(4, bh))} q0,${-Math.min(4, bh)} ${Math.min(4, bw / 2)},${-Math.min(4, bh)} h${bw - 2 * Math.min(4, bw / 2)} q${Math.min(4, bw / 2)},0 ${Math.min(4, bw / 2)},${Math.min(4, bh)} v${bh - Math.min(4, bh)} z`}
                fill="var(--series-1)"
                opacity={hover === null || hover === i ? 1 : 0.6}
              />
            )}
            {/* Hit target taller and wider than the bar. */}
            <rect x={x} y={PAD.t} width={step} height={innerH} fill="transparent" />
            {i % every === 0 && (
              <text
                x={x + step / 2}
                y={H - 6}
                textAnchor="middle"
                className="fill-slate-500 text-[9px] dark:fill-slate-400"
              >
                {b.label}
              </text>
            )}
          </g>
        );
      })}
    </Frame>
  );
}

export interface Series {
  name: string;
  points: { date: string; value: number }[];
  /** Dots only, no line (scale metrics). */
  dots?: boolean;
  color?: string;
}

const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/** Values over dates, one axis, with a crosshair tooltip and shaded bands. */
export function LineChart({
  label,
  series,
  from,
  to,
  bands = [],
  format = (v) => String(Math.round(v * 10) / 10),
  min: fixedMin,
  max: fixedMax,
}: {
  label: string;
  series: Series[];
  from: string;
  to: string;
  bands?: { start: string; end: string }[];
  format?: (v: number) => string;
  min?: number;
  max?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const clip = useId();
  const all = series.flatMap((s) => s.points.map((p) => p.value));
  const lo = fixedMin ?? Math.min(...all);
  const hiRaw = fixedMax ?? Math.max(...all);
  // Data-fitted axis for values like body weight, with room around a flat line;
  // zero-based when values start near 0.
  const fitted = fixedMin === undefined && lo > 0 && lo > hiRaw * 0.5;
  const spread = Math.max(hiRaw - lo, 1);
  const base = fixedMin ?? (fitted ? Math.floor(lo - spread * 0.5) : 0);
  const max =
    fixedMax ?? base + niceMax(Math.max(1e-9, hiRaw - base + (fitted ? spread * 0.25 : 0)));
  const d0 = dayNum(from);
  const span = Math.max(1, dayNum(to) - d0);
  const x = (d: string) => PAD.l + ((dayNum(d) - d0) / span) * innerW;
  const y = (v: number) => PAD.t + innerH - ((v - base) / (max - base)) * innerH;
  const dates = [...new Set(series.flatMap((s) => s.points.map((p) => p.date)))].sort();
  const near = (px: number) =>
    dates.reduce<string | null>(
      (best, d) => (best === null || Math.abs(x(d) - px) < Math.abs(x(best) - px) ? d : best),
      null,
    );
  return (
    <Frame
      label={label}
      max={max - base}
      format={(v) => format(v + base)}
      tooltip={
        hover && (
          <Tip x={x(hover)}>
            {shortDate(hover)}:{' '}
            {series
              .map((s) => {
                const p = s.points.find((q) => q.date === hover);
                return p ? `${series.length > 1 ? `${s.name} ` : ''}${format(p.value)}` : null;
              })
              .filter(Boolean)
              .join(' · ')}
          </Tip>
        )
      }
    >
      <clipPath id={clip}>
        <rect x={PAD.l} y={PAD.t} width={innerW} height={innerH} />
      </clipPath>
      {bands.map((b, i) => (
        <rect
          key={i}
          x={x(b.start)}
          y={PAD.t}
          width={Math.max(2, x(b.end) - x(b.start))}
          height={innerH}
          fill="var(--chart-band)"
          clipPath={`url(#${clip})`}
        />
      ))}
      {series.map((s, si) => {
        const color = s.color ?? (si === 0 ? 'var(--series-1)' : 'var(--series-2)');
        return (
          <g key={s.name}>
            {!s.dots && s.points.length > 1 && (
              <polyline
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                points={s.points.map((p) => `${x(p.date)},${y(p.value)}`).join(' ')}
              />
            )}
            {(s.dots || s.points.length < 30) &&
              s.points.map((p) => (
                <circle
                  key={p.date}
                  cx={x(p.date)}
                  cy={y(p.value)}
                  r={s.dots ? 4 : 3}
                  fill={color}
                  className="stroke-white dark:stroke-slate-800"
                  strokeWidth={2}
                />
              ))}
          </g>
        );
      })}
      {hover && (
        <line
          x1={x(hover)}
          x2={x(hover)}
          y1={PAD.t}
          y2={PAD.t + innerH}
          className="stroke-slate-400"
          strokeWidth={1}
        />
      )}
      <text x={PAD.l} y={H - 6} className="fill-slate-500 text-[9px] dark:fill-slate-400">
        {shortDate(from)}
      </text>
      <text
        x={W - PAD.r}
        y={H - 6}
        textAnchor="end"
        className="fill-slate-500 text-[9px] dark:fill-slate-400"
      >
        {shortDate(to)}
      </text>
      <rect
        x={PAD.l}
        y={PAD.t}
        width={innerW}
        height={innerH}
        fill="transparent"
        onPointerMove={(e) => {
          const r = (e.currentTarget.ownerSVGElement ?? e.currentTarget).getBoundingClientRect();
          setHover(near(((e.clientX - r.left) / r.width) * W));
        }}
        onPointerLeave={() => setHover(null)}
      />
    </Frame>
  );
}

/** Legend for two or more series. */
export function Legend({ items }: { items: { name: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
      {items.map((i) => (
        <li key={i.name} className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: i.color }} />
          {i.name}
        </li>
      ))}
    </ul>
  );
}
