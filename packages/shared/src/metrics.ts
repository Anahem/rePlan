import { z } from 'zod';
import { WEEKDAYS } from './block.js';
import { ulidSchema } from './journal.js';

// Metrics (SPEC §8): user-defined, outside blocks, versioned entries.

export const METRIC_KINDS = ['number', 'scale', 'text'] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

export const metricReminderSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('none') }),
  z.strictObject({ type: z.literal('daily'), time }),
  z.strictObject({ type: z.literal('weekly'), weekday: z.enum(WEEKDAYS), time }),
]);
export type MetricReminder = z.infer<typeof metricReminderSchema>;

const name = z.string().trim().min(1, 'Name is required').max(80);
const unit = z.string().trim().max(20).nullable().default(null);

function checkScale(
  b: { value_kind?: MetricKind; scale_min?: number | null; scale_max?: number | null },
  ctx: z.RefinementCtx,
) {
  if (b.value_kind !== 'scale') return;
  if (b.scale_min == null || b.scale_max == null) {
    ctx.addIssue({ code: 'custom', path: ['scale_max'], message: 'A scale needs a min and a max' });
  } else if (b.scale_min >= b.scale_max) {
    ctx.addIssue({ code: 'custom', path: ['scale_max'], message: 'Max must be above min' });
  }
}

export const metricCreateBodySchema = z
  .strictObject({
    name,
    unit,
    value_kind: z.enum(METRIC_KINDS),
    scale_min: z.number().int().nullable().default(null),
    scale_max: z.number().int().nullable().default(null),
    reminder: metricReminderSchema.default({ type: 'none' }),
  })
  .superRefine(checkScale);
export type MetricCreateBody = z.input<typeof metricCreateBodySchema>;

/** The kind is fixed once created, so old entries keep their meaning. */
export const metricEditBodySchema = z.strictObject({
  name: name.optional(),
  unit: unit.optional(),
  scale_min: z.number().int().nullable().optional(),
  scale_max: z.number().int().nullable().optional(),
  reminder: metricReminderSchema.optional(),
});
export type MetricEditBody = z.input<typeof metricEditBodySchema>;

export const metricEntryBodySchema = z.strictObject({
  id: ulidSchema,
  metric_id: z.string().min(1),
  value_num: z.number().finite().nullable().default(null),
  value_text: z.string().trim().max(2000).nullable().default(null),
  note: z.string().trim().max(2000).nullable().default(null),
  logged_at: z.iso.datetime({ offset: true }),
  supersedes_id: z.string().nullable().default(null),
});
export type MetricEntryBody = z.input<typeof metricEntryBodySchema>;

export const metricEntryDeleteBodySchema = z.strictObject({
  id: ulidSchema,
  logged_at: z.iso.datetime({ offset: true }),
});

/** Checks an entry's value against its metric. Returns issues, empty when fine. */
export function entryValueIssues(
  def: { valueKind: MetricKind; scaleMin: number | null; scaleMax: number | null },
  entry: { value_num: number | null; value_text: string | null },
): { path: string; message: string }[] {
  if (def.valueKind === 'text') {
    return entry.value_text ? [] : [{ path: 'value_text', message: 'Enter some text' }];
  }
  if (entry.value_num === null) return [{ path: 'value_num', message: 'Enter a number' }];
  if (def.valueKind === 'scale') {
    const { scaleMin: min, scaleMax: max } = def;
    if (
      !Number.isInteger(entry.value_num) ||
      (min !== null && entry.value_num < min) ||
      (max !== null && entry.value_num > max)
    ) {
      return [{ path: 'value_num', message: `Pick a whole number from ${min} to ${max}` }];
    }
  }
  return [];
}

export const metricEntrySchema = z.object({
  id: z.string(),
  metricId: z.string(),
  valueNum: z.number().nullable(),
  valueText: z.string().nullable(),
  note: z.string().nullable(),
  loggedAt: z.string(),
  tz: z.string(),
  version: z.number(),
  supersedesId: z.string().nullable(),
  deleted: z.boolean(),
});
export type MetricEntry = z.infer<typeof metricEntrySchema>;

export const metricSchema = z.object({
  id: z.string(),
  name: z.string(),
  unit: z.string().nullable(),
  valueKind: z.enum(METRIC_KINDS),
  scaleMin: z.number().nullable(),
  scaleMax: z.number().nullable(),
  reminder: metricReminderSchema,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  latest: metricEntrySchema.nullable(),
  entryCount: z.number(),
});
export type Metric = z.infer<typeof metricSchema>;

/**
 * Current entries (SPEC §3 versioning): versions nobody superseded, without
 * deleted ones, newest `logged_at` first.
 */
export function currentEntries<
  T extends { id: string; supersedesId: string | null; deleted: boolean; loggedAt: string },
>(rows: readonly T[]): T[] {
  const superseded = new Set(rows.map((r) => r.supersedesId).filter((x): x is string => !!x));
  return rows
    .filter((r) => !superseded.has(r.id) && !r.deleted)
    .sort((a, b) =>
      a.loggedAt === b.loggedAt ? (a.id < b.id ? 1 : -1) : a.loggedAt < b.loggedAt ? 1 : -1,
    );
}

/** "72.4 kg", "4 / 5", or the text. */
export function formatMetricValue(
  def: { valueKind: MetricKind; unit: string | null; scaleMax: number | null },
  e: { valueNum: number | null; valueText: string | null },
): string {
  if (def.valueKind === 'text') return e.valueText ?? '';
  if (e.valueNum === null) return '';
  if (def.valueKind === 'scale') return `${e.valueNum} / ${def.scaleMax ?? '?'}`;
  return def.unit ? `${e.valueNum} ${def.unit}` : String(e.valueNum);
}
