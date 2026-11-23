import { formatMetricValue } from '@replan/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Card } from '../../components/ui';
import { METRICS_KEY, createMetric, listMetrics } from '../../lib/metrics';
import { MetricForm, toNum, type MetricFormValue } from './MetricForm';

const EMPTY: MetricFormValue = {
  name: '',
  unit: '',
  valueKind: 'number',
  scaleMin: '1',
  scaleMax: '5',
  reminder: { type: 'none' },
};

/** More → Metrics (SPEC §8): definitions with their latest value. */
export function MetricsList() {
  const qc = useQueryClient();
  const metrics = useQuery({ queryKey: METRICS_KEY, queryFn: listMetrics });
  const [adding, setAdding] = useState(false);

  return (
    <section className="py-6">
      <Link to="/more" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ More
      </Link>
      <div className="mt-1 flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Metrics</h1>
        {!adding && (
          <button
            type="button"
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white"
            onClick={() => setAdding(true)}
          >
            + New metric
          </button>
        )}
      </div>
      {adding && (
        <Card className="mt-4">
          <MetricForm
            initial={EMPTY}
            kindFixed={false}
            submitLabel="Create"
            onCancel={() => setAdding(false)}
            onSubmit={async (v) => {
              await createMetric({
                name: v.name,
                unit: v.unit.trim() || null,
                value_kind: v.valueKind,
                scale_min: v.valueKind === 'scale' ? toNum(v.scaleMin) : null,
                scale_max: v.valueKind === 'scale' ? toNum(v.scaleMax) : null,
                reminder: v.reminder,
              });
              setAdding(false);
              await qc.invalidateQueries({ queryKey: METRICS_KEY });
            }}
          />
        </Card>
      )}
      {metrics.isPending && <p className="mt-6 text-sm text-slate-500">Loading…</p>}
      {metrics.data?.length === 0 && !adding && (
        <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">
          No metrics yet. Weight (kg), body fat (%) or hair quality (1–5) are common ones.
        </p>
      )}
      {!!metrics.data?.length && (
        <ul
          aria-label="Metrics"
          className="mt-4 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white shadow-sm dark:divide-slate-700 dark:bg-slate-800"
        >
          {metrics.data.map((m) => (
            <li key={m.id}>
              <Link
                to={`/more/metrics/${m.id}`}
                className="flex min-h-12 items-center justify-between gap-2 px-4 py-2.5"
              >
                <span className={`font-medium ${m.archivedAt ? 'text-slate-400' : ''}`}>
                  {m.name}
                  {m.archivedAt ? ' (archived)' : ''}
                </span>
                <span className="truncate text-sm text-slate-500 dark:text-slate-400">
                  {m.latest ? formatMetricValue(m, m.latest) : 'No entries'}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
