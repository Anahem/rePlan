import { planDates, planForDate, newId, type BlockDefinition, type DayPlan } from '@replan/shared';
import { and, asc, desc, eq, isNull, lte } from 'drizzle-orm';
import type { BlockRow } from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import { blockRevisions, dayPlans, slotLogs } from '../db/schema.js';
import type { ActionContext } from '../library/service.js';

type PlanRow = typeof dayPlans.$inferSelect;

export const blockCovers = (b: BlockRow, date: string) =>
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
export function planFor(
  db: Conn,
  block: BlockRow,
  date: string,
  ctx: ActionContext,
): DayPlan | null {
  if (!blockCovers(block, date)) return null;
  const row = currentPlanRow(db, block.id, date) ?? insertPlan(db, block, date, ctx);
  return row ? (row.plan as unknown as DayPlan) : null;
}
