import {
  metricEntrySchema,
  metricSchema,
  newId,
  type Metric,
  type MetricCreateBody,
  type MetricEditBody,
  type MetricEntry,
  type MetricEntryBody,
} from '@replan/shared';
import { z } from 'zod';
import { api, deviceTimeZone } from './api';
import { cachedGet, enqueue, type OutboxEntry } from './offline';

export const METRICS_KEY = ['metrics'] as const;

export const listMetrics = async (): Promise<Metric[]> =>
  z.array(metricSchema).parse(await cachedGet('metrics', () => api('/api/metrics')));
export const getMetric = async (id: string): Promise<Metric> =>
  metricSchema.parse(await api(`/api/metrics/${id}`));
export const listEntries = async (id: string): Promise<MetricEntry[]> =>
  z.array(metricEntrySchema).parse(await api(`/api/metrics/${id}/entries`));
export const createMetric = async (body: MetricCreateBody): Promise<Metric> =>
  metricSchema.parse(await api('/api/metrics', { body }));
export const editMetric = async (id: string, body: MetricEditBody): Promise<Metric> =>
  metricSchema.parse(await api(`/api/metrics/${id}`, { method: 'PATCH', body }));
export const archiveMetric = async (id: string, archived: boolean): Promise<Metric> =>
  metricSchema.parse(
    await api(`/api/metrics/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
  );

/** Queues an entry (or a new version of one) in the outbox; works offline. */
export async function saveEntry(
  metric: Pick<Metric, 'id' | 'valueKind'>,
  input: { value: string; note: string; previous?: MetricEntry | null },
): Promise<MetricEntry> {
  const id = newId();
  const loggedAt = new Date().toISOString();
  const text = metric.valueKind === 'text';
  const body: MetricEntryBody = {
    id,
    metric_id: metric.id,
    value_num: text ? null : Number(input.value.replace(',', '.')),
    value_text: text ? input.value.trim() : null,
    note: input.note.trim() || null,
    // An edit keeps the original time, so the entry stays on its day.
    logged_at: input.previous?.loggedAt ?? loggedAt,
    supersedes_id: input.previous?.id ?? null,
  };
  const preview: MetricEntry = {
    id,
    metricId: metric.id,
    valueNum: body.value_num ?? null,
    valueText: body.value_text ?? null,
    note: body.note ?? null,
    loggedAt: body.logged_at,
    tz: deviceTimeZone(),
    version: (input.previous?.version ?? 0) + 1,
    supersedesId: input.previous?.id ?? null,
    deleted: false,
  };
  await enqueue('/api/metric-entries', body, preview, 'metric');
  return preview;
}

export async function deleteEntry(entry: MetricEntry): Promise<void> {
  const id = newId();
  const loggedAt = new Date().toISOString();
  await enqueue(
    `/api/metric-entries/${entry.id}/delete`,
    { id, logged_at: loggedAt },
    { ...entry, id, loggedAt, version: entry.version + 1, supersedesId: entry.id, deleted: true },
    'metric',
  );
}

/** Server entries plus queued ones, as the current list (newest first). */
export function mergeEntries(server: MetricEntry[], outbox: OutboxEntry[], metricId: string) {
  const local = outbox.flatMap((e) =>
    e.kind === 'metric' && e.preview.metricId === metricId ? [e.preview] : [],
  );
  const all = [...server, ...local];
  const superseded = new Set(all.map((e) => e.supersedesId).filter(Boolean));
  return {
    entries: all
      .filter((e) => !superseded.has(e.id) && !e.deleted)
      .sort((a, b) => (a.loggedAt < b.loggedAt ? 1 : -1)),
    pending: new Set(local.map((e) => e.id)),
  };
}

/** Client check before queuing, so the outbox only holds writes the server takes. */
export function valueProblem(
  metric: Pick<Metric, 'valueKind' | 'scaleMin' | 'scaleMax'>,
  value: string,
): string | null {
  if (metric.valueKind === 'text') return value.trim() ? null : 'Enter some text';
  const n = Number(value.replace(',', '.'));
  if (value.trim() === '' || !Number.isFinite(n)) return 'Enter a number';
  if (metric.valueKind === 'scale') {
    if (
      !Number.isInteger(n) ||
      n < (metric.scaleMin ?? -Infinity) ||
      n > (metric.scaleMax ?? Infinity)
    ) {
      return `Pick a whole number from ${metric.scaleMin} to ${metric.scaleMax}`;
    }
  }
  return null;
}
