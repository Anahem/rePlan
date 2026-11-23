import {
  BLOCK_KINDS,
  EXTRA_SESSION_KEY,
  ITEM_KIND_FOR_BLOCK,
  currentLogs,
  daysBetween,
  logPayloadSchema,
  payloadIssues,
  prefillFor,
  rankAlternatives,
  resolveMerged,
  isLocked,
  isPaused,
  writeKind,
  type BlockKind,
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
} from '@replan/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { runTransitions, todayFor, type BlockRow } from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import { blocks, libraryItems, slotLogs } from '../db/schema.js';
import { ApiError } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { getSetting } from '../settings.js';
import { checkSwapPrompt, closeDays, pendingPrompts } from '../timerules/service.js';
import { currentPause, blockPauseRows } from '../blocks/service.js';
import { blockCovers, ensurePlans, planFor } from './plans.js';

type LogRow = typeof slotLogs.$inferSelect;
type ItemRow = typeof libraryItems.$inferSelect;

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
    valueSource: row.valueSource,
    aiEstimate: (row.aiEstimate as SlotLog['aiEstimate']) ?? null,
  };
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
  closeDays(db, ctx);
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
      paused: false,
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
        lockThrough: block.lockThrough,
        pause: currentPause(db, block.id, today),
      },
      paused: isPaused(day, blockPauseRows(db, block.id)),
      plan,
      logs,
      items,
      prefill: kind === 'workout' ? prefillMany(db, Object.keys(items), block.id, day) : {},
      staples,
    };
  });
  return { date: day, today, kinds, endingSoon, prompts: pendingPrompts(db) };
}

// ---------------------------------------------------------------------------
// Logging (SPEC §5.4–5.8)

function requireBlock(db: Conn, id: string): BlockRow {
  const row = db.select().from(blocks).where(eq(blocks.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

function currentSlotLog(
  db: Conn,
  blockId: string,
  date: string,
  sessionKey: string,
  slotKey: string,
): LogRow | undefined {
  const rows = db
    .select()
    .from(slotLogs)
    .where(
      and(
        eq(slotLogs.blockId, blockId),
        eq(slotLogs.date, date),
        eq(slotLogs.sessionKey, sessionKey),
        eq(slotLogs.slotKey, slotKey),
      ),
    )
    .all();
  // Including deleted heads: a new log continues the chain.
  const superseded = new Set(rows.map((r) => r.supersedesId));
  return rows
    .filter((r) => !superseded.has(r.id))
    .sort((a, b) => (a.loggedAt < b.loggedAt ? 1 : -1))[0];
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
): { log: SlotLog; created: boolean; promptId?: string | null } {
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
    let prev = body.supersedes_id ? findLog(tx, body.supersedes_id) : undefined;
    if (body.supersedes_id) {
      if (!prev || prev.blockId !== block.id || prev.date !== body.date) {
        throw new ApiError(404, 'not_found');
      }
      sessionKey = prev.sessionKey;
      slotKey = prev.slotKey;
      extraName = prev.extraSessionName;
      planned = prev.plannedItemId;
    } else if (body.slot_key) {
      const plan = planFor(tx, block, body.date, ctx);
      const session = plan?.sessions.find((s) => s.key === body.session_key);
      const slot = session?.slots.find((s) => s.key === body.slot_key);
      if (!session || !slot) throw new ApiError(400, 'unknown_slot');
      sessionKey = session.key;
      slotKey = slot.key;
      planned = slot.item_id;
      // A log for a slot that already has one (e.g. its missed row) becomes its next version.
      prev = currentSlotLog(tx, block.id, body.date, sessionKey, slotKey);
    } else {
      if (!body.extra_session_name) bad('extra_session_name', 'Name the extra session');
      sessionKey = EXTRA_SESSION_KEY;
      slotKey = null;
      extraName = body.extra_session_name ?? null;
      planned = null;
    }
    const version = prev ? prev.version + 1 : 1;

    // SPEC §5.5: late logs need the active block and an unlocked date; corrections don't.
    const write = writeKind(body.date, today, prev && !prev.deleted ? prev.status : null);
    const afterLock = isLocked(body.date, block.lockThrough);
    if (write !== 'correction') {
      if (block.status !== 'active') throw new ApiError(409, 'block_archived');
      if (write === 'late' && afterLock) throw new ApiError(409, 'locked');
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
      status:
        body.status !== 'skipped_intentional' &&
        (write === 'late' || (write === 'correction' && prev?.status === 'late_logged'))
          ? 'late_logged'
          : body.status,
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
    if (write === 'late') ev('log.late', { ...summary, supersedes_id: prev?.id ?? null });
    else if (prev) {
      ev('log.edited', {
        ...summary,
        supersedes_id: prev.id,
        ...(afterLock ? { after_lock: true } : {}),
      });
    } else ev('log.created', summary);
    const isSwap = !!row.actualItemId && !!planned && row.actualItemId !== planned;
    if (isSwap && prev?.actualItemId !== row.actualItemId) {
      ev('swap.logged', { ...summary, planned_item_id: planned, actual_item_id: row.actualItemId });
    }
    const prompt = checkSwapPrompt(tx, block, row, ctx);
    return { log: toLog(row), created: true, promptId: prompt?.id ?? null };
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
    if (prev.status === 'missed' || prev.status === 'paused') throw new ApiError(409, 'not_a_log');
    const block = requireBlock(tx, prev.blockId);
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
        ...(isLocked(row.date, block.lockThrough) ? { after_lock: true } : {}),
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
