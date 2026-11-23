import {
  addDays,
  adherence,
  analysisQuerySchema,
  currentEntries,
  currentLogs,
  dietStats,
  eachSlot,
  exerciseHistory,
  localDate,
  logPayloadSchema,
  movingAverage,
  productUsage,
  prs,
  replanStats,
  streaks,
  swapStats,
  volume,
  weeklySets,
  weeksBetween,
  type AItem,
  type ALog,
  type AnalysisResponse,
  type BlockDefinition,
  type ComparisonResponse,
  type ExerciseHistoryResponse,
  type PauseRange,
} from '@replan/shared';
import { and, eq, gte, inArray, isNull, lt, lte } from 'drizzle-orm';
import { z } from 'zod';
import { todayFor } from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import {
  blockPauses,
  blockRevisions,
  blocks,
  libraryItems,
  metricDefinitions,
  metricEntries,
  replanProposals,
  replanRequests,
  slotLogs,
  swapPrompts,
} from '../db/schema.js';
import { ApiError, parseBody } from '../errors.js';
import type { ActionContext } from '../library/service.js';
import { getSetting } from '../settings.js';

type BlockRow = typeof blocks.$inferSelect;
type LogRow = typeof slotLogs.$inferSelect;

/** Default range: the last 12 weeks (DECISIONS.md #79). */
export const DEFAULT_RANGE_DAYS = 84;

function toALog(r: LogRow): ALog {
  return {
    id: r.id,
    blockId: r.blockId,
    date: r.date,
    sessionKey: r.sessionKey,
    slotKey: r.slotKey,
    plannedItemId: r.plannedItemId,
    actualItemId: r.actualItemId,
    status: r.status,
    detailLevel: r.detailLevel,
    payload: logPayloadSchema.parse(r.payload),
    aiEstimate: (r.aiEstimate as ALog['aiEstimate']) ?? null,
  };
}

/** Current log versions of these blocks, optionally between two dates. */
function logsOf(db: Conn, blockIds: string[], from?: string, to?: string): ALog[] {
  if (!blockIds.length) return [];
  const rows = db
    .select()
    .from(slotLogs)
    .where(
      and(
        inArray(slotLogs.blockId, blockIds),
        ...(from ? [gte(slotLogs.date, from)] : []),
        ...(to ? [lte(slotLogs.date, to)] : []),
      ),
    )
    .all();
  return currentLogs(rows).map(toALog);
}

function itemMap(db: Conn): Map<string, AItem & { kind: string }> {
  return new Map(
    db
      .select()
      .from(libraryItems)
      .all()
      .map((r) => {
        const d = r.data as { primary_muscles?: string[]; per_side?: boolean };
        return [
          r.id,
          {
            id: r.id,
            name: r.name,
            kind: r.kind,
            primaryMuscles: d.primary_muscles ?? [],
            perSide: d.per_side === true,
          },
        ];
      }),
  );
}

const blockView = (b: BlockRow) => ({
  id: b.id,
  name: b.name,
  kind: b.kind,
  purposeTag: b.purposeTag,
  status: b.status,
  startDate: b.startDate,
  endDate: b.endDate,
});

/** Session names and slot labels from every revision of the blocks. */
function labels(db: Conn, blockIds: string[]) {
  const sessions = new Map<string, string>();
  const slots = new Map<string, string>();
  if (!blockIds.length) return { sessions, slots };
  for (const r of db
    .select()
    .from(blockRevisions)
    .where(inArray(blockRevisions.blockId, blockIds))
    .orderBy(blockRevisions.version)
    .all()) {
    for (const ref of eachSlot(r.definition as unknown as BlockDefinition)) {
      sessions.set(`${r.blockId}|${ref.session.key}`, ref.session.name);
      slots.set(`${r.blockId}|${ref.session.key}|${ref.slot.key}`, ref.slot.label);
    }
  }
  return { sessions, slots };
}

function pausesOf(db: Conn, blockIds: string[]) {
  const m = new Map<string, PauseRange[]>();
  if (!blockIds.length) return m;
  for (const p of db
    .select()
    .from(blockPauses)
    .where(inArray(blockPauses.blockId, blockIds))
    .all()) {
    m.set(p.blockId, [...(m.get(p.blockId) ?? []), { startDate: p.startDate, endDate: p.endDate }]);
  }
  return m;
}

/** `GET /api/analysis` (SPEC §9): every view for a date range, block and purpose tag. */
export function analysis(db: Conn, rawQuery: unknown, ctx: ActionContext): AnalysisResponse {
  const q = parseBody(analysisQuerySchema, rawQuery);
  const today = todayFor(db, ctx);
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  if (from > to)
    throw new ApiError(400, 'bad_request', [{ path: 'from', message: 'From is after to' }]);

  const all = db
    .select()
    .from(blocks)
    .all()
    .filter((b) => b.status !== 'draft' && b.startDate);
  const chosen = all.filter(
    (b) =>
      (!q.block_id || b.id === q.block_id) &&
      (!q.purpose_tag || b.purposeTag === q.purpose_tag) &&
      b.startDate! <= to &&
      (b.endDate === null || b.endDate >= from),
  );
  const ids = chosen.map((b) => b.id);
  const kindOf = new Map(chosen.map((b) => [b.id, b.kind]));
  const logs = logsOf(db, ids, from, to);
  const ofKind = (k: string) => logs.filter((l) => kindOf.get(l.blockId) === k);
  const items = itemMap(db);
  const lab = labels(db, ids);
  const pauseMap = pausesOf(db, ids);

  const pauses = [...pauseMap].flatMap(([blockId, list]) =>
    list
      .map((p) => ({
        blockId,
        start: p.startDate < from ? from : p.startDate,
        end: p.endDate === null || p.endDate > to ? to : p.endDate,
      }))
      .filter((p) => p.start <= p.end),
  );

  // Workout
  const workout = ofKind('workout');
  const sessionsPerItem = new Map<string, number>();
  for (const l of workout) {
    if (l.actualItemId && ['done', 'swapped', 'late_logged'].includes(l.status)) {
      sessionsPerItem.set(l.actualItemId, (sessionsPerItem.get(l.actualItemId) ?? 0) + 1);
    }
  }

  // Swaps and prompts
  const sw = swapStats(logs);
  const promptRows = ids.length
    ? db.select().from(swapPrompts).where(inArray(swapPrompts.blockId, ids)).all()
    : [];
  const inRange = (iso: string) => {
    const d = iso.slice(0, 10);
    return d >= from && d <= to;
  };
  const prompts = { yes: 0, not_now: 0, never: 0, open: 0 };
  for (const p of promptRows) {
    if (!p.response) prompts.open++;
    else if (p.respondedAt && inRange(p.respondedAt)) prompts[p.response]++;
  }

  // Skincare
  const skin = ofKind('skincare');
  const skinIds = all.filter((b) => b.kind === 'skincare').map((b) => b.id);
  const usedBefore = new Set(
    skinIds.length
      ? db
          .select({ id: slotLogs.actualItemId })
          .from(slotLogs)
          .where(and(inArray(slotLogs.blockId, skinIds), lt(slotLogs.date, from)))
          .all()
          .map((r) => r.id)
          .filter((x): x is string => !!x)
      : [],
  );
  const usage = productUsage(skin, usedBefore);

  // Diet
  const staples = db
    .select({ id: libraryItems.id, name: libraryItems.name })
    .from(libraryItems)
    .where(and(eq(libraryItems.kind, 'staple'), isNull(libraryItems.mergedIntoId)))
    .all();

  // Metrics: outside blocks, so only the range applies.
  const dayEnd = getSetting(db, 'day_end_hour');
  const entries = currentEntries(db.select().from(metricEntries).all());
  const metrics = db
    .select()
    .from(metricDefinitions)
    .all()
    .filter((m) => m.valueKind !== 'text')
    .map((m) => {
      const points = entries
        .filter((e) => e.metricId === m.id && e.valueNum !== null)
        .map((e) => ({ date: localDate(new Date(e.loggedAt), e.tz, dayEnd), value: e.valueNum! }))
        .filter((p) => p.date >= from && p.date <= to)
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      return {
        id: m.id,
        name: m.name,
        unit: m.unit,
        valueKind: m.valueKind,
        scaleMin: m.scaleMin,
        scaleMax: m.scaleMax,
        points,
        average: m.valueKind === 'number' ? movingAverage(points) : [],
      };
    })
    .filter((m) => m.points.length > 0);

  // Replan
  const reqs = db
    .select()
    .from(replanRequests)
    .all()
    .filter((r) => inRange(r.sentAt));
  const reqIds = new Set(reqs.map((r) => r.id));
  const props = db
    .select()
    .from(replanProposals)
    .all()
    .filter((p) => reqIds.has(p.requestId) && kindOf.has(p.blockId));

  const usedItems = new Set<string>();
  for (const l of logs) {
    if (l.actualItemId) usedItems.add(l.actualItemId);
    if (l.plannedItemId) usedItems.add(l.plannedItemId);
  }
  for (const s of staples) usedItems.add(s.id);

  return {
    from,
    to,
    weeks: weeksBetween(from, to),
    blocks: chosen.map(blockView),
    allBlocks: all.map(blockView),
    purposeTags: [...new Set(all.map((b) => b.purposeTag).filter((t): t is string => !!t))].sort(),
    items: Object.fromEntries(
      [...usedItems]
        .map((id) => items.get(id))
        .filter((x): x is NonNullable<typeof x> => !!x)
        .map((i) => [i.id, { name: i.name, kind: i.kind }]),
    ),
    pauses,
    adherence: adherence(logs),
    weeklySets: weeklySets(workout, items),
    volume: volume(workout, items),
    prs: prs(workout),
    exercises: [...sessionsPerItem]
      .map(([id, sessions]) => ({ id, name: items.get(id)?.name ?? id, sessions }))
      .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name)),
    swaps: {
      pairs: sw.pairs.slice(0, 50).map((p) => ({
        ...p,
        slotLabel: lab.slots.get(`${p.blockId}|${p.sessionKey}|${p.slotKey}`) ?? p.slotKey,
      })),
      rates: sw.rates,
      prompts,
    },
    skincare: {
      streaks: streaks(skin, pauseMap).map((s) => ({
        ...s,
        sessionName: lab.sessions.get(`${s.blockId}|${s.sessionKey}`) ?? s.sessionKey,
      })),
      usage: usage.usage,
      newProducts: usage.newProducts,
    },
    diet: dietStats(ofKind('diet'), staples),
    metrics,
    replan: replanStats({
      requests: reqs,
      proposals: props.map((p) => ({
        kind: kindOf.get(p.blockId)!,
        status: p.status,
        changeIds: (p.changes as { change_id: string }[]).map((c) => c.change_id),
        decision: p.decision as never,
      })),
    }),
  };
}

/** `GET /api/analysis/exercises/:id`: top set per session across all blocks (SPEC §9). */
export function exerciseHistoryView(db: Conn, itemId: string): ExerciseHistoryResponse {
  const item = db.select().from(libraryItems).where(eq(libraryItems.id, itemId)).get();
  if (!item) throw new ApiError(404, 'not_found');
  const blockRows = db.select().from(blocks).all();
  const names = new Map(blockRows.map((b) => [b.id, b.name]));
  const rows = db.select().from(slotLogs).where(eq(slotLogs.actualItemId, itemId)).all();
  // Versions superseding these rows may have changed the item, so read the whole chain.
  const all = logsOf(
    db,
    [...new Set(rows.map((r) => r.blockId))],
    rows.length ? rows.map((r) => r.date).sort()[0] : undefined,
  );
  return {
    item: { id: item.id, name: item.name },
    points: exerciseHistory(all, itemId).map((p) => ({
      ...p,
      blockName: names.get(p.blockId) ?? '',
    })),
  };
}

export const compareQuerySchema = z.object({
  block_ids: z
    .string()
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(z.string()).min(1).max(6)),
});

/** `GET /api/analysis/compare?block_ids=a,b`: blocks side by side over their own dates. */
export function compareBlocks(db: Conn, rawQuery: unknown, ctx: ActionContext): ComparisonResponse {
  const { block_ids } = parseBody(compareQuerySchema, rawQuery);
  const today = todayFor(db, ctx);
  const items = itemMap(db);
  const dayEnd = getSetting(db, 'day_end_hour');
  const entries = currentEntries(db.select().from(metricEntries).all());
  const defs = db
    .select()
    .from(metricDefinitions)
    .all()
    .filter((m) => m.valueKind !== 'text');
  const rows = db.select().from(blocks).where(inArray(blocks.id, block_ids)).all();
  return {
    blocks: block_ids
      .map((id) => rows.find((b) => b.id === id))
      .filter((b): b is BlockRow => !!b && !!b.startDate)
      .map((b) => {
        const end = b.endDate && b.endDate < today ? b.endDate : today;
        const logs = logsOf(db, [b.id], b.startDate!, end);
        const adh = adherence(logs);
        const planned = adh.reduce((s, r) => s + r.planned, 0);
        const done = adh.reduce((s, r) => s + r.done, 0);
        const weeks = Math.max(1, weeksBetween(b.startDate!, end).length);
        const sets = weeklySets(logs, items).reduce((s, r) => s + r.value, 0);
        const vol = volume(logs, items).byExercise.reduce((s, r) => s + r.value, 0);
        const sw = swapStats(logs).rates[0];
        return {
          ...blockView(b),
          days: Math.max(
            0,
            Math.round((Date.parse(end) - Date.parse(b.startDate!)) / 86_400_000) + 1,
          ),
          adherence: planned ? done / planned : null,
          planned,
          skipped: adh.reduce((s, r) => s + r.skipped, 0),
          missed: adh.reduce((s, r) => s + r.missed, 0),
          weeklySets: b.kind === 'workout' ? Math.round((sets / weeks) * 10) / 10 : 0,
          volumeKg: Math.round(vol),
          swaps: sw?.swapped ?? 0,
          swapRate: sw?.rate ?? null,
          metrics: defs
            .map((m) => {
              const pts = entries
                .filter((e) => e.metricId === m.id && e.valueNum !== null)
                .map((e) => ({
                  date: localDate(new Date(e.loggedAt), e.tz, dayEnd),
                  v: e.valueNum!,
                }))
                .filter((p) => p.date >= b.startDate! && p.date <= end)
                .sort((x, y) => (x.date < y.date ? -1 : 1));
              const first = pts[0]?.v ?? null;
              const last = pts.at(-1)?.v ?? null;
              return {
                id: m.id,
                name: m.name,
                unit: m.unit,
                first,
                last,
                change:
                  first !== null && last !== null ? Math.round((last - first) * 100) / 100 : null,
              };
            })
            .filter((m) => m.first !== null),
        };
      }),
  };
}
