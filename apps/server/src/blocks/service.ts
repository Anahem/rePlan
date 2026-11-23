import {
  ITEM_KIND_FOR_BLOCK,
  addDays,
  defaultValues,
  eachSlot,
  endDateFor,
  localDate,
  mapDefaults,
  newId,
  pausedDays,
  resolveMerged,
  validateDefinition,
  type BlockDefinition,
  type BlockDetail,
  type BlockKind,
  type BlockSummary,
  type DefinitionIssue,
  type ResolvedItem,
  type RevisionReason,
  type Pause,
} from '@replan/shared';
import { and, asc, desc, eq, inArray, isNotNull, max } from 'drizzle-orm';
import type { Conn } from '../db/index.js';
import { blockPauses, blockRevisions, blocks, libraryItems } from '../db/schema.js';
import { ApiError } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { getSetting } from '../settings.js';

export type BlockRow = typeof blocks.$inferSelect;
export type RevisionRow = typeof blockRevisions.$inferSelect;
type ItemRow = typeof libraryItems.$inferSelect;

/** How far back an activation's start date may go (DECISIONS.md #38). */
export const MAX_BACKDATE_DAYS = 14;

/** Today's local date for the action (SPEC §5.1). */
export function todayFor(db: Conn, ctx: ActionContext): string {
  return localDate(ctx.now, ctx.tz, getSetting(db, 'day_end_hour'));
}

function event(
  db: Conn,
  ctx: ActionContext,
  type: string,
  blockId: string,
  payload: Record<string, unknown> = {},
) {
  writeEvent(db, {
    type,
    entityType: 'block',
    entityId: blockId,
    payload,
    tz: ctx.tz,
    at: ctx.now,
  });
}

function requireBlock(db: Conn, id: string): BlockRow {
  const row = db.select().from(blocks).where(eq(blocks.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

export function latestRevision(db: Conn, blockId: string): RevisionRow {
  const row = db
    .select()
    .from(blockRevisions)
    .where(eq(blockRevisions.blockId, blockId))
    .orderBy(desc(blockRevisions.version))
    .limit(1)
    .get();
  if (!row) throw new ApiError(500, 'no_revision');
  return row;
}

function revisionAt(db: Conn, blockId: string, version: number): RevisionRow {
  const row = db
    .select()
    .from(blockRevisions)
    .where(and(eq(blockRevisions.blockId, blockId), eq(blockRevisions.version, version)))
    .get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

const itemLookup = (db: Conn, ids: string[]) => {
  const rows = ids.length
    ? db.select().from(libraryItems).where(inArray(libraryItems.id, ids)).all()
    : [];
  const map = new Map(rows.map((r) => [r.id, r]));
  return (id: string): ItemRow | undefined => {
    if (!map.has(id)) {
      const r = db.select().from(libraryItems).where(eq(libraryItems.id, id)).get();
      if (r) map.set(id, r);
    }
    return map.get(id);
  };
};

/**
 * Validates a definition whose slot defaults are library item IDs (builder and
 * edits). Defaults must exist and be of the block's item kind; merged items are
 * replaced by the item they were merged into.
 */
export function validateStoredDefinition(
  db: Conn,
  value: unknown,
): { definition: BlockDefinition } | { issues: DefinitionIssue[] } {
  const parsed = validateDefinition(value);
  if (!parsed.ok) return { issues: parsed.issues };
  const def = parsed.definition;
  const lookup = itemLookup(db, defaultValues(def));
  const wantKind = ITEM_KIND_FOR_BLOCK[def.kind];
  const issues: DefinitionIssue[] = [];
  const resolved = mapDefaults(def, (id, ref) => {
    const item = resolveMerged(id, lookup);
    if (!item) {
      issues.push({ path: `${ref.path}.default`, message: 'Unknown library item' });
      return id;
    }
    if (item.kind !== wantKind) {
      issues.push({ path: `${ref.path}.default`, message: `"${item.name}" is not a ${wantKind}` });
    }
    return item.id;
  });
  return issues.length ? { issues } : { definition: resolved };
}

function invalid(issues: DefinitionIssue[]): never {
  throw new ApiError(400, 'invalid_definition', issues);
}

export function toPause(p: typeof blockPauses.$inferSelect): Pause {
  return {
    id: p.id,
    blockId: p.blockId,
    startDate: p.startDate,
    endDate: p.endDate,
    reason: p.reason,
    extendEnd: p.extendEnd,
  };
}

export function blockPauseRows(db: Conn, blockId: string) {
  return db
    .select()
    .from(blockPauses)
    .where(eq(blockPauses.blockId, blockId))
    .orderBy(asc(blockPauses.startDate))
    .all();
}

/** The pause in force today or the next one planned (SPEC §5.10). */
export function currentPause(db: Conn, blockId: string, today: string): Pause | null {
  const p = blockPauseRows(db, blockId).find(
    (r) =>
      (r.endDate === null || r.endDate >= today) &&
      (r.endDate === null || r.endDate >= r.startDate),
  );
  return p ? toPause(p) : null;
}

/** Days added to the block's end by pauses that chose to extend it. */
export function extensionDays(db: Conn, blockId: string): number {
  return blockPauseRows(db, blockId)
    .filter((p) => p.extendEnd && p.endDate !== null)
    .reduce((sum, p) => sum + pausedDays({ startDate: p.startDate, endDate: p.endDate! }), 0);
}

export function toSummary(db: Conn, row: BlockRow, today?: string): BlockSummary {
  const latest =
    db
      .select({ v: max(blockRevisions.version) })
      .from(blockRevisions)
      .where(eq(blockRevisions.blockId, row.id))
      .get()?.v ?? 1;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    purposeTag: row.purposeTag,
    status: row.status,
    queuedAfterBlockId: row.status === 'draft' ? row.queuedAfterBlockId : null,
    originBlockId: row.originBlockId,
    startDate: row.startDate,
    endDate: row.endDate,
    createdAt: row.createdAt,
    activatedAt: row.activatedAt,
    archivedAt: row.archivedAt,
    latestVersion: latest,
    lockThrough: row.lockThrough,
    pause: today ? currentPause(db, row.id, today) : null,
  };
}

/** Items used as defaults in a definition (IDs), for display. */
export function resolvedItems(db: Conn, def: BlockDefinition): Record<string, ResolvedItem> {
  const lookup = itemLookup(db, defaultValues(def));
  const out: Record<string, ResolvedItem> = {};
  for (const id of defaultValues(def)) {
    const item = resolveMerged(id, lookup);
    if (item) {
      out[id] = {
        id: item.id,
        name: item.name,
        tags: item.tags,
        archived: item.archivedAt !== null,
      };
    }
  }
  return out;
}

// ---- lifecycle -----------------------------------------------------------

/**
 * Archives active blocks whose end date has passed and starts the block queued
 * after each one the day after it ended (SPEC §5.2). Idempotent; run before
 * reading or changing blocks (M5 adds a nightly run).
 */
export function runTransitions(db: Conn, ctx: ActionContext): void {
  const today = todayFor(db, ctx);
  for (let round = 0; round < 20; round++) {
    let changed = false;
    db.transaction((tx) => {
      const ended = tx
        .select()
        .from(blocks)
        .where(and(eq(blocks.status, 'active'), isNotNull(blocks.endDate)))
        .all()
        .filter((b) => b.endDate! < today);
      for (const b of ended) {
        tx.update(blocks)
          .set({ status: 'archived', archivedAt: ctx.now.toISOString() })
          .where(eq(blocks.id, b.id))
          .run();
        event(tx, ctx, 'block.archived', b.id, { auto: true, end_date: b.endDate });
        changed = true;
      }

      const queued = tx
        .select()
        .from(blocks)
        .where(and(eq(blocks.status, 'draft'), isNotNull(blocks.queuedAfterBlockId)))
        .orderBy(asc(blocks.createdAt))
        .all();
      for (const q of queued) {
        const prev = tx.select().from(blocks).where(eq(blocks.id, q.queuedAfterBlockId!)).get();
        if (!prev || prev.status !== 'archived') continue;
        if (activeOf(tx, q.kind)) continue;
        const start = prev.endDate ? addDays(prev.endDate, 1) : addDays(today, 1);
        const def = latestRevision(tx, q.id).definition as BlockDefinition;
        const end = endDateFor(def.duration, start);
        tx.update(blocks)
          .set({
            status: 'active',
            startDate: start,
            endDate: end,
            activatedAt: ctx.now.toISOString(),
          })
          .where(eq(blocks.id, q.id))
          .run();
        event(tx, ctx, 'block.activated', q.id, {
          start_date: start,
          end_date: end,
          queued_after: prev.id,
        });
        changed = true;
      }
    });
    if (!changed) return;
  }
}

function activeOf(db: Conn, kind: BlockKind): BlockRow | undefined {
  return db
    .select()
    .from(blocks)
    .where(and(eq(blocks.kind, kind), eq(blocks.status, 'active')))
    .get();
}

export function insertRevision(
  db: Conn,
  blockId: string,
  version: number,
  def: BlockDefinition,
  reason: RevisionReason,
  effectiveFrom: string,
  ctx: ActionContext,
  replanProposalId: string | null = null,
): RevisionRow {
  const row: RevisionRow = {
    id: newId(),
    blockId,
    version,
    effectiveFrom,
    reason,
    definition: def as unknown as Record<string, unknown>,
    replanProposalId,
    createdAt: ctx.now.toISOString(),
  };
  db.insert(blockRevisions).values(row).run();
  return row;
}

/**
 * Creates a draft with revision 1. `definition` has item IDs as defaults (already
 * validated with `validateStoredDefinition` unless `trusted`).
 */
export function createDraft(
  db: Conn,
  input: {
    id?: string;
    definition: unknown;
    reason: Extract<RevisionReason, 'build' | 'import' | 'rerun'>;
    originBlockId?: string | null;
  },
  ctx: ActionContext,
): BlockRow {
  if (input.id) {
    const existing = db.select().from(blocks).where(eq(blocks.id, input.id)).get();
    if (existing) return existing; // idempotent retry (SPEC §5.11)
  }
  const checked = validateStoredDefinition(db, input.definition);
  if ('issues' in checked) invalid(checked.issues);
  const def = checked.definition;
  const row: BlockRow = {
    id: input.id ?? newId(),
    kind: def.kind,
    name: def.name,
    purposeTag: def.purpose_tag ?? null,
    status: 'draft',
    startDate: null,
    endDate: null,
    queuedAfterBlockId: null,
    originBlockId: input.originBlockId ?? null,
    lockThrough: null,
    createdAt: ctx.now.toISOString(),
    activatedAt: null,
    archivedAt: null,
  };
  db.transaction((tx) => {
    tx.insert(blocks).values(row).run();
    insertRevision(tx, row.id, 1, def, input.reason, todayFor(tx, ctx), ctx);
    if (input.reason === 'rerun') {
      event(tx, ctx, 'block.rerun', row.id, { origin_block_id: input.originBlockId });
    } else {
      event(tx, ctx, 'block.created', row.id, {
        kind: row.kind,
        name: row.name,
        via: input.reason,
      });
    }
  });
  return row;
}

/**
 * Edit: a new revision. For an active block it is effective from today; past
 * days never change (SPEC §5.2). Day plans regenerate in M4.
 */
export function reviseBlock(db: Conn, id: string, value: unknown, ctx: ActionContext): BlockRow {
  runTransitions(db, ctx);
  const block = requireBlock(db, id);
  if (block.status === 'archived') throw new ApiError(409, 'archived');
  const checked = validateStoredDefinition(db, value);
  if ('issues' in checked) invalid(checked.issues);
  const def = checked.definition;
  if (def.kind !== block.kind) {
    invalid([{ path: 'kind', message: `A ${block.kind} block can't become ${def.kind}` }]);
  }
  const latest = latestRevision(db, id);
  if (JSON.stringify(latest.definition) === JSON.stringify(def)) return block;

  const today = todayFor(db, ctx);
  let endDate = block.endDate;
  if (block.status === 'active' && block.startDate) {
    endDate = endDateFor(def.duration, block.startDate);
    if (endDate !== null) endDate = addDays(endDate, extensionDays(db, id));
    if (endDate !== null && endDate < today) {
      invalid([{ path: 'duration', message: `The block would already have ended (${endDate})` }]);
    }
  }
  const updated: BlockRow = {
    ...block,
    name: def.name,
    purposeTag: def.purpose_tag ?? null,
    endDate,
  };
  db.transaction((tx) => {
    insertRevision(tx, id, latest.version + 1, def, 'edit', today, ctx);
    tx.update(blocks)
      .set({ name: updated.name, purposeTag: updated.purposeTag, endDate })
      .where(eq(blocks.id, id))
      .run();
    event(tx, ctx, 'block.revised', id, {
      version: latest.version + 1,
      reason: 'edit',
      effective_from: today,
    });
  });
  return updated;
}

/** SPEC §5.2: at most one active block per kind; acceptance test 3. */
export function activateBlock(
  db: Conn,
  id: string,
  startDate: string | undefined,
  ctx: ActionContext,
): BlockRow {
  runTransitions(db, ctx);
  const block = requireBlock(db, id);
  if (block.status !== 'draft') throw new ApiError(409, 'not_draft');
  const active = activeOf(db, block.kind);
  if (active) {
    throw new ApiError(409, 'active_exists', [
      {
        path: 'kind',
        message: `"${active.name}" is the active ${block.kind} block. Archive it first, or queue this one after it.`,
      },
    ]);
  }
  const today = todayFor(db, ctx);
  const start = startDate ?? today;
  if (start < addDays(today, -MAX_BACKDATE_DAYS)) {
    throw new ApiError(400, 'bad_request', [
      { path: 'start_date', message: `Start no more than ${MAX_BACKDATE_DAYS} days ago` },
    ]);
  }
  const def = latestRevision(db, id).definition as BlockDefinition;
  const end = endDateFor(def.duration, start);
  if (end !== null && end < start) {
    throw new ApiError(400, 'bad_request', [
      { path: 'start_date', message: `The block's end date (${end}) is before this start` },
    ]);
  }
  const updated: BlockRow = {
    ...block,
    status: 'active',
    startDate: start,
    endDate: end,
    queuedAfterBlockId: null,
    activatedAt: ctx.now.toISOString(),
  };
  db.transaction((tx) => {
    tx.update(blocks)
      .set({
        status: 'active',
        startDate: start,
        endDate: end,
        queuedAfterBlockId: null,
        activatedAt: updated.activatedAt,
      })
      .where(eq(blocks.id, id))
      .run();
    event(tx, ctx, 'block.activated', id, { start_date: start, end_date: end });
  });
  return updated;
}

/** Queues a draft to start the day after the active block of its kind ends (SPEC §5.2). */
export function queueBlock(db: Conn, id: string, ctx: ActionContext): BlockRow {
  runTransitions(db, ctx);
  const block = requireBlock(db, id);
  if (block.status !== 'draft') throw new ApiError(409, 'not_draft');
  const active = activeOf(db, block.kind);
  if (!active) throw new ApiError(409, 'no_active_block');
  if (block.queuedAfterBlockId === active.id) return block;
  const taken = db
    .select()
    .from(blocks)
    .where(and(eq(blocks.status, 'draft'), eq(blocks.queuedAfterBlockId, active.id)))
    .get();
  if (taken) {
    throw new ApiError(409, 'queue_taken', [
      { path: 'id', message: `"${taken.name}" is already queued after "${active.name}"` },
    ]);
  }
  db.transaction((tx) => {
    tx.update(blocks).set({ queuedAfterBlockId: active.id }).where(eq(blocks.id, id)).run();
    event(tx, ctx, 'block.queued', id, { after_block_id: active.id });
  });
  return { ...block, queuedAfterBlockId: active.id };
}

export function unqueueBlock(db: Conn, id: string, ctx: ActionContext): BlockRow {
  const block = requireBlock(db, id);
  if (block.status !== 'draft' || block.queuedAfterBlockId === null) return block;
  db.transaction((tx) => {
    tx.update(blocks).set({ queuedAfterBlockId: null }).where(eq(blocks.id, id)).run();
    event(tx, ctx, 'block.unqueued', id, { after_block_id: block.queuedAfterBlockId });
  });
  return { ...block, queuedAfterBlockId: null };
}

/**
 * Archives a draft or an active block. An active block that has started ends
 * today; one that hadn't started keeps no dates. A block queued after it then
 * starts tomorrow.
 */
export function archiveBlock(db: Conn, id: string, ctx: ActionContext): BlockRow {
  runTransitions(db, ctx);
  const block = requireBlock(db, id);
  if (block.status === 'archived') return block;
  const today = todayFor(db, ctx);
  let { startDate, endDate } = block;
  if (block.status === 'active') {
    if (startDate && startDate <= today) {
      endDate = endDate && endDate < today ? endDate : today;
    } else {
      startDate = null;
      endDate = null;
    }
  }
  db.transaction((tx) => {
    tx.update(blocks)
      .set({
        status: 'archived',
        startDate,
        endDate,
        archivedAt: ctx.now.toISOString(),
        queuedAfterBlockId: block.status === 'draft' ? null : block.queuedAfterBlockId,
      })
      .where(eq(blocks.id, id))
      .run();
    event(tx, ctx, 'block.archived', id, { from: block.status, end_date: endDate });
  });
  runTransitions(db, ctx);
  return requireBlock(db, id);
}

/** Re-run: copy an archived or active block into a new draft (SPEC §5.2). */
export function rerunBlock(
  db: Conn,
  id: string,
  from: 'original' | 'latest',
  ctx: ActionContext,
): BlockRow {
  const block = requireBlock(db, id);
  if (block.status === 'draft') throw new ApiError(409, 'not_started');
  const rev = from === 'original' ? revisionAt(db, id, 1) : latestRevision(db, id);
  return createDraft(
    db,
    { definition: rev.definition, reason: 'rerun', originBlockId: block.id },
    ctx,
  );
}

// ---- reads ---------------------------------------------------------------

export function listBlocks(db: Conn, ctx: ActionContext): BlockSummary[] {
  runTransitions(db, ctx);
  return db
    .select()
    .from(blocks)
    .orderBy(desc(blocks.createdAt))
    .all()
    .map((b) => toSummary(db, b, todayFor(db, ctx)));
}

export function blockDetail(
  db: Conn,
  id: string,
  version: number | undefined,
  ctx: ActionContext,
): BlockDetail {
  runTransitions(db, ctx);
  const block = requireBlock(db, id);
  const revisions = db
    .select()
    .from(blockRevisions)
    .where(eq(blockRevisions.blockId, id))
    .orderBy(desc(blockRevisions.version))
    .all();
  const rev = version === undefined ? revisions[0]! : revisionAt(db, id, version);
  const definition = rev.definition as unknown as BlockDefinition;
  return {
    ...toSummary(db, block, todayFor(db, ctx)),
    pauses: blockPauseRows(db, id).map(toPause),
    revisions: revisions.map((r) => ({
      id: r.id,
      version: r.version,
      effectiveFrom: r.effectiveFrom,
      reason: r.reason,
      createdAt: r.createdAt,
    })),
    version: rev.version,
    definition,
    items: resolvedItems(db, definition),
  };
}

/**
 * Export (SPEC §4): any revision in the import format, with item names. Merged
 * items export under the surviving item's name, so the file re-imports cleanly.
 */
export function exportBlock(
  db: Conn,
  id: string,
  version: number | undefined,
): { definition: BlockDefinition; filename: string } {
  const block = requireBlock(db, id);
  const rev = version === undefined ? latestRevision(db, id) : revisionAt(db, id, version);
  const def = rev.definition as unknown as BlockDefinition;
  const lookup = itemLookup(db, defaultValues(def));
  const named = mapDefaults(def, (itemId) => resolveMerged(itemId, lookup)?.name ?? itemId);
  const slug =
    block.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'block';
  return { definition: named, filename: `${slug}-v${rev.version}.json` };
}

/** Used by tests and the import preview. */
export function slotCount(def: BlockDefinition): number {
  return eachSlot(def).length;
}
