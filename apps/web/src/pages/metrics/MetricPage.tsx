import { formatMetricValue, type MetricEntry } from '@replan/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button, Card, ErrorText, formatDateTime } from '../../components/ui';
import { errorText } from '../../lib/blocks';
import {
  METRICS_KEY,
  archiveMetric,
  deleteEntry,
  editMetric,
  getMetric,
  listEntries,
  listMetrics,
  mergeEntries,
} from '../../lib/metrics';
import { onSynced, useOutbox } from '../../lib/offline';
import { KIND_TEXT, MetricForm, toNum } from './MetricForm';
import { MetricEntrySheet } from './MetricEntrySheet';

/** One metric: quick entry, entries (edit and remove make new versions), settings. */
export function MetricPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const outbox = useOutbox();
  const metric = useQuery({ queryKey: [...METRICS_KEY, id], queryFn: () => getMetric(id) });
  const all = useQuery({ queryKey: METRICS_KEY, queryFn: listMetrics });
  const entries = useQuery({
    queryKey: [...METRICS_KEY, id, 'entries'],
    queryFn: () => listEntries(id),
  });
  const [sheet, setSheet] = useState<{ previous: MetricEntry | null } | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => onSynced(() => void qc.invalidateQueries({ queryKey: METRICS_KEY })), [qc]);

  if (metric.isPending) return <p className="py-6 text-sm text-slate-500">Loading…</p>;
  if (metric.isError) {
    return (
      <p role="alert" className="py-6 text-sm text-red-600">
        {errorText(metric.error)}
      </p>
    );
  }
  const m = metric.data;
  const { entries: list, pending } = mergeEntries(entries.data ?? [], outbox, id);

  return (
    <section className="py-6">
      <Link to="/more/metrics" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ Metrics
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">{m.name}</h1>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        {[
          KIND_TEXT[m.valueKind],
          m.valueKind === 'scale' ? `${m.scaleMin}–${m.scaleMax}` : null,
          m.unit,
          m.archivedAt ? 'archived' : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {!m.archivedAt && (
        <Button className="mt-4" onClick={() => setSheet({ previous: null })}>
          Log {m.name}
        </Button>
      )}

      <h2 className="mt-6 text-lg font-semibold">Entries</h2>
      {list.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">No entries yet.</p>
      ) : (
        <ul
          aria-label="Entries"
          className="mt-2 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white text-sm shadow-sm dark:divide-slate-700 dark:bg-slate-800"
        >
          {list.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
              <div className="min-w-0">
                <p className="font-medium">
                  {formatMetricValue(m, e)}
                  {pending.has(e.id) ? ' · not synced' : ''}
                </p>
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {formatDateTime(e.loggedAt)}
                  {e.note ? ` · ${e.note}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button variant="link" onClick={() => setSheet({ previous: e })}>
                  Edit
                </Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    if (window.confirm('Remove this entry?')) void deleteEntry(e);
                  }}
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Card className="mt-6 space-y-3">
        {editing ? (
          <MetricForm
            initial={{
              name: m.name,
              unit: m.unit ?? '',
              valueKind: m.valueKind,
              scaleMin: String(m.scaleMin ?? ''),
              scaleMax: String(m.scaleMax ?? ''),
              reminder: m.reminder,
            }}
            kindFixed
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={async (v) => {
              await editMetric(id, {
                name: v.name,
                unit: v.unit.trim() || null,
                ...(m.valueKind === 'scale'
                  ? { scale_min: toNum(v.scaleMin), scale_max: toNum(v.scaleMax) }
                  : {}),
                reminder: v.reminder,
              });
              setEditing(false);
              await qc.invalidateQueries({ queryKey: METRICS_KEY });
            }}
          />
        ) : (
          <>
            {!m.archivedAt && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit metric
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={async () => {
                setError('');
                try {
                  await archiveMetric(id, !m.archivedAt);
                  await qc.invalidateQueries({ queryKey: METRICS_KEY });
                } catch (err) {
                  setError(errorText(err));
                }
              }}
            >
              {m.archivedAt ? 'Restore' : 'Archive'}
            </Button>
            <ErrorText>{error}</ErrorText>
          </>
        )}
      </Card>

      {sheet && (
        <MetricEntrySheet
          metrics={all.data ?? [m]}
          initialId={id}
          previous={sheet.previous}
          onClose={() => setSheet(null)}
        />
      )}
    </section>
  );
}
