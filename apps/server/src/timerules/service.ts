import {
  addDays,
  closedStatus,
  currentLogs,
  datesToClose,
  logPayloadSchema,
  newId,
  pauseAllBodySchema,
  pauseBodySchema,
  pausedDays,
  resumeBodySchema,
  swapPromptCount,
  type BlockDefinition,
  type Pause,
  type PauseBody,
  type SwapPrompt,
} from '@replan/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  blockPauseRows,
  insertRevision,
  latestRevision,
  runTransitions,
  todayFor,
  toPause,
  type BlockRow,
} from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import { blockPauses, blocks, libraryItems, slotLogs, swapPrompts } from '../db/schema.js';
import { ApiError, zodIssues } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { ensurePlans, planFor } from '../logs/plans.js';
import { getState, setState, swapPromptSettings } from '../settings.js';

type LogRow = typeof slotLogs.$inferSelect;
type PromptRow = typeof swapPrompts.$inferSelect;

const CLOSED_KEY = 'state.days_closed_through';

function parse<T>(
  schema: { safeParse: (v: unknown) => { success: boolean; data?: T; error?: unknown } },
  v: unknown,
): T {
  const r = schema.safeParse(v ?? {});
  if (!r.success) throw new ApiError(400, 'bad_request', zodIssues(r.error as never));
  return r.data as T;
}

function requireBlock(db: Conn, id: string): BlockRow {
  const row = db.select().from(blocks).where(eq(blocks.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

// ---------------------------------------------------------------------------
// Closing days (SPEC §5.4)

/**
 * Gives every planned slot of a finished day that has no log a `missed` row, or
 * `paused` inside a pause. Runs on app open and from the nightly job; a day is
 * closed once, so it is idempotent.
 */
export function closeDays(db: Conn, ctx: ActionContext): { missed: number; paused: number } {
  const today = todayFor(db, ctx);
  const closed = getState<Record<string, string>>(db, CLOSED_KEY, {});
  const totals = { missed: 0, paused: 0 };
  const rows = db.select().from(blocks).all();
  db.transaction((tx) => {
    for (const block of rows) {
      if (block.status === 'draft' || !block.startDate) continue;
      const dates = datesToClose(block.startDate, block.endDate, today, closed[block.id] ?? null);
      if (!dates.length) continue;
      const pauses = blockPauseRows(tx, block.id);
      for (const date of dates) {
        const plan = planFor(tx, block, date, ctx);
        const logged = new Set(
          currentLogs(
            tx
              .select()
              .from(slotLogs)
              .where(and(eq(slotLogs.blockId, block.id), eq(slotLogs.date, date)))
              .all(),
          )
            .filter((l) => l.slotKey)
            .map((l) => `${l.sessionKey}|${l.slotKey}`),
        );
        const status = closedStatus(date, pauses);
        let n = 0;
        for (const session of plan?.sessions ?? []) {
          for (const slot of session.slots) {
            if (logged.has(`${session.key}|${slot.key}`)) continue;
            tx.insert(slotLogs)
              .values({
                id: newId(),
                blockId: block.id,
                date,
                sessionKey: session.key,
                slotKey: slot.key,
                extraSessionName: null,
                plannedItemId: slot.item_id,
                actualItemId: null,
                status,
                detailLevel: 'full',
                payload: logPayloadSchema.parse({}) as unknown as Record<string, unknown>,
                valueSource: 'manual',
                aiEstimate: null,
                loggedAt: ctx.now.toISOString(),
                tz: ctx.tz,
                version: 1,
                supersedesId: null,
                deleted: false,
              })
              .run();
            n++;
          }
        }
        if (n) {
          totals[status] += n;
          writeEvent(tx, {
            type: 'day.closed',
            entityType: 'block',
            entityId: block.id,
            payload: { date, status, slots: n },
            tz: ctx.tz,
            at: ctx.now,
          });
        }
      }
      closed[block.id] = dates.at(-1)!;
    }
    setState(tx, CLOSED_KEY, closed);
  });
  return totals;
}

/** The nightly job (SPEC §5.3, §5.4): transitions, closed days and day plans. */
export function runDailyJobs(db: Conn, ctx: ActionContext): void {
  runTransitions(db, ctx);
  closeDays(db, ctx);
  const today = todayFor(db, ctx);
  for (const b of db.select().from(blocks).where(eq(blocks.status, 'active')).all()) {
    ensurePlans(db, b, today, ctx);
  }
}

// ---------------------------------------------------------------------------
// Pauses (SPEC §5.10)

function openPause(db: Conn, blockId: string, today: string) {
  return blockPauseRows(db, blockId).find(
    (p) => p.endDate === null || (p.endDate >= today && p.endDate >= p.startDate),
  );
}

function event(db: Conn, ctx: ActionContext, type: string, blockId: string, payload: object) {
  writeEvent(db, {
    type,
    entityType: 'block',
    entityId: blockId,
    payload: { ...payload },
    tz: ctx.tz,
    at: ctx.now,
  });
}

function extendEnd(db: Conn, block: BlockRow, days: number): string | null {
  if (!block.endDate || days <= 0) return block.endDate;
  const endDate = addDays(block.endDate, days);
  db.update(blocks).set({ endDate }).where(eq(blocks.id, block.id)).run();
  return endDate;
}

function insertPause(
  db: Conn,
  block: BlockRow,
  body: ReturnType<typeof pauseBodySchema.parse>,
  ctx: ActionContext,
): Pause {
  const today = todayFor(db, ctx);
  if (block.status !== 'active') throw new ApiError(409, 'not_active');
  const start = body.start_date ?? today;
  if (start < today) {
    throw new ApiError(400, 'bad_request', [
      { path: 'start_date', message: 'A pause starts today or later' },
    ]);
  }
  const end = body.end_date ?? null;
  if (end !== null && end < start) {
    throw new ApiError(400, 'bad_request', [
      { path: 'end_date', message: 'The end is before the start' },
    ]);
  }
  if (openPause(db, block.id, today)) throw new ApiError(409, 'already_paused');
  const row = {
    id: newId(),
    blockId: block.id,
    startDate: start,
    endDate: end,
    reason: body.reason ?? null,
    extendEnd: end !== null && body.extend_end,
    createdAt: ctx.now.toISOString(),
  };
  db.insert(blockPauses).values(row).run();
  // A pause with a known end extends the block now; an open-ended one on resume.
  const days = row.extendEnd && end ? pausedDays({ startDate: start, endDate: end }) : 0;
  const newEnd = extendEnd(db, block, days);
  event(db, ctx, 'block.paused', block.id, {
    pause_id: row.id,
    start_date: start,
    end_date: end,
    reason: row.reason,
    extend_end: row.extendEnd,
    ...(days ? { new_end_date: newEnd } : {}),
  });
  return toPause(row);
}

export function pauseBlock(db: Conn, blockId: string, raw: PauseBody, ctx: ActionContext): Pause {
  const body = parse<ReturnType<typeof pauseBodySchema.parse>>(pauseBodySchema, raw);
  runTransitions(db, ctx);
  return db.transaction((tx) => insertPause(tx, requireBlock(tx, blockId), body, ctx));
}

/** Pauses every active block (or the given kinds) that isn't paused already. */
export function pauseAll(db: Conn, raw: unknown, ctx: ActionContext): Pause[] {
  const body = parse<ReturnType<typeof pauseAllBodySchema.parse>>(pauseAllBodySchema, raw);
  runTransitions(db, ctx);
  const today = todayFor(db, ctx);
  return db.transaction((tx) =>
    tx
      .select()
      .from(blocks)
      .where(eq(blocks.status, 'active'))
      .all()
      .filter((b) => (!body.kinds || body.kinds.includes(b.kind)) && !openPause(tx, b.id, today))
      .map((b) => insertPause(tx, b, body, ctx)),
  );
}

/**
 * Ends the current pause: the block runs again from today. A pause that hasn't
 * started is cancelled. With `extend_end`, the block's end moves by the paused days.
 */
export function resumeBlock(db: Conn, blockId: string, raw: unknown, ctx: ActionContext): Pause {
  const body = parse<ReturnType<typeof resumeBodySchema.parse>>(resumeBodySchema, raw);
  runTransitions(db, ctx);
  return db.transaction((tx) => {
    const block = requireBlock(tx, blockId);
    const today = todayFor(tx, ctx);
    const pause = openPause(tx, blockId, today);
    if (!pause) throw new ApiError(409, 'not_paused');
    const end = pause.startDate > today ? addDays(pause.startDate, -1) : addDays(today, -1);
    // Days already added at pause time (fixed-end pauses) are taken back first.
    const before =
      pause.extendEnd && pause.endDate
        ? pausedDays({ startDate: pause.startDate, endDate: pause.endDate })
        : 0;
    const days = pausedDays({ startDate: pause.startDate, endDate: end });
    const extend = body.extend_end || pause.extendEnd;
    tx.update(blockPauses)
      .set({ endDate: end, extendEnd: extend })
      .where(eq(blockPauses.id, pause.id))
      .run();
    const delta = (extend ? days : 0) - before;
    const newEnd = block.endDate && delta !== 0 ? addDays(block.endDate, delta) : block.endDate;
    if (newEnd !== block.endDate) {
      tx.update(blocks).set({ endDate: newEnd }).where(eq(blocks.id, block.id)).run();
    }
    event(tx, ctx, 'block.resumed', blockId, {
      pause_id: pause.id,
      paused_days: days,
      extend_end: extend,
      ...(newEnd !== block.endDate ? { new_end_date: newEnd } : {}),
    });
    return toPause({ ...pause, endDate: end, extendEnd: extend });
  });
}

// ---------------------------------------------------------------------------
// Default-change prompt (SPEC §5.9)

function slotPrompts(db: Conn, blockId: string, sessionKey: string, slotKey: string): PromptRow[] {
  return db
    .select()
    .from(swapPrompts)
    .where(
      and(
        eq(swapPrompts.blockId, blockId),
        eq(swapPrompts.sessionKey, sessionKey),
        eq(swapPrompts.slotKey, slotKey),
      ),
    )
    .all();
}

/**
 * After a log is saved: asks whether the swapped-in item should become the slot's
 * default once it reaches the kind's threshold (total or consecutive), counting
 * since the block started or the last answer for that slot.
 */
export function checkSwapPrompt(
  db: Conn,
  block: BlockRow,
  log: LogRow,
  ctx: ActionContext,
): PromptRow | null {
  if (!log.slotKey || !log.actualItemId || log.actualItemId === log.plannedItemId) return null;
  if (block.status !== 'active') return null;
  const prompts = slotPrompts(db, block.id, log.sessionKey, log.slotKey);
  if (prompts.some((p) => p.response === 'never' || p.response === null)) return null;
  const since = prompts.reduce<string>(
    (m, p) => (p.respondedAt && p.respondedAt > m ? p.respondedAt : m),
    '',
  );
  const history = currentLogs(
    db
      .select()
      .from(slotLogs)
      .where(
        and(
          eq(slotLogs.blockId, block.id),
          eq(slotLogs.sessionKey, log.sessionKey),
          eq(slotLogs.slotKey, log.slotKey),
        ),
      )
      .all(),
  ).filter((l) => l.loggedAt > since);
  const { mode, threshold } = swapPromptSettings(db)[block.kind];
  const count = swapPromptCount(history, log.actualItemId, mode);
  if (count < threshold) return null;
  const row: PromptRow = {
    id: newId(),
    blockId: block.id,
    sessionKey: log.sessionKey,
    slotKey: log.slotKey,
    itemId: log.actualItemId,
    trigger: mode,
    count,
    response: null,
    respondedAt: null,
    createdAt: ctx.now.toISOString(),
  };
  db.insert(swapPrompts).values(row).run();
  writeEvent(db, {
    type: 'swap_prompt.shown',
    entityType: 'swap_prompt',
    entityId: row.id,
    payload: {
      block_id: block.id,
      session_key: row.sessionKey,
      slot_key: row.slotKey,
      item_id: row.itemId,
      trigger: mode,
      count,
    },
    tz: ctx.tz,
    at: ctx.now,
  });
  return row;
}

/** Unanswered prompts of active blocks, with names for the card. */
export function pendingPrompts(db: Conn): SwapPrompt[] {
  const rows = db.select().from(swapPrompts).where(isNull(swapPrompts.response)).all();
  if (!rows.length) return [];
  const blockRows = new Map(
    db
      .select()
      .from(blocks)
      .where(inArray(blocks.id, [...new Set(rows.map((r) => r.blockId))]))
      .all()
      .map((b) => [b.id, b]),
  );
  const out: SwapPrompt[] = [];
  for (const p of rows) {
    const block = blockRows.get(p.blockId);
    if (block?.status !== 'active') continue;
    const def = latestRevision(db, block.id).definition as unknown as BlockDefinition;
    const sessions =
      def.schedule.pattern === 'daily'
        ? def.schedule.sessions
        : Object.values(def.schedule.days).flat();
    const slot = sessions
      .find((s) => s.key === p.sessionKey)
      ?.slots.find((s) => s.key === p.slotKey);
    const name = (id: string | undefined) =>
      id
        ? (db
            .select({ n: libraryItems.name })
            .from(libraryItems)
            .where(eq(libraryItems.id, id))
            .get()?.n ?? null)
        : null;
    out.push({
      id: p.id,
      blockId: block.id,
      blockName: block.name,
      sessionKey: p.sessionKey,
      slotKey: p.slotKey,
      slotLabel: slot?.label ?? p.slotKey,
      itemId: p.itemId,
      itemName: name(p.itemId) ?? '',
      plannedName: name(slot?.default),
      trigger: p.trigger,
      count: p.count,
    });
  }
  return out;
}

/**
 * Yes: new revision (reason `default_change`) effective tomorrow with the item as
 * the slot's default wherever that session and slot appear. Not now: the count
 * starts again. Never: no more prompts for this slot in this block.
 */
export function answerPrompt(
  db: Conn,
  id: string,
  response: 'yes' | 'not_now' | 'never',
  ctx: ActionContext,
): { revisedVersion: number | null } {
  return db.transaction((tx) => {
    const p = tx.select().from(swapPrompts).where(eq(swapPrompts.id, id)).get();
    if (!p) throw new ApiError(404, 'not_found');
    if (p.response) return { revisedVersion: null }; // answered already (a retry)
    const block = requireBlock(tx, p.blockId);
    tx.update(swapPrompts)
      .set({ response, respondedAt: ctx.now.toISOString() })
      .where(eq(swapPrompts.id, id))
      .run();
    let revisedVersion: number | null = null;
    if (response === 'yes') {
      if (block.status === 'archived') throw new ApiError(409, 'archived');
      const latest = latestRevision(tx, block.id);
      const def = structuredClone(latest.definition) as unknown as BlockDefinition;
      const sessions =
        def.schedule.pattern === 'daily'
          ? def.schedule.sessions
          : Object.values(def.schedule.days).flat();
      for (const s of sessions) {
        if (s.key !== p.sessionKey) continue;
        for (const slot of s.slots) if (slot.key === p.slotKey) slot.default = p.itemId;
      }
      const effective = addDays(todayFor(tx, ctx), 1);
      insertRevision(tx, block.id, latest.version + 1, def, 'default_change', effective, ctx);
      revisedVersion = latest.version + 1;
      event(tx, ctx, 'block.revised', block.id, {
        version: revisedVersion,
        reason: 'default_change',
        effective_from: effective,
        swap_prompt_id: p.id,
      });
    }
    writeEvent(tx, {
      type: 'swap_prompt.answered',
      entityType: 'swap_prompt',
      entityId: p.id,
      payload: { block_id: p.blockId, response, item_id: p.itemId },
      tz: ctx.tz,
      at: ctx.now,
    });
    return { revisedVersion };
  });
}
