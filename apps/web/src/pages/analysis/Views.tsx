import { RATING_LABELS, type AnalysisResponse } from '@replan/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { BarChart, Legend, LineChart, shortDate } from '../../components/charts';
import { Card } from '../../components/ui';
import { BLOCK_KIND_LABELS, errorText } from '../../lib/blocks';
import { fetchComparison, fetchExerciseHistory, pausedWeeks } from '../../lib/analysis';

type A = AnalysisResponse;

const selectClass =
  'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900';
const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);
const kg = (v: number) => `${Math.round(v).toLocaleString('en-GB')} kg`;

export function Section({
  title,
  children,
  note,
}: {
  title: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <Card>
      <section aria-label={title}>
        <h2 className="text-lg font-semibold">{title}</h2>
        {note && <p className="text-xs text-slate-500 dark:text-slate-400">{note}</p>}
        <div className="mt-2">{children}</div>
      </section>
    </Card>
  );
}

function Empty({ children = 'Nothing logged in this range.' }: { children?: ReactNode }) {
  return <p className="text-sm text-slate-500 dark:text-slate-400">{children}</p>;
}

export function Table({
  head,
  rows,
  label,
}: {
  head: string[];
  rows: ReactNode[][];
  label: string;
}) {
  if (!rows.length) return <Empty />;
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="w-full text-sm" aria-label={label}>
        <thead>
          <tr className="text-left text-xs text-slate-500 dark:text-slate-400">
            {head.map((h, i) => (
              <th key={h} className={`px-1 py-1 font-medium ${i ? 'text-right' : ''}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={`px-1 py-1.5 ${j ? 'text-right tabular-nums' : ''}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const blockName = (a: A, id: string) => a.allBlocks.find((b) => b.id === id)?.name ?? 'Block';
const itemName = (a: A, id: string) => a.items[id]?.name ?? 'Item';
const bandsFor = (a: A, blockIds?: string[]) =>
  a.pauses.filter((p) => !blockIds || blockIds.includes(p.blockId));

// ---------------------------------------------------------------------------

export function AdherenceView({ a }: { a: A }) {
  const blocks = a.blocks.filter((b) => a.adherence.some((r) => r.blockId === b.id));
  if (!blocks.length)
    return (
      <Section title="Adherence">
        <Empty />
      </Section>
    );
  return (
    <>
      {blocks.map((b) => {
        const rows = a.adherence.filter((r) => r.blockId === b.id);
        const paused = pausedWeeks(a.weeks, bandsFor(a, [b.id]));
        const total = rows.reduce(
          (s, r) => ({
            planned: s.planned + r.planned,
            done: s.done + r.done,
            skipped: s.skipped + r.skipped,
            missed: s.missed + r.missed,
          }),
          { planned: 0, done: 0, skipped: 0, missed: 0 },
        );
        return (
          <Section
            key={b.id}
            title={`${BLOCK_KIND_LABELS[b.kind]}: ${b.name}`}
            note={`${pct(total.planned ? total.done / total.planned : null)} done · ${total.skipped} skipped on purpose · ${total.missed} missed · paused weeks shaded`}
          >
            <BarChart
              label={`Weekly adherence for ${b.name}`}
              max={100}
              format={(v) => `${Math.round(v)}%`}
              bars={a.weeks.map((w) => {
                const r = rows.find((x) => x.week === w);
                return {
                  key: w,
                  label: shortDate(w),
                  value: r?.rate != null ? r.rate * 100 : null,
                  detail: r
                    ? `${r.done}/${r.planned} · ${r.skipped} skipped · ${r.missed} missed`
                    : undefined,
                  paused: paused.has(w),
                };
              })}
            />
          </Section>
        );
      })}
    </>
  );
}

function KeyedBars({
  a,
  data,
  label,
  format,
  keys,
  keyName,
}: {
  a: A;
  data: { week: string; key: string; value: number }[];
  label: string;
  format?: (v: number) => string;
  keys: { id: string; name: string }[];
  keyName: string;
}) {
  const [key, setKey] = useState<string>('');
  const chosen = key && keys.some((k) => k.id === key) ? key : (keys[0]?.id ?? '');
  if (!keys.length) return <Empty />;
  const paused = pausedWeeks(a.weeks, bandsFor(a));
  return (
    <>
      <label className="block text-sm">
        <span className="sr-only">{keyName}</span>
        <select
          aria-label={keyName}
          className={selectClass}
          value={chosen}
          onChange={(e) => setKey(e.target.value)}
        >
          {keys.map((k) => (
            <option key={k.id} value={k.id}>
              {k.name}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-2">
        <BarChart
          label={`${label}: ${keys.find((k) => k.id === chosen)?.name}`}
          format={format}
          bars={a.weeks.map((w) => ({
            key: w,
            label: shortDate(w),
            value: data.find((d) => d.week === w && d.key === chosen)?.value ?? null,
            paused: paused.has(w),
          }))}
        />
      </div>
    </>
  );
}

const muscleKeys = (data: { key: string; value: number }[]) => {
  const totals = new Map<string, number>();
  for (const d of data) totals.set(d.key, (totals.get(d.key) ?? 0) + d.value);
  return [...totals].sort((x, y) => y[1] - x[1]).map(([id]) => ({ id, name: id }));
};

export function SetsView({ a }: { a: A }) {
  return (
    <Section
      title="Weekly sets per muscle"
      note="Warm-ups left out; sets-only logs add their set count."
    >
      <KeyedBars
        a={a}
        data={a.weeklySets}
        label="Weekly sets"
        keys={muscleKeys(a.weeklySets)}
        keyName="Muscle"
      />
    </Section>
  );
}

export function VolumeView({ a }: { a: A }) {
  const [by, setBy] = useState<'muscle' | 'exercise'>('muscle');
  const data = by === 'muscle' ? a.volume.byMuscle : a.volume.byExercise;
  const keys =
    by === 'muscle'
      ? muscleKeys(data)
      : muscleKeys(data).map((k) => ({ id: k.id, name: itemName(a, k.id) }));
  return (
    <Section
      title="Volume"
      note="kg × reps of working, drop and superset sets, full-detail logs only."
    >
      <div className="mb-2 flex gap-2" role="group" aria-label="Volume by">
        {(['muscle', 'exercise'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={by === k}
            onClick={() => setBy(k)}
            className={`min-h-9 rounded-full px-3 text-sm ${by === k ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-700'}`}
          >
            Per {k}
          </button>
        ))}
      </div>
      <KeyedBars
        key={by}
        a={a}
        data={data}
        label="Volume"
        format={kg}
        keys={keys}
        keyName={by === 'muscle' ? 'Muscle' : 'Exercise'}
      />
    </Section>
  );
}

export function PrsView({ a }: { a: A }) {
  const rows = [...a.prs].sort((x, y) =>
    itemName(a, x.itemId).localeCompare(itemName(a, y.itemId)),
  );
  return (
    <Section
      title="PRs"
      note="Full-detail working sets. Estimated 1RM by Epley: weight × (1 + reps / 30)."
    >
      <Table
        label="PRs"
        head={['Exercise', 'Heaviest', 'Best e1RM']}
        rows={rows.map((p) => [
          itemName(a, p.itemId),
          <span key="h">
            {p.heaviest.kg} kg × {p.heaviest.reps}
            <span className="block text-xs text-slate-500">{shortDate(p.heaviest.date)}</span>
          </span>,
          <span key="e">
            {p.e1rm.value} kg
            <span className="block text-xs text-slate-500">
              {p.e1rm.kg} × {p.e1rm.reps}, {shortDate(p.e1rm.date)}
            </span>
          </span>,
        ])}
      />
    </Section>
  );
}

export function HistoryView({ a }: { a: A }) {
  const [id, setId] = useState('');
  const chosen = id || a.exercises[0]?.id || '';
  const q = useQuery({
    queryKey: ['analysis', 'history', chosen],
    queryFn: () => fetchExerciseHistory(chosen),
    enabled: !!chosen,
    retry: false,
  });
  const pts = (q.data?.points ?? []).filter((p) => p.weightKg !== null);
  return (
    <Section title="Exercise history" note="Top set per session, across all blocks.">
      {!a.exercises.length ? (
        <Empty />
      ) : (
        <>
          <select
            aria-label="Exercise"
            className={selectClass}
            value={chosen}
            onChange={(e) => setId(e.target.value)}
          >
            {a.exercises.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.sessions})
              </option>
            ))}
          </select>
          {q.error && <p className="mt-2 text-sm text-red-600">{errorText(q.error)}</p>}
          {pts.length > 0 ? (
            <div className="mt-2">
              <LineChart
                label={`Top set weight for ${q.data!.item.name}`}
                from={pts[0]!.date}
                to={pts.at(-1)!.date === pts[0]!.date ? a.to : pts.at(-1)!.date}
                series={[
                  {
                    name: 'Top set',
                    points: pts.map((p) => ({ date: p.date, value: p.weightKg! })),
                  },
                ]}
                format={(v) => `${Math.round(v * 10) / 10} kg`}
              />
              <Table
                label="Sessions"
                head={['Date', 'Top set', 'Sets']}
                rows={[...(q.data?.points ?? [])]
                  .reverse()
                  .slice(0, 12)
                  .map((p) => [
                    <span key="d">
                      {shortDate(p.date)}
                      <span className="block text-xs text-slate-500">{p.blockName}</span>
                    </span>,
                    p.weightKg === null ? 'sets only' : `${p.weightKg} kg × ${p.reps ?? '–'}`,
                    p.sets,
                  ])}
              />
            </div>
          ) : (
            q.data && <Empty>No weighted sets yet.</Empty>
          )}
        </>
      )}
    </Section>
  );
}

export function SwapsView({ a }: { a: A }) {
  const p = a.swaps.prompts;
  return (
    <>
      <Section title="Most common swaps">
        <Table
          label="Most common swaps"
          head={['Slot', 'Planned → used', 'Times']}
          rows={a.swaps.pairs.slice(0, 15).map((s) => [
            <span key="s">
              {s.slotLabel}
              <span className="block text-xs text-slate-500">{blockName(a, s.blockId)}</span>
            </span>,
            `${itemName(a, s.plannedItemId)} → ${itemName(a, s.actualItemId)}`,
            s.count,
          ])}
        />
      </Section>
      <Section title="Swap rate per block">
        <Table
          label="Swap rate"
          head={['Block', 'Swapped', 'Rate']}
          rows={a.swaps.rates.map((r) => [
            blockName(a, r.blockId),
            `${r.swapped} of ${r.logged}`,
            pct(r.rate),
          ])}
        />
      </Section>
      <Section title="Default-change prompts">
        <p className="text-sm">
          Yes {p.yes} · Not now {p.not_now} · Never {p.never} · Waiting {p.open}
        </p>
      </Section>
    </>
  );
}

export function SkincareView({ a }: { a: A }) {
  return (
    <>
      <Section
        title="Streaks"
        note="Days in a row with every step done. Paused days don't break a streak."
      >
        <Table
          label="Streaks"
          head={['Session', 'Current', 'Best']}
          rows={a.skincare.streaks.map((s) => [
            <span key="s">
              {s.sessionName}
              <span className="block text-xs text-slate-500">{blockName(a, s.blockId)}</span>
            </span>,
            `${s.current} d`,
            `${s.best} d`,
          ])}
        />
      </Section>
      <Section title="Product use">
        <Table
          label="Product use"
          head={['Product', 'Uses']}
          rows={a.skincare.usage.map((u) => [itemName(a, u.itemId), u.count])}
        />
      </Section>
      <Section title="New products swapped in">
        <Table
          label="New products"
          head={['Product', 'First used']}
          rows={a.skincare.newProducts.map((n) => [itemName(a, n.itemId), shortDate(n.firstDate)])}
        />
      </Section>
    </>
  );
}

const RATING_COLORS = {
  on_plan: 'bg-emerald-600',
  partly: 'bg-amber-500',
  off: 'bg-red-600',
  unrated: 'bg-slate-300 dark:bg-slate-600',
} as const;

export function DietView({ a }: { a: A }) {
  const r = a.diet.ratings;
  const total = r.on_plan + r.partly + r.off + r.unrated;
  const parts = (['on_plan', 'partly', 'off', 'unrated'] as const).filter((k) => r[k] > 0);
  const label = (k: (typeof parts)[number]) => (k === 'unrated' ? 'No estimate' : RATING_LABELS[k]);
  return (
    <>
      <Section
        title="Meals against guidance"
        note="From Replan estimates: guidelines, not measurements."
      >
        {total === 0 ? (
          <Empty />
        ) : (
          <>
            <div
              className="flex h-4 gap-0.5 overflow-hidden rounded"
              role="img"
              aria-label="Meal ratings"
            >
              {parts.map((k) => (
                <div
                  key={k}
                  className={RATING_COLORS[k]}
                  style={{ width: `${(r[k] / total) * 100}%` }}
                />
              ))}
            </div>
            <ul className="mt-2 grid grid-cols-2 gap-1 text-sm">
              {parts.map((k) => (
                <li key={k} className="flex items-center gap-2">
                  <span className={`inline-block size-2.5 rounded-sm ${RATING_COLORS[k]}`} />
                  {label(k)}: {r[k]} ({Math.round((r[k] / total) * 100)}%)
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Skipped on purpose: {a.diet.skipped}
            </p>
          </>
        )}
      </Section>
      <Section title="Rough kcal per day" note="Sum of each day's meal estimates, low to high.">
        {a.diet.kcal.length ? (
          <>
            <LineChart
              label="Rough kcal per day"
              from={a.from}
              to={a.to}
              bands={bandsFor(a)}
              series={[
                { name: 'High', points: a.diet.kcal.map((d) => ({ date: d.date, value: d.high })) },
                { name: 'Low', points: a.diet.kcal.map((d) => ({ date: d.date, value: d.low })) },
              ]}
              format={(v) => `${Math.round(v)}`}
            />
            <Legend
              items={[
                { name: 'High', color: 'var(--series-1)' },
                { name: 'Low', color: 'var(--series-2)' },
              ]}
            />
          </>
        ) : (
          <Empty>No estimates yet. Replan adds them.</Empty>
        )}
      </Section>
      <Section title="Staples">
        <Table
          label="Staples"
          head={['Staple', 'Days']}
          rows={a.diet.staples.map((s) => [s.name, `${s.days}/${s.of}`])}
        />
      </Section>
    </>
  );
}

export function MetricsView({ a }: { a: A }) {
  if (!a.metrics.length)
    return (
      <Section title="Metrics">
        <Empty>No metric entries in this range.</Empty>
      </Section>
    );
  return (
    <>
      {a.metrics.map((m) => {
        const unit = m.unit ? ` ${m.unit}` : '';
        const series =
          m.valueKind === 'scale'
            ? [{ name: m.name, points: m.points, dots: true }]
            : [
                { name: m.name, points: m.points, dots: true },
                { name: '7-day average', points: m.average },
              ];
        return (
          <Section
            key={m.id}
            title={m.name}
            note={m.valueKind === 'number' ? 'With a 7-day moving average.' : undefined}
          >
            <LineChart
              label={m.name}
              from={a.from}
              to={a.to}
              bands={bandsFor(a)}
              series={series}
              min={m.valueKind === 'scale' ? (m.scaleMin ?? undefined) : undefined}
              max={m.valueKind === 'scale' ? (m.scaleMax ?? undefined) : undefined}
              format={(v) => `${Math.round(v * 10) / 10}${unit}`}
            />
            {series.length > 1 && (
              <Legend
                items={[
                  { name: m.name, color: 'var(--series-1)' },
                  { name: '7-day average', color: 'var(--series-2)' },
                ]}
              />
            )}
          </Section>
        );
      })}
    </>
  );
}

export function CompareView({ a }: { a: A }) {
  const [picked, setPicked] = useState<string[]>([]);
  const q = useQuery({
    queryKey: ['analysis', 'compare', picked],
    queryFn: () => fetchComparison(picked),
    enabled: picked.length >= 2,
    retry: false,
  });
  const kinds = new Set(picked.map((id) => a.allBlocks.find((b) => b.id === id)?.kind));
  const c = q.data?.blocks ?? [];
  const row = (label: string, f: (b: (typeof c)[number]) => ReactNode) => [label, ...c.map(f)];
  return (
    <Section
      title="Block comparison"
      note="Pick two or more blocks, ideally the same kind and purpose."
    >
      <ul className="space-y-1">
        {a.allBlocks.map((b) => (
          <li key={b.id}>
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-5"
                checked={picked.includes(b.id)}
                onChange={(e) =>
                  setPicked((p) =>
                    (e.target.checked ? [...p, b.id] : p.filter((x) => x !== b.id)).slice(0, 6),
                  )
                }
              />
              {BLOCK_KIND_LABELS[b.kind]}: {b.name}
              {b.purposeTag && <span className="text-xs text-slate-500">({b.purposeTag})</span>}
            </label>
          </li>
        ))}
      </ul>
      {kinds.size > 1 && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          Different kinds compare only partly.
        </p>
      )}
      {c.length >= 2 && (
        <div className="mt-3">
          <Table
            label="Comparison"
            head={['', ...c.map((b) => b.name)]}
            rows={[
              row('Days', (b) => b.days),
              row('Adherence', (b) => pct(b.adherence)),
              row('Skipped', (b) => b.skipped),
              row('Missed', (b) => b.missed),
              row('Sets / week', (b) => b.weeklySets),
              row('Volume', (b) => kg(b.volumeKg)),
              row('Swaps', (b) => `${b.swaps} (${pct(b.swapRate)})`),
              ...[...new Set(c.flatMap((b) => b.metrics.map((m) => m.id)))].map((mid) => {
                const any = c.flatMap((b) => b.metrics).find((m) => m.id === mid)!;
                return row(any.name, (b) => {
                  const m = b.metrics.find((x) => x.id === mid);
                  return m?.change == null
                    ? '–'
                    : `${m.change > 0 ? '+' : ''}${m.change}${any.unit ? ` ${any.unit}` : ''}`;
                });
              }),
            ]}
          />
        </div>
      )}
    </Section>
  );
}

export function ReplanView({ a }: { a: A }) {
  const r = a.replan;
  return (
    <>
      <Section title="Replan requests per week">
        <BarChart
          label="Replan requests per week"
          bars={a.weeks.map((w) => ({
            key: w,
            label: shortDate(w),
            value: r.perWeek.find((x) => x.week === w)?.count ?? null,
          }))}
        />
      </Section>
      <Section title="Cost per month">
        <Table
          label="Cost per month"
          head={['Month', 'Cost']}
          rows={r.costPerMonth.map((m) => [m.month, `£${m.gbp.toFixed(3)}`])}
        />
      </Section>
      <Section title="What happened to the changes">
        <Table
          label="Changes per kind"
          head={['Kind', 'Accepted', 'Edited', 'Rejected']}
          rows={r.changes
            .filter((c) => c.accepted + c.edited + c.rejected > 0)
            .map((c) => {
              const t = c.accepted + c.edited + c.rejected;
              return [
                BLOCK_KIND_LABELS[c.kind],
                pct(c.accepted / t),
                pct(c.edited / t),
                pct(c.rejected / t),
              ];
            })}
        />
      </Section>
    </>
  );
}
