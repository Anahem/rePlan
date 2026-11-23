import {
  currentEntries,
  entryValueIssues,
  metricCreateBodySchema,
  metricEditBodySchema,
  metricEntryBodySchema,
  metricEntryDeleteBodySchema,
  metricReminderSchema,
  newId,
  type Metric,
  type MetricEntry,
} from '@replan/shared';
import { asc, eq } from 'drizzle-orm';
import type { Conn } from '../db/index.js';
import { metricDefinitions, metricEntries } from '../db/schema.js';
import { ApiError, parseBody } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { normalizeName } from '@replan/shared';

export type MetricRow = typeof metricDefinitions.$inferSelect;
export type EntryRow = typeof metricEntries.$inferSelect;

function event(
  db: Conn,
  ctx: ActionContext,
  type: string,
  entityType: string,
  entityId: string,
  payload: Record<string, unknown> = {},
) {
  writeEvent(db, { type, entityType, entityId, payload, tz: ctx.tz, at: ctx.now });
}

export function toEntry(row: EntryRow): MetricEntry {
  return {
    id: row.id,
    metricId: row.metricId,
    valueNum: row.valueNum,
    valueText: row.valueText,
    note: row.note,
    loggedAt: row.loggedAt,
    tz: row.tz,
    version: row.version,
    supersedesId: row.supersedesId,
    deleted: row.deleted,
  };
}

function toMetric(row: MetricRow, entries: EntryRow[]): Metric {
  const current = currentEntries(entries.filter((e) => e.metricId === row.id));
  const reminder = metricReminderSchema.safeParse(row.reminder);
  return {
    id: row.id,
    name: row.name,
    unit: row.unit,
    valueKind: row.valueKind,
    scaleMin: row.scaleMin,
    scaleMax: row.scaleMax,
    reminder: reminder.success ? reminder.data : { type: 'none' },
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    latest: current[0] ? toEntry(current[0]) : null,
    entryCount: current.length,
  };
}

function requireMetric(db: Conn, id: string): MetricRow {
  const row = db.select().from(metricDefinitions).where(eq(metricDefinitions.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

export function getMetric(db: Conn, id: string): Metric {
  const row = requireMetric(db, id);
  return toMetric(row, db.select().from(metricEntries).where(eq(metricEntries.metricId, id)).all());
}

/** Every metric, archived last, with its latest entry. */
export function listMetrics(db: Conn): Metric[] {
  const entries = db.select().from(metricEntries).all();
  return db
    .select()
    .from(metricDefinitions)
    .orderBy(asc(metricDefinitions.name))
    .all()
    .map((r) => toMetric(r, entries))
    .sort((a, b) => Number(a.archivedAt !== null) - Number(b.archivedAt !== null));
}

function nameClash(db: Conn, name: string, exceptId?: string) {
  const n = normalizeName(name);
  const clash = db
    .select()
    .from(metricDefinitions)
    .all()
    .find((m) => m.id !== exceptId && m.archivedAt === null && normalizeName(m.name) === n);
  if (clash) {
    throw new ApiError(409, 'name_taken', [
      { path: 'name', message: `${clash.name} already exists` },
    ]);
  }
}

export function createMetric(db: Conn, raw: unknown, ctx: ActionContext): Metric {
  const body = parseBody(metricCreateBodySchema, raw);
  return db.transaction((tx) => {
    nameClash(tx, body.name);
    const id = newId();
    const scale = body.value_kind === 'scale';
    tx.insert(metricDefinitions)
      .values({
        id,
        name: body.name,
        unit: body.unit || null,
        valueKind: body.value_kind,
        scaleMin: scale ? body.scale_min : null,
        scaleMax: scale ? body.scale_max : null,
        reminder: body.reminder,
        createdAt: ctx.now.toISOString(),
      })
      .run();
    event(tx, ctx, 'metric.created', 'metric', id, {
      name: body.name,
      value_kind: body.value_kind,
    });
    return getMetric(tx, id);
  });
}

export function editMetric(db: Conn, id: string, raw: unknown, ctx: ActionContext): Metric {
  const body = parseBody(metricEditBodySchema, raw);
  return db.transaction((tx) => {
    const row = requireMetric(tx, id);
    if (row.archivedAt) throw new ApiError(409, 'archived');
    if (body.name !== undefined) nameClash(tx, body.name, id);
    const next = {
      name: body.name ?? row.name,
      unit: body.unit === undefined ? row.unit : body.unit || null,
      scaleMin: row.valueKind === 'scale' ? (body.scale_min ?? row.scaleMin) : null,
      scaleMax: row.valueKind === 'scale' ? (body.scale_max ?? row.scaleMax) : null,
      reminder: body.reminder ?? row.reminder,
    };
    if (
      row.valueKind === 'scale' &&
      (next.scaleMin === null || next.scaleMax === null || next.scaleMin >= next.scaleMax)
    ) {
      throw new ApiError(400, 'bad_request', [
        { path: 'scale_max', message: 'Max must be above min' },
      ]);
    }
    tx.update(metricDefinitions).set(next).where(eq(metricDefinitions.id, id)).run();
    event(tx, ctx, 'metric.updated', 'metric', id, {
      before: {
        name: row.name,
        unit: row.unit,
        scale_min: row.scaleMin,
        scale_max: row.scaleMax,
        reminder: row.reminder,
      },
      after: {
        name: next.name,
        unit: next.unit,
        scale_min: next.scaleMin,
        scale_max: next.scaleMax,
        reminder: next.reminder,
      },
    });
    return getMetric(tx, id);
  });
}

export function setMetricArchived(
  db: Conn,
  id: string,
  archived: boolean,
  ctx: ActionContext,
): Metric {
  return db.transaction((tx) => {
    const row = requireMetric(tx, id);
    if ((row.archivedAt !== null) === archived) return getMetric(tx, id);
    if (!archived) nameClash(tx, row.name, id);
    tx.update(metricDefinitions)
      .set({ archivedAt: archived ? ctx.now.toISOString() : null })
      .where(eq(metricDefinitions.id, id))
      .run();
    event(tx, ctx, archived ? 'metric.archived' : 'metric.restored', 'metric', id);
    return getMetric(tx, id);
  });
}

/** Current entries of a metric, newest first. */
export function listEntries(db: Conn, id: string): MetricEntry[] {
  requireMetric(db, id);
  return currentEntries(
    db.select().from(metricEntries).where(eq(metricEntries.metricId, id)).all(),
  ).map(toEntry);
}

function findEntry(db: Conn, id: string) {
  return db.select().from(metricEntries).where(eq(metricEntries.id, id)).get();
}

/**
 * New entry, or a new version of one (`supersedes_id`). Idempotent by the client's
 * ULID, so the outbox can send it twice (SPEC §5.11).
 */
export function createEntry(
  db: Conn,
  raw: unknown,
  ctx: ActionContext,
): { entry: MetricEntry; created: boolean } {
  const body = parseBody(metricEntryBodySchema, raw);
  return db.transaction((tx) => {
    const existing = findEntry(tx, body.id);
    if (existing) return { entry: toEntry(existing), created: false };
    const metric = requireMetric(tx, body.metric_id);
    let version = 1;
    if (body.supersedes_id) {
      const prev = findEntry(tx, body.supersedes_id);
      if (!prev || prev.metricId !== metric.id) {
        throw new ApiError(400, 'bad_request', [
          { path: 'supersedes_id', message: 'Unknown entry' },
        ]);
      }
      version = prev.version + 1;
    } else if (metric.archivedAt) {
      throw new ApiError(409, 'archived');
    }
    const value = {
      value_num: metric.valueKind === 'text' ? null : body.value_num,
      value_text: metric.valueKind === 'text' ? body.value_text || null : null,
    };
    const issues = entryValueIssues(metric, value);
    if (issues.length) throw new ApiError(400, 'bad_request', issues);
    tx.insert(metricEntries)
      .values({
        id: body.id,
        metricId: metric.id,
        valueNum: value.value_num,
        valueText: value.value_text,
        note: body.note || null,
        loggedAt: body.logged_at,
        tz: ctx.tz,
        version,
        supersedesId: body.supersedes_id,
      })
      .run();
    event(
      tx,
      ctx,
      body.supersedes_id ? 'metric.edited' : 'metric.logged',
      'metric_entry',
      body.id,
      {
        metric_id: metric.id,
        value_num: value.value_num,
        value_text: value.value_text,
        supersedes_id: body.supersedes_id,
      },
    );
    return { entry: toEntry(findEntry(tx, body.id)!), created: true };
  });
}

/** Removal is a new version marked deleted (SPEC §3). */
export function deleteEntry(db: Conn, id: string, raw: unknown, ctx: ActionContext): MetricEntry {
  const body = parseBody(metricEntryDeleteBodySchema, raw);
  return db.transaction((tx) => {
    const existing = findEntry(tx, body.id);
    if (existing) return toEntry(existing);
    const prev = findEntry(tx, id);
    if (!prev) throw new ApiError(404, 'not_found');
    tx.insert(metricEntries)
      .values({
        id: body.id,
        metricId: prev.metricId,
        valueNum: prev.valueNum,
        valueText: prev.valueText,
        note: prev.note,
        loggedAt: body.logged_at,
        tz: ctx.tz,
        valueSource: prev.valueSource,
        version: prev.version + 1,
        supersedesId: prev.id,
        deleted: true,
      })
      .run();
    event(tx, ctx, 'metric.deleted', 'metric_entry', body.id, {
      metric_id: prev.metricId,
      supersedes_id: prev.id,
    });
    return toEntry(findEntry(tx, body.id)!);
  });
}
