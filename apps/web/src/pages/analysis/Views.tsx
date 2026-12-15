import type { AnalysisResponse } from '@replan/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { BarChart, Legend, LineChart, shortDate } from '../../components/charts';
import { Card } from '../../components/ui';
import { BLOCK_KIND_LABELS } from '../../lib/blocks';
import { fetchComparison, pausedWeeks } from '../../lib/analysis';

type A = AnalysisResponse;

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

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
