import type { Metric, MetricEntry } from '@replan/shared';
import { useState } from 'react';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { saveEntry, valueProblem } from '../../lib/metrics';

/**
 * Quick entry for a metric (SPEC §8), from Today or the metric's page. Saves through
 * the outbox, so it works offline. With `previous`, saves a new version of it.
 */
export function MetricEntrySheet({
  metrics,
  initialId,
  previous,
  onClose,
}: {
  metrics: Metric[];
  initialId?: string;
  previous?: MetricEntry | null;
  onClose: () => void;
}) {
  const live = metrics.filter((m) => !m.archivedAt || m.id === initialId);
  const [metricId, setMetricId] = useState(initialId ?? live[0]?.id ?? '');
  const metric = live.find((m) => m.id === metricId);
  const [value, setValue] = useState(
    previous ? (previous.valueText ?? String(previous.valueNum ?? '')) : '',
  );
  const [note, setNote] = useState(previous?.note ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!metric) return;
    const problem = valueProblem(metric, value);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    await saveEntry(metric, { value, note, previous });
    onClose();
  };

  return (
    <Sheet title={previous ? `Edit ${metric?.name ?? 'entry'}` : 'Log metric'} onClose={onClose}>
      {live.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          No metrics yet. Add one in More → Metrics.
        </p>
      ) : (
        <div className="space-y-4">
          {!initialId && (
            <label className="block text-sm font-medium">
              Metric
              <select
                className={inputClass}
                value={metricId}
                onChange={(e) => {
                  setMetricId(e.target.value);
                  setValue('');
                  setError('');
                }}
              >
                {live.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {metric?.valueKind === 'scale' &&
            metric.scaleMin !== null &&
            metric.scaleMax !== null && (
              <div role="radiogroup" aria-label={metric.name} className="flex flex-wrap gap-2">
                {Array.from(
                  { length: Math.min(21, metric.scaleMax - metric.scaleMin + 1) },
                  (_, i) => metric.scaleMin! + i,
                ).map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={value === String(n)}
                    onClick={() => setValue(String(n))}
                    className={`min-h-12 min-w-12 rounded-xl text-base font-semibold ${
                      value === String(n)
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            )}
          {metric?.valueKind === 'number' && (
            <label className="block text-sm font-medium">
              {metric.name}
              {metric.unit ? ` (${metric.unit})` : ''}
              <input
                className={inputClass}
                inputMode="decimal"
                autoFocus
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
          {metric?.valueKind === 'text' && (
            <label className="block text-sm font-medium">
              {metric.name}
              <textarea
                className={`${inputClass} py-2`}
                rows={3}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
          <label className="block text-sm font-medium">
            Note (optional)
            <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <ErrorText>{error}</ErrorText>
          <Button disabled={busy || !metric} onClick={() => void save()}>
            Save
          </Button>
        </div>
      )}
    </Sheet>
  );
}
