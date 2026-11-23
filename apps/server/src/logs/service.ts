import {
  BLOCK_KINDS,
  EXTRA_SESSION_KEY,
  ITEM_KIND_FOR_BLOCK,
  currentLogs,
  daysBetween,
  logPayloadSchema,
  payloadIssues,
  planDates,
  planForDate,
  prefillFor,
  rankAlternatives,
  resolveMerged,
  type BlockDefinition,
  type BlockKind,
  type DayPlan,
  type LogCreateBody,
  type LogDeleteBody,
  type LogType,
  type Prefill,
  type PrefillCandidate,
  type SlotLog,
  type SwapResponse,
  type TodayBlock,
  type TodayItem,
  type TodayResponse,
  logCreateBodySchema,
  logDeleteBodySchema,
  newId,
} from '@replan/shared';
import { and, asc, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { runTransitions, todayFor, type BlockRow } from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import { blockRevisions, blocks, dayPlans, libraryItems, slotLogs } from '../db/schema.js';
import { ApiError } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { getSetting } from '../settings.js';

type LogRow = typeof slotLogs.$inferSelect;
type ItemRow = typeof libraryItems.$inferSelect;
type PlanRow = typeof dayPlans.$inferSelect;

export function toLog(row: LogRow): SlotLog {
  return {
    id: row.id,
    blockId: row.blockId,
    date: row.date,
    sessionKey: row.sessionKey,
    slotKey: row.slotKey,
    extraSessionName: row.extraSessionName,
    plannedItemId: row.plannedItemId,
    actualItemId: row.actualItemId,
    status: row.status,
    detailLevel: row.detailLevel,
    payload: logPayloadSchema.parse(row.payload),
    loggedAt: row.loggedAt,
    tz: row.tz,
    version: row.version,
    supersedesId: row.supersedesId,
    deleted: row.deleted,
  };
}

const blockCovers = (b: BlockRow, date: string) =>
  b.startDate !== null && b.startDate <= date && (b.endDate === null || date <= b.endDate);

// ---------------------------------------------------------------------------
// Day plans (SPEC §5.3)

/** The revision in force on a date: the latest one effective by then, else the first. */
function revisionFor(db: Conn, blockId: string, date: string) {
  return (
    db
      .select()
      .from(blockRevisions)
      .where(and(eq(blockRevisions.blockId, blockId), lte(blockRevisions.effectiveFrom, date)))
      .orderBy(desc(blockRevisions.version))
      .limit(1)
      .get() ??
    db
      .select()
      .from(blockRevisions)
      .where(eq(blockRevisions.blockId, blockId))
      .orderBy(asc(blockRevisions.version))
      .limit(1)
      .get()
  );
}

function currentPlanRow(db: Conn, blockId: string, date: string): PlanRow | undefined {
  return db
    .select()
    .from(dayPlans)
    .where(
      and(eq(dayPlans.blockId, blockId), eq(dayPlans.date, date), isNull(dayPlans.supersededById)),
    )
    .get();
}

function hasLogs(db: Conn, blockId: string, date: string): boolean {
  return !!db
    .select({ id: slotLogs.id })
    .from(slotLogs)
    .where(and(eq(slotLogs.blockId, blockId), eq(slotLogs.date, date)))
    .get();
}

function insertPlan(
  db: Conn,
  block: BlockRow,
  date: string,
  ctx: ActionContext,
  replaces?: PlanRow,
): PlanRow | undefined {
  const rev = revisionFor(db, block.id, date);
  if (!rev) return undefined;
  const row: PlanRow = {
    id: newId(),
    blockId: block.id,
    date,
    revisionId: rev.id,
    plan: planForDate(rev.definition as unknown as BlockDefinition, date) as unknown as Record<
      string,
      unknown
    >,
    source: 'generated',
    replanProposalId: null,
    supersededById: null,
    createdAt: ctx.now.toISOString(),
  };
  db.insert(dayPlans).values(row).run();
  if (replaces) {
    db.update(dayPlans).set({ supersededById: row.id }).where(eq(dayPlans.id, replaces.id)).run();
  }
  return row;
}

/**
 * Keeps day plans from today to today + 14 days (SPEC §5.3). A plan whose
 * revision is no longer the one in force is replaced for future dates, and for
 * today only while nothing is logged on it. Past plans never change.
 */
export function ensurePlans(db: Conn, block: BlockRow, today: string, ctx: ActionContext): void {
  if (block.status !== 'active' || !block.startDate) return;
  for (const date of planDates(block.startDate, block.endDate, today)) {
    const cur = currentPlanRow(db, block.id, date);
    if (!cur) {
      insertPlan(db, block, date, ctx);
      continue;
    }
    if (cur.source !== 'generated') continue;
    const rev = revisionFor(db, block.id, date);
    if (!rev || rev.id === cur.revisionId) continue;
    if (date > today || !hasLogs(db, block.id, date)) insertPlan(db, block, date, ctx, cur);
  }
}

/** The plan for a date in the block's range; generated and kept if it doesn't exist yet. */
function planFor(db: Conn, block: BlockRow, date: string, ctx: ActionContext): DayPlan | null {
  if (!blockCovers(block, date)) return null;
  const row = currentPlanRow(db, block.id, date) ?? insertPlan(db, block, date, ctx);
  return row ? (row.plan as unknown as DayPlan) : null;
}

// ---------------------------------------------------------------------------
// Items and prefill

function itemsById(db: Conn, ids: Iterable<string>): Map<string, ItemRow> {
  const list = [...new Set(ids)];
  if (!list.length) return new Map();
  return new Map(
    db
      .select()
      .from(libraryItems)
      .where(inArray(libraryItems.id, list))
      .all()
      .map((r) => [r.id, r]),
  );
}

function toItem(row: ItemRow): TodayItem {
  const d = row.data as Record<string, unknown>;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    tags: row.tags,
    archived: row.archivedAt !== null,
    logType:
      row.kind === 'exercise' ? ((d.log_type as LogType | undefined) ?? 'weight_reps') : null,
    perSide: d.per_side === true,
    equipment: typeof d.equipment === 'string' ? d.equipment : null,
  };
}

/** Current logs of these items in any block, with the versions that superseded them. */
function itemLogs(db: Conn, itemIds: string[]): LogRow[] {
  if (!itemIds.length) return [];
  const all = new Map<string, LogRow>();
  let frontier = db.select().from(slotLogs).where(inArray(slotLogs.actualItemId, itemIds)).all();
  while (frontier.length) {
    const fresh = frontier.filter((r) => !all.has(r.id));
    fresh.forEach((r) => all.set(r.id, r));
    if (!fresh.length) break;
    frontier = db
      .select()
      .from(slotLogs)
      .where(
        inArray(
          slotLogs.supersedesId,
          fresh.map((r) => r.id),
        ),
      )
      .all();
  }
  return currentLogs([...all.values()]);
}

/**
 * SPEC §5.6 prefill for each item, relative to `blockId`. Logs of this block on
 * `date` are left out, so editing today's log shows the time before.
 */
export function prefillMany(
  db: Conn,
  itemIds: string[],
  blockId: string,
  date: string,
): Record<string, Prefill> {
  const ids = [...new Set(itemIds)];
  const logs = itemLogs(db, ids);
  const blockIds = [...new Set(logs.map((l) => l.blockId))];
  const blockRows = new Map(
    (blockIds.length ? db.select().from(blocks).where(inArray(blocks.id, blockIds)).all() : []).map(
      (b) => [b.id, b],
    ),
  );
  const out: Record<string, Prefill> = {};
  for (const id of ids) {
    const candidates: PrefillCandidate[] = logs
      .filter((l) => l.actualItemId === id && !(l.blockId === blockId && l.date === date))
      .map((l) => ({
        log: toLog(l),
        blockName: blockRows.get(l.blockId)?.name ?? '',
        purposeTag: blockRows.get(l.blockId)?.purposeTag ?? null,
      }));
    out[id] = prefillFor(candidates, blockId);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Today (SPEC §6)

function blockForDate(
  db: Conn,
  kind: BlockKind,
  date: string,
  today: string,
): BlockRow | undefined {
  const rows = db.select().from(blocks).where(eq(blocks.kind, kind)).all();
  if (date === today) {
    const active = rows.find((b) => b.status === 'active');
    if (active) return active;
  }
  return rows
    .filter((b) => b.status !== 'draft' && blockCovers(b, date))
    .sort((a, b) => ((a.startDate ?? '') < (b.startDate ?? '') ? 1 : -1))[0];
}

function blockLogs(db: Conn, blockId: string, date: string): SlotLog[] {
  const rows = db
    .select()
    .from(slotLogs)
    .where(and(eq(slotLogs.blockId, blockId), eq(slotLogs.date, date)))
    .all();
  return currentLogs(rows).map(toLog);
}

export function todayView(db: Conn, date: string | undefined, ctx: ActionContext): TodayResponse {
  runTransitions(db, ctx);
  const today = todayFor(db, ctx);
  const day = date ?? today;
  if (day > today) throw new ApiError(400, 'future_date');
  const reminderDays = getSetting(db, 'block_end_reminder_days');
  const endingSoon: TodayResponse['endingSoon'] = [];

  const kinds: TodayBlock[] = BLOCK_KINDS.map((kind) => {
    const block = blockForDate(db, kind, day, today);
    const empty: TodayBlock = {
      kind,
      block: null,
      plan: null,
      logs: [],
      items: {},
      prefill: {},
      staples: [],
    };
    if (!block) return empty;
    if (block.status === 'active') {
      ensurePlans(db, block, today, ctx);
      if (block.endDate && block.endDate >= today) {
        const daysLeft = daysBetween(today, block.endDate);
        if (daysLeft <= reminderDays) {
          endingSoon.push({
            blockId: block.id,
            name: block.name,
            endDate: block.endDate,
            daysLeft,
          });
        }
      }
    }
    const plan = planFor(db, block, day, ctx);
    const logs = blockLogs(db, block.id, day);
    const planned = (plan?.sessions ?? []).flatMap((s) =>
      s.slots.map((slot) => slot.item_id).filter((x): x is string => !!x),
    );
    const mentioned = [
      ...planned,
      ...logs.flatMap((l) => [l.plannedItemId, l.actualItemId]).filter((x): x is string => !!x),
    ];
    const items = Object.fromEntries(
      [...itemsById(db, mentioned).values()].map((r) => [r.id, toItem(r)]),
    );
    const staples =
      kind === 'diet'
        ? db
            .select({ id: libraryItems.id, name: libraryItems.name })
            .from(libraryItems)
            .where(
              and(
                eq(libraryItems.kind, 'staple'),
                isNull(libraryItems.archivedAt),
                isNull(libraryItems.mergedIntoId),
              ),
            )
            .orderBy(asc(libraryItems.name))
            .limit(50)
            .all()
        : [];
    return {
      kind,
      block: {
        id: block.id,
        name: block.name,
        purposeTag: block.purposeTag,
        status: block.status,
        startDate: block.startDate,
        endDate: block.endDate,
      },
      plan,
      logs,
      items,
      prefill: kind === 'workout' ? prefillMany(db, Object.keys(items), block.id, day) : {},
      staples,
    };
  });
  return { date: day, today, kinds, endingSoon };
}

// ---------------------------------------------------------------------------
// Logging (SPEC §5.4–5.8)

function requireBlock(db: Conn, id: string): BlockRow {
  const row = db.select().from(blocks).where(eq(blocks.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

function findLog(db: Conn, id: string): LogRow | undefined {
  return db.select().from(slotLogs).where(eq(slotLogs.id, id)).get();
}

const bad = (path: string, message: string): never => {
  throw new ApiError(400, 'bad_request', [{ path, message }]);
};

function checkItem(db: Conn, id: string, kind: BlockKind, path: string): ItemRow {
  const lookup = (x: string) => db.select().from(libraryItems).where(eq(libraryItems.id, x)).get();
  const item = resolveMerged(id, lookup);
  if (!item) return bad(path, 'Unknown library item');
  if (item.kind !== ITEM_KIND_FOR_BLOCK[kind])
    bad(path, `"${item.name}" is not a ${ITEM_KIND_FOR_BLOCK[kind]}`);
  return item;
}

/**
 * Saves a log or a new version of one. The client's ULID makes it idempotent:
 * a retried request returns the stored log (SPEC §5.11).
 */
export function createLog(
  db: Conn,
  raw: LogCreateBody,
  ctx: ActionContext,
): { log: SlotLog; created: boolean } {
  const parsed = logCreateBodySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'bad_request',
      parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    );
  }
  const body = parsed.data;
  return db.transaction((tx) => {
    const existing = findLog(tx, body.id);
    if (existing) return { log: toLog(existing), created: false };

    const block = requireBlock(tx, body.block_id);
    if (block.status === 'draft' || !block.startDate) throw new ApiError(409, 'block_not_started');
    const today = todayFor(tx, ctx);
    if (body.date > today) throw new ApiError(400, 'future_date');
    if (!blockCovers(block, body.date)) throw new ApiError(400, 'outside_block');

    let sessionKey: string;
    let slotKey: string | null;
    let extraName: string | null = null;
    let planned: string | null;
    let version = 1;
    const prev = body.supersedes_id ? findLog(tx, body.supersedes_id) : undefined;
    if (body.supersedes_id) {
      if (!prev || prev.blockId !== block.id || prev.date !== body.date) {
        throw new ApiError(404, 'not_found');
      }
      sessionKey = prev.sessionKey;
      slotKey = prev.slotKey;
      extraName = prev.extraSessionName;
      planned = prev.plannedItemId;
      version = prev.version + 1;
    } else {
      // New logs go on the active block; archived blocks take corrections only (SPEC §5.5).
      if (block.status !== 'active') throw new ApiError(409, 'block_archived');
      if (body.slot_key) {
        const plan = planFor(tx, block, body.date, ctx);
        const session = plan?.sessions.find((s) => s.key === body.session_key);
        const slot = session?.slots.find((s) => s.key === body.slot_key);
        if (!session || !slot) throw new ApiError(400, 'unknown_slot');
        sessionKey = session.key;
        slotKey = slot.key;
        planned = slot.item_id;
      } else {
        if (!body.extra_session_name) bad('extra_session_name', 'Name the extra session');
        sessionKey = EXTRA_SESSION_KEY;
        slotKey = null;
        extraName = body.extra_session_name ?? null;
        planned = null;
      }
    }

    let actual: ItemRow | null = null;
    if (body.status === 'skipped_intentional') {
      if (body.actual_item_id) bad('actual_item_id', 'A skipped slot has no item');
    } else if (body.status === 'swapped') {
      if (!body.actual_item_id) bad('actual_item_id', 'Choose the item you used instead');
      actual = checkItem(tx, body.actual_item_id!, block.kind, 'actual_item_id');
      if (actual.id === planned) bad('actual_item_id', 'That is the planned item; log it as done');
    } else {
      const id = body.actual_item_id ?? planned;
      if (id) actual = checkItem(tx, id, block.kind, 'actual_item_id');
      if (actual && planned && actual.id !== planned) {
        bad('status', 'A different item than planned is a swap');
      }
    }
    if (slotKey === null && body.status !== 'done')
      bad('status', 'Extra sessions are logged as done');

    const logType =
      actual?.kind === 'exercise'
        ? (((actual.data as Record<string, unknown>).log_type as LogType | undefined) ??
          'weight_reps')
        : 'weight_reps';
    const issues = payloadIssues(block.kind, body.status, body.detail_level, body.payload, logType);
    if (body.status !== 'skipped_intentional' && block.kind === 'workout' && !actual) {
      issues.push({ path: 'actual_item_id', message: 'A workout log needs an exercise' });
    }
    if (issues.length) throw new ApiError(400, 'bad_request', issues);

    const row: LogRow = {
      id: body.id,
      blockId: block.id,
      date: body.date,
      sessionKey,
      slotKey,
      extraSessionName: extraName,
      plannedItemId: planned,
      actualItemId: actual?.id ?? null,
      status: body.status,
      detailLevel: block.kind === 'workout' ? body.detail_level : 'full',
      payload: body.payload as unknown as Record<string, unknown>,
      valueSource: 'manual',
      aiEstimate: null,
      loggedAt: new Date(body.logged_at).toISOString(),
      tz: ctx.tz,
      version,
      supersedesId: prev?.id ?? null,
      deleted: false,
    };
    tx.insert(slotLogs).values(row).run();
    const ev = (type: string, payload: Record<string, unknown>) =>
      writeEvent(tx, {
        type,
        entityType: 'slot_log',
        entityId: row.id,
        payload,
        tz: ctx.tz,
        at: ctx.now,
      });
    const summary = {
      block_id: block.id,
      date: row.date,
      session_key: sessionKey,
      slot_key: slotKey,
      status: row.status,
      version,
    };
    if (prev) ev('log.edited', { ...summary, supersedes_id: prev.id });
    else ev('log.created', summary);
    if (row.status === 'swapped' && prev?.actualItemId !== row.actualItemId) {
      ev('swap.logged', { ...summary, planned_item_id: planned, actual_item_id: row.actualItemId });
    }
    return { log: toLog(row), created: true };
  });
}

/** Deletes a log by adding a deleted version (SPEC §3). Idempotent by the new ULID. */
export function deleteLog(db: Conn, id: string, raw: LogDeleteBody, ctx: ActionContext): SlotLog {
  const body = logDeleteBodySchema.parse(raw);
  return db.transaction((tx) => {
    const existing = findLog(tx, body.id);
    if (existing) return toLog(existing);
    const prev = findLog(tx, id);
    if (!prev) throw new ApiError(404, 'not_found');
    const row: LogRow = {
      ...prev,
      id: body.id,
      loggedAt: new Date(body.logged_at).toISOString(),
      tz: ctx.tz,
      version: prev.version + 1,
      supersedesId: prev.id,
      deleted: true,
    };
    tx.insert(slotLogs).values(row).run();
    writeEvent(tx, {
      type: 'log.deleted',
      entityType: 'slot_log',
      entityId: row.id,
      payload: {
        block_id: row.blockId,
        date: row.date,
        supersedes_id: prev.id,
        version: row.version,
      },
      tz: ctx.tz,
      at: ctx.now,
    });
    return toLog(row);
  });
}

// ---------------------------------------------------------------------------
// Swaps (SPEC §5.8)

export function swapOptions(
  db: Conn,
  q: { block_id: string; date: string; session_key: string; slot_key: string; show_all: boolean },
  ctx: ActionContext,
): SwapResponse {
  const block = requireBlock(db, q.block_id);
  const plan = planFor(db, block, q.date, ctx);
  const slot = plan?.sessions
    .find((s) => s.key === q.session_key)
    ?.slots.find((s) => s.key === q.slot_key);
  if (!slot) throw new ApiError(400, 'unknown_slot');
  const kind = ITEM_KIND_FOR_BLOCK[block.kind];
  const rows = db
    .select()
    .from(libraryItems)
    .where(and(eq(libraryItems.kind, kind), isNull(libraryItems.mergedIntoId)))
    .all();
  const candidates = rows.map((r) => {
    const d = r.data as Record<string, unknown>;
    return {
      row: r,
      id: r.id,
      name: r.name,
      tags: r.tags,
      archived: r.archivedAt !== null,
      movementPattern: typeof d.movement_pattern === 'string' ? d.movement_pattern : null,
      equipment: typeof d.equipment === 'string' ? d.equipment : null,
    };
  });
  const planned = candidates.find((c) => c.id === slot.item_id) ?? null;
  const used = new Map<string, string>();
  const history = currentLogs(
    db
      .select()
      .from(slotLogs)
      .where(
        and(
          eq(slotLogs.blockId, block.id),
          eq(slotLogs.sessionKey, q.session_key),
          eq(slotLogs.slotKey, q.slot_key),
        ),
      )
      .all(),
  );
  for (const l of history) {
    if (!l.actualItemId) continue;
    const cur = used.get(l.actualItemId);
    if (!cur || l.loggedAt > cur) used.set(l.actualItemId, l.loggedAt);
  }
  const ranked = rankAlternatives(candidates, slot.tags, planned, used, q.show_all).slice(0, 100);
  const options = ranked.map((c) => ({
    id: c.id,
    name: c.name,
    tags: c.tags,
    equipment: c.equipment,
    movementPattern: c.movementPattern,
    lastUsed: used.get(c.id) ?? null,
  }));
  return {
    options,
    equipment: [...new Set(options.map((o) => o.equipment).filter((e): e is string => !!e))].sort(),
    items: Object.fromEntries(ranked.map((c) => [c.id, toItem(c.row)])),
    prefill:
      block.kind === 'workout'
        ? prefillMany(
            db,
            options.map((o) => o.id),
            block.id,
            q.date,
          )
        : {},
  };
}
