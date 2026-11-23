import {
  applyChanges,
  checkMoveTarget,
  costGbp,
  currentLogs,
  decisionBodySchema,
  monthOf,
  newId,
  nextLock,
  parseAiReply,
  proposalChangeSchema,
  validateChanges,
  validateEstimates,
  type BlockContext,
  type DayPlan,
  type EstimateTarget,
  type PendingItem,
  type PendingResponse,
  type PendingType,
  type Proposal,
  type ProposalChange,
  type ReplanRequest,
  type ValidationError,
} from '@replan/shared';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { aiPrice, type Config } from '../config.js';
import {
  blockPauseRows,
  insertRevision,
  latestRevision,
  runTransitions,
  todayFor,
  type BlockRow,
} from '../blocks/service.js';
import type { Conn, Db } from '../db/index.js';
import {
  blockRevisions,
  blocks,
  events,
  replanProposals,
  replanRequests,
  slotLogs,
} from '../db/schema.js';
import { ApiError, parseBody } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { currentPlanRow, planFor, writeReplanPlan } from '../logs/plans.js';
import { closeDays } from '../timerules/service.js';
import { AiReplyError, type ReplanAi } from './ai.js';
import { ItemIndex, blockLogsBetween, blockPayload, loadPhotos, payloadHeader } from './payload.js';
import { REPLAN_SYSTEM_PROMPT } from './prompt.js';

type RequestRow = typeof replanRequests.$inferSelect;
type ProposalRow = typeof replanProposals.$inferSelect;
type LogRow = typeof slotLogs.$inferSelect;

export interface ReplanDeps {
  config: Config;
  /** Null when no API key is configured: Replan is unavailable. */
  ai: ReplanAi | null;
  photoDir: string;
  now: () => Date;
}

const LOGGED = (l: LogRow) => l.status !== 'missed' && l.status !== 'paused' && !l.deleted;

function event(
  db: Conn,
  ctx: ActionContext,
  type: string,
  entityType: string,
  entityId: string,
  payload: Record<string, unknown>,
) {
  writeEvent(db, { type, entityType, entityId, payload, tz: ctx.tz, at: ctx.now });
}

// ---------------------------------------------------------------------------
// Pending changes (SPEC §7)

/** When the block's last completed Replan was sent, or null. */
function lastCompletedAt(db: Conn, blockId: string): string | null {
  const rows = db
    .select({ sentAt: replanRequests.sentAt, lockThrough: replanRequests.lockThrough })
    .from(replanRequests)
    .where(eq(replanRequests.status, 'completed'))
    .orderBy(desc(replanRequests.sentAt))
    .all();
  return rows.find((r) => blockId in r.lockThrough)?.sentAt ?? null;
}

function labels(db: Conn, block: BlockRow, ctx: ActionContext) {
  const cache = new Map<string, DayPlan | null>();
  const planOn = (date: string) => {
    if (!cache.has(date)) {
      const row = currentPlanRow(db, block.id, date);
      cache.set(date, row ? (row.plan as unknown as DayPlan) : planFor(db, block, date, ctx));
    }
    return cache.get(date)!;
  };
  return (l: Pick<LogRow, 'date' | 'sessionKey' | 'slotKey' | 'extraSessionName'>) => {
    if (!l.slotKey) return { session: l.extraSessionName ?? 'Extra session', slot: null };
    const s = planOn(l.date)?.sessions.find((x) => x.key === l.sessionKey);
    return {
      session: s?.name ?? l.sessionKey,
      slot: s?.slots.find((x) => x.key === l.slotKey)?.label ?? l.slotKey,
    };
  };
}

const PENDING_LABEL: Record<PendingType, string> = {
  swapped: 'Swapped',
  missed: 'Missed',
  skipped: 'Skipped',
  late: 'Logged late',
  extra: 'Extra',
  meal_estimate: 'Meal to estimate',
  paused: 'Paused',
  resumed: 'Resumed',
  revised: 'Edited',
};

interface BlockPending {
  block: BlockRow;
  since: string | null;
  items: PendingItem[];
  estimates: EstimateTarget[];
}

function blockPending(db: Conn, block: BlockRow, ctx: ActionContext): BlockPending {
  const since = lastCompletedAt(db, block.id);
  const after = (at: string) => since === null || at > since;
  const label = labels(db, block, ctx);
  const items: PendingItem[] = [];
  const estimates: EstimateTarget[] = [];
  const logs = currentLogs(db.select().from(slotLogs).where(eq(slotLogs.blockId, block.id)).all());
  for (const l of logs.filter((x) => after(x.loggedAt))) {
    const type: PendingType | null =
      l.slotKey === null
        ? 'extra'
        : l.status === 'swapped'
          ? 'swapped'
          : l.status === 'missed'
            ? 'missed'
            : l.status === 'skipped_intentional'
              ? 'skipped'
              : l.status === 'late_logged'
                ? 'late'
                : null;
    const n = label(l);
    const where = n.slot ? `${n.session} · ${n.slot}` : n.session;
    const text =
      typeof (l.payload as { text?: unknown }).text === 'string'
        ? (l.payload as { text: string }).text.trim()
        : '';
    const meal =
      block.kind === 'diet' &&
      LOGGED(l) &&
      l.status !== 'skipped_intentional' &&
      !l.aiEstimate &&
      !!text;
    if (meal) {
      estimates.push({
        logId: l.id,
        blockId: block.id,
        date: l.date,
        sessionKey: l.sessionKey,
        slotKey: l.slotKey,
        sessionName: n.session,
        slotLabel: n.slot,
        text,
      });
    }
    const t = type ?? (meal ? 'meal_estimate' : null);
    if (t)
      items.push({
        type: t,
        blockId: block.id,
        date: l.date,
        text: `${PENDING_LABEL[t]}: ${where}`,
      });
  }
  const evRows = db
    .select()
    .from(events)
    .where(
      and(
        eq(events.entityId, block.id),
        inArray(events.type, ['block.paused', 'block.resumed']),
        ...(since ? [gt(events.at, since)] : []),
      ),
    )
    .all();
  for (const e of evRows) {
    const t = e.type === 'block.paused' ? 'paused' : 'resumed';
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const date = typeof p.start_date === 'string' ? p.start_date : e.at.slice(0, 10);
    items.push({ type: t, blockId: block.id, date, text: `${PENDING_LABEL[t]}: ${block.name}` });
  }
  const revs = db
    .select()
    .from(blockRevisions)
    .where(
      and(
        eq(blockRevisions.blockId, block.id),
        inArray(blockRevisions.reason, ['edit', 'default_change']),
        ...(since ? [gt(blockRevisions.createdAt, since)] : []),
      ),
    )
    .all();
  for (const r of revs) {
    items.push({
      type: 'revised',
      blockId: block.id,
      date: r.effectiveFrom,
      text: `${PENDING_LABEL.revised}: ${block.name} (v${r.version})`,
    });
  }
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { block, since, items, estimates };
}

function activeBlocks(db: Conn): BlockRow[] {
  return db.select().from(blocks).where(eq(blocks.status, 'active')).all();
}

/** GBP spent on Replan this calendar month (in the request's time zone). */
export function spentThisMonth(db: Conn, ctx: ActionContext): number {
  const month = monthOf(ctx.now, ctx.tz);
  return db
    .select({ sentAt: replanRequests.sentAt, cost: replanRequests.costGbp })
    .from(replanRequests)
    .all()
    .filter((r) => monthOf(new Date(r.sentAt), ctx.tz) === month)
    .reduce((sum, r) => sum + (r.cost ?? 0), 0);
}

function capState(db: Conn, deps: ReplanDeps, ctx: ActionContext) {
  const spentGbp = Math.round(spentThisMonth(db, ctx) * 10_000) / 10_000;
  const capGbp = deps.config.AI_MONTHLY_CAP_GBP;
  return { spentGbp, capGbp, reached: spentGbp >= capGbp };
}

function undecidedCount(db: Conn, requestId: string): number {
  return db
    .select({ id: replanProposals.id })
    .from(replanProposals)
    .where(and(eq(replanProposals.requestId, requestId), eq(replanProposals.status, 'pending')))
    .all().length;
}

/** `GET /api/replan/pending`: the count for the button and the list behind it. */
export function pendingView(db: Db, deps: ReplanDeps, ctx: ActionContext): PendingResponse {
  runTransitions(db, ctx);
  closeDays(db, ctx);
  const per = activeBlocks(db).map((b) => blockPending(db, b, ctx));
  const latest = db
    .select()
    .from(replanRequests)
    .orderBy(desc(replanRequests.sentAt))
    .limit(1)
    .get();
  return {
    count: per.reduce((n, p) => n + p.items.length, 0),
    items: per.flatMap((p) => p.items),
    blocks: per.map((p) => ({
      id: p.block.id,
      name: p.block.name,
      kind: p.block.kind,
      count: p.items.length,
    })),
    latest: latest
      ? {
          id: latest.id,
          status: latest.status,
          sentAt: latest.sentAt,
          undecided: undecidedCount(db, latest.id),
        }
      : null,
    cap: capState(db, deps, ctx),
    available: deps.ai !== null,
  };
}

// ---------------------------------------------------------------------------
// Sending (SPEC §7 steps 1–3)

function checkCanSend(db: Conn, deps: ReplanDeps, ctx: ActionContext) {
  // The cap comes first: over it, nothing is locked (SPEC §7 step 2).
  const cap = capState(db, deps, ctx);
  if (cap.reached) {
    throw new ApiError(409, 'cost_cap', [
      {
        path: 'cap',
        message: `This month's AI budget (£${cap.capGbp.toFixed(2)}) is used up. Replan works again next month, or raise AI_MONTHLY_CAP_GBP.`,
      },
    ]);
  }
  if (!deps.ai) throw new ApiError(503, 'ai_unavailable');
  const running = db
    .select({ id: replanRequests.id })
    .from(replanRequests)
    .where(eq(replanRequests.status, 'received'))
    .get();
  if (running) throw new ApiError(409, 'replan_running');
}

/**
 * `POST /api/replan`: checks the cap, records the request, locks each included
 * block through yesterday and returns its ID. The caller then runs it. The 202
 * is the confirmation of receipt: before it, nothing is locked.
 */
export function startReplan(db: Db, deps: ReplanDeps, ctx: ActionContext): { id: string } {
  runTransitions(db, ctx);
  closeDays(db, ctx);
  return db.transaction((tx) => {
    checkCanSend(tx, deps, ctx);
    const today = todayFor(tx, ctx);
    const included = activeBlocks(tx).filter((b) => blockPending(tx, b, ctx).items.length > 0);
    if (!included.length) throw new ApiError(409, 'nothing_pending');
    const lockThrough: Record<string, string> = {};
    for (const b of included) {
      lockThrough[b.id] = nextLock(today, b.lockThrough);
      tx.update(blocks).set({ lockThrough: lockThrough[b.id] }).where(eq(blocks.id, b.id)).run();
    }
    const id = newId();
    tx.insert(replanRequests)
      .values({
        id,
        sentAt: ctx.now.toISOString(),
        status: 'received',
        lockThrough,
        requestPayload: { tz: ctx.tz },
        model: deps.ai!.model,
        inputTokens: null,
        outputTokens: null,
        costGbp: null,
        error: null,
      })
      .run();
    // Older undecided proposals no longer match the plans: close them (DECISIONS.md #76).
    const stale = tx
      .select()
      .from(replanProposals)
      .where(eq(replanProposals.status, 'pending'))
      .all();
    for (const p of stale) {
      const decision = { action: 'superseded', by_request_id: id };
      tx.update(replanProposals)
        .set({ status: 'rejected', decision, decidedAt: ctx.now.toISOString() })
        .where(eq(replanProposals.id, p.id))
        .run();
      event(tx, ctx, 'proposal.decided', 'replan_proposal', p.id, {
        request_id: p.requestId,
        block_id: p.blockId,
        ...decision,
      });
    }
    event(tx, ctx, 'replan.sent', 'replan_request', id, { lock_through: lockThrough });
    return { id };
  });
}

/** `POST /api/replan/:id/retry`: runs a failed request again; its lock stays. */
export function retryReplan(
  db: Db,
  deps: ReplanDeps,
  id: string,
  ctx: ActionContext,
): { id: string } {
  return db.transaction((tx) => {
    const req = requireRequest(tx, id);
    if (req.status !== 'failed') throw new ApiError(409, 'not_failed');
    checkCanSend(tx, deps, ctx);
    tx.update(replanRequests)
      .set({ status: 'received', error: null, model: deps.ai!.model })
      .where(eq(replanRequests.id, id))
      .run();
    event(tx, ctx, 'replan.sent', 'replan_request', id, {
      retry: true,
      lock_through: req.lockThrough,
    });
    return { id };
  });
}

function requireRequest(db: Conn, id: string): RequestRow {
  const row = db.select().from(replanRequests).where(eq(replanRequests.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

// ---------------------------------------------------------------------------
// Running (SPEC §7 step 4)

function blockContext(db: Conn, b: BlockRow): BlockContext {
  return {
    id: b.id,
    kind: b.kind,
    status: b.status,
    startDate: b.startDate,
    endDate: b.endDate,
    pauses: blockPauseRows(db, b.id),
  };
}

/** Today's slots logged before `sentAt` (SPEC §7: the AI knew of them). */
function loggedBefore(db: Conn, blockId: string, today: string, sentAt: string): Set<string> {
  return new Set(
    blockLogsBetween(db, blockId, today, today)
      .filter((l) => l.slotKey && LOGGED(l) && l.loggedAt <= sentAt)
      .map((l) => `${l.sessionKey}|${l.slotKey}`),
  );
}

/**
 * Builds the payload, calls the AI (retrying once on an unusable reply),
 * validates the changes and stores one proposal per block. Never throws.
 */
export async function runReplan(db: Db, deps: ReplanDeps, id: string, tz: string): Promise<void> {
  const tokens = { input: 0, output: 0 };
  const ctx = (): ActionContext => ({ tz, now: deps.now() });
  const fail = (message: string) => {
    const c = ctx();
    db.transaction((tx) => {
      const price = aiPrice(deps.config, deps.ai?.model ?? '');
      tx.update(replanRequests)
        .set({
          status: 'failed',
          error: message,
          inputTokens: tokens.input,
          outputTokens: tokens.output,
          costGbp: costGbp(price, tokens.input, tokens.output),
        })
        .where(eq(replanRequests.id, id))
        .run();
      event(tx, c, 'replan.failed', 'replan_request', id, { error: message });
    });
  };
  try {
    const ai = deps.ai;
    if (!ai) return fail('No AI configured');
    const req = requireRequest(db, id);
    const c = ctx();
    const today = todayFor(db, c);
    const included = Object.keys(req.lockThrough)
      .map((bid) => db.select().from(blocks).where(eq(blocks.id, bid)).get())
      .filter((b): b is BlockRow => !!b);
    const pend = included.map((b) => blockPending(db, b, c));
    const parts = pend.map((p) =>
      blockPayload(
        db,
        {
          block: p.block,
          pending: p.items,
          estimates: p.estimates,
          sinceDate: p.since ? p.since.slice(0, 10) : null,
        },
        today,
        c,
      ),
    );
    const payload = { ...payloadHeader(db, today, tz), blocks: parts.map((p) => p.payload) };
    db.update(replanRequests)
      .set({ requestPayload: payload })
      .where(eq(replanRequests.id, id))
      .run();
    const images = await loadPhotos(
      db,
      deps.photoDir,
      parts.flatMap((p) => p.photoIds),
    );

    let reply: ReturnType<typeof parseAiReply> = null;
    let raw = '';
    let model = ai.model;
    let lastError = 'The AI reply could not be read';
    for (let attempt = 0; attempt < 2 && !reply; attempt++) {
      try {
        const r = await ai.propose({ system: REPLAN_SYSTEM_PROMPT, payload, images });
        tokens.input += r.inputTokens;
        tokens.output += r.outputTokens;
        raw = r.text;
        model = r.model;
        reply = parseAiReply(r.text);
      } catch (err) {
        if (!(err instanceof AiReplyError)) throw err;
        tokens.input += err.usage.inputTokens;
        tokens.output += err.usage.outputTokens;
        lastError = err.message;
      }
    }
    if (!reply) return fail(lastError);

    const done = ctx();
    const doneToday = todayFor(db, done);
    db.transaction((tx) => {
      const targets = new Map(pend.flatMap((p) => p.estimates.map((e) => [e.logId, e] as const)));
      const est = validateEstimates(reply.diet_estimates ?? [], targets);
      const orphanErrors: ValidationError[] = [];
      for (const rb of reply.blocks) {
        if (!(rb.block_id in req.lockThrough)) {
          orphanErrors.push({
            change_id: null,
            message: `Block ${rb.block_id} was not in the request`,
            change: rb,
          });
        }
      }
      const proposalIds: string[] = [];
      for (const block of included) {
        const fresh = tx.select().from(blocks).where(eq(blocks.id, block.id)).get()!;
        const items = new ItemIndex(tx, fresh.kind);
        const rb = reply.blocks.find((x) => x.block_id === block.id);
        const v = validateChanges(rb?.changes ?? [], {
          today: doneToday,
          block: blockContext(tx, fresh),
          planOn: (d) => planFor(tx, fresh, d, done),
          loggedToday: loggedBefore(tx, block.id, doneToday, req.sentAt),
          findItem: items.find,
          itemName: items.name,
        });
        const changes: ProposalChange[] = [...v.changes, ...(est.byBlock.get(block.id) ?? [])];
        const errors = [
          ...v.errors,
          ...(est.errors.get(block.id) ?? []),
          ...(block.kind === 'diet' ? (est.errors.get('') ?? []) : []),
          ...(proposalIds.length === 0 ? orphanErrors : []),
        ];
        const pid = newId();
        tx.insert(replanProposals)
          .values({
            id: pid,
            requestId: id,
            blockId: block.id,
            summary: rb?.summary?.trim() || (changes.length ? null : 'No changes proposed.'),
            changes,
            aiRaw: raw,
            validationErrors: errors,
            status: 'pending',
            decision: null,
            decidedAt: null,
          })
          .run();
        proposalIds.push(pid);
      }
      const price = aiPrice(deps.config, model);
      tx.update(replanRequests)
        .set({
          status: 'completed',
          model,
          inputTokens: tokens.input,
          outputTokens: tokens.output,
          costGbp: costGbp(price, tokens.input, tokens.output),
          error: null,
        })
        .where(eq(replanRequests.id, id))
        .run();
      event(tx, done, 'replan.received', 'replan_request', id, {
        proposals: proposalIds,
        input_tokens: tokens.input,
        output_tokens: tokens.output,
      });
    });
  } catch (err) {
    try {
      fail(err instanceof Error ? err.message.slice(0, 300) : 'Replan failed');
    } catch {
      // The database is gone (e.g. shutting down); nothing more to record.
    }
  }
}

// ---------------------------------------------------------------------------
// Reading (SPEC §7 step 4, review screen)

function storedChanges(p: ProposalRow): ProposalChange[] {
  return (p.changes as unknown[]).map((c) => proposalChangeSchema.parse(c));
}

function toProposal(db: Conn, p: ProposalRow, req: RequestRow): Proposal {
  const block = db.select().from(blocks).where(eq(blocks.id, p.blockId)).get()!;
  const items = new ItemIndex(db, block.kind);
  const changes = storedChanges(p);
  const dates = [...new Set(changes.map((c) => c.date))];
  const logs = dates.length
    ? currentLogs(
        db
          .select()
          .from(slotLogs)
          .where(and(eq(slotLogs.blockId, block.id), inArray(slotLogs.date, dates)))
          .all(),
      )
    : [];
  const estimateLogIds = changes.filter((c) => c.log_id).map((c) => c.log_id!);
  const superseded = new Set(
    estimateLogIds.length
      ? db
          .select({ s: slotLogs.supersedesId })
          .from(slotLogs)
          .where(inArray(slotLogs.supersedesId, estimateLogIds))
          .all()
          .map((r) => r.s)
      : [],
  );
  return {
    id: p.id,
    requestId: p.requestId,
    blockId: block.id,
    blockName: block.name,
    kind: block.kind,
    blockEndDate: block.endDate,
    summary: p.summary,
    status: p.status,
    changes: changes.map((c) => {
      const flagged =
        c.type === 'estimate'
          ? superseded.has(c.log_id!)
          : logs.some(
              (l) =>
                LOGGED(l) &&
                l.loggedAt > req.sentAt &&
                l.date === c.date &&
                l.sessionKey === c.session_key &&
                (c.slot_key === null || l.slotKey === c.slot_key),
            );
      let alternatives: { id: string; name: string }[] = [];
      if (c.type === 'swap' && p.status === 'pending') {
        const row = currentPlanRow(db, block.id, c.date);
        const slot = (row?.plan as unknown as DayPlan | undefined)?.sessions
          .find((s) => s.key === c.session_key)
          ?.slots.find((s) => s.key === c.slot_key);
        alternatives = items
          .allowed(slot?.tags ?? [])
          .filter((r) => r.id !== slot?.item_id)
          .map((r) => ({ id: r.id, name: r.name }));
      }
      return { ...c, flagged, alternatives };
    }),
    validationErrors: p.validationErrors as Proposal['validationErrors'],
    decision: p.decision,
    decidedAt: p.decidedAt,
  };
}

/** `GET /api/replan/:id`, polled by the client. */
export function getReplan(db: Conn, id: string): ReplanRequest {
  const req = requireRequest(db, id);
  const props = db.select().from(replanProposals).where(eq(replanProposals.requestId, id)).all();
  return {
    id: req.id,
    status: req.status,
    sentAt: req.sentAt,
    lockThrough: req.lockThrough,
    error: req.error,
    model: req.model,
    costGbp: req.costGbp,
    proposals: props.map((p) => toProposal(db, p, req)),
  };
}

// ---------------------------------------------------------------------------
// Decisions (SPEC §7 step 5, "Applying decisions")

export function decideProposal(
  db: Db,
  proposalId: string,
  raw: unknown,
  ctx: ActionContext,
): Proposal {
  const body = parseBody(decisionBodySchema, raw);
  return db.transaction((tx) => {
    const p = tx.select().from(replanProposals).where(eq(replanProposals.id, proposalId)).get();
    if (!p) throw new ApiError(404, 'not_found');
    if (p.status !== 'pending') throw new ApiError(409, 'already_decided');
    const req = requireRequest(tx, p.requestId);
    const decidedAt = ctx.now.toISOString();

    if (body.action === 'reject') {
      const decision = { action: 'reject' };
      tx.update(replanProposals)
        .set({ status: 'rejected', decision, decidedAt })
        .where(eq(replanProposals.id, p.id))
        .run();
      event(tx, ctx, 'proposal.decided', 'replan_proposal', p.id, {
        request_id: p.requestId,
        block_id: p.blockId,
        ...decision,
      });
      return toProposal(tx, { ...p, status: 'rejected', decision, decidedAt }, req);
    }

    const view = toProposal(tx, p, req);
    const all = storedChanges(p);
    let selectedIds: string[];
    if (body.action === 'accept') {
      // Flagged changes need an explicit tick (SPEC §7).
      selectedIds = view.changes.filter((c) => !c.flagged).map((c) => c.change_id);
    } else {
      const known = new Set(all.map((c) => c.change_id));
      const unknown = body.change_ids.find((cid) => !known.has(cid));
      if (unknown) {
        throw new ApiError(400, 'bad_request', [
          { path: 'change_ids', message: `Unknown change ${unknown}` },
        ]);
      }
      selectedIds = [...new Set(body.change_ids)];
    }
    const block = tx.select().from(blocks).where(eq(blocks.id, p.blockId)).get()!;
    const today = todayFor(tx, ctx);
    const bctx = blockContext(tx, block);
    const planOn = (d: string) =>
      d >= today && block.status === 'active' ? planFor(tx, block, d, ctx) : null;

    // Edits: a different allowed item for a swap, or a different date for a move.
    const edits = body.action === 'accept_selected' ? body.edits : [];
    const editIssues: { path: string; message: string }[] = [];
    const selected = all
      .filter((c) => selectedIds.includes(c.change_id))
      .map((c) => {
        const e = edits.find((x) => x.change_id === c.change_id);
        if (!e) return c;
        if (e.to_item_id) {
          if (c.type !== 'swap')
            editIssues.push({ path: c.change_id, message: 'Only swaps take an item' });
          const alt = view.changes.find((x) => x.change_id === c.change_id)?.alternatives ?? [];
          const item = alt.find((a) => a.id === e.to_item_id);
          if (!item)
            editIssues.push({
              path: c.change_id,
              message: 'That item is not allowed in this slot',
            });
          else c = { ...c, to_item_id: item.id, to_item: item.name, after: item.name };
        }
        if (e.to_date) {
          if (c.type !== 'move')
            editIssues.push({ path: c.change_id, message: 'Only moves take a date' });
          const issue = checkMoveTarget(e.to_date, c.date, c.session_key, c.slot_key, {
            today,
            block: bctx,
            planOn,
          });
          if (issue) editIssues.push({ path: c.change_id, message: issue });
          else c = { ...c, to_date: e.to_date, after: `Moved to ${e.to_date}` };
        }
        return c;
      });
    for (const e of edits) {
      if (!selectedIds.includes(e.change_id)) {
        editIssues.push({ path: e.change_id, message: 'Edited changes must be ticked' });
      }
    }
    if (editIssues.length) throw new ApiError(400, 'bad_request', editIssues);

    // Time has passed since validation: re-check dates and today's logged slots.
    const skipped: { change_id: string; reason: string }[] = [];
    const logged = loggedBefore(tx, block.id, today, req.sentAt);
    const planChanges = selected.filter((c) => {
      if (c.type === 'estimate') return false;
      if (block.status !== 'active') {
        skipped.push({ change_id: c.change_id, reason: 'The block is no longer active' });
        return false;
      }
      if (c.date < today || (c.to_date !== null && c.to_date < today)) {
        skipped.push({ change_id: c.change_id, reason: 'The date has passed' });
        return false;
      }
      if (c.date === today) {
        const plan = planOn(today);
        const s = plan?.sessions.find((x) => x.key === c.session_key);
        const slots = s
          ? c.slot_key === null
            ? s.slots
            : s.slots.filter((x) => x.key === c.slot_key)
          : [];
        if (slots.some((x) => logged.has(`${c.session_key}|${x.key}`))) {
          skipped.push({ change_id: c.change_id, reason: 'Already logged today' });
          return false;
        }
      }
      return true;
    });
    const applied = applyChanges(planOn, planChanges);
    for (const cid of applied.skipped)
      skipped.push({ change_id: cid, reason: 'No longer fits the plan' });

    let revisionId: string | null = null;
    if (applied.plans.size) {
      const latest = latestRevision(tx, block.id);
      const rev = insertRevision(
        tx,
        block.id,
        latest.version + 1,
        latest.definition as never,
        'replan',
        today,
        ctx,
        p.id,
      );
      revisionId = rev.id;
      for (const [date, plan] of applied.plans) {
        writeReplanPlan(tx, block.id, date, plan, rev.id, p.id, ctx);
      }
    }

    // Diet estimates: a new version of each meal log (SPEC §7).
    for (const c of selected.filter((x) => x.type === 'estimate')) {
      const prev = tx.select().from(slotLogs).where(eq(slotLogs.id, c.log_id!)).get();
      const newer = tx
        .select({ id: slotLogs.id })
        .from(slotLogs)
        .where(eq(slotLogs.supersedesId, c.log_id!))
        .get();
      if (!prev || newer || prev.deleted || !c.estimate) {
        skipped.push({ change_id: c.change_id, reason: 'The meal was changed since' });
        continue;
      }
      const row: LogRow = {
        ...prev,
        id: newId(),
        valueSource: 'ai_estimate',
        aiEstimate: c.estimate,
        version: prev.version + 1,
        supersedesId: prev.id,
        tz: ctx.tz,
      };
      tx.insert(slotLogs).values(row).run();
      event(tx, ctx, 'log.edited', 'slot_log', row.id, {
        block_id: row.blockId,
        date: row.date,
        session_key: row.sessionKey,
        slot_key: row.slotKey,
        status: row.status,
        version: row.version,
        supersedes_id: prev.id,
        source: 'ai_estimate',
        proposal_id: p.id,
      });
    }

    const skippedIds = new Set(skipped.map((s) => s.change_id));
    const accepted = selected.map((c) => c.change_id).filter((cid) => !skippedIds.has(cid));
    const status =
      body.action === 'accept' || (edits.length === 0 && selectedIds.length === all.length)
        ? 'accepted'
        : 'edited';
    const decision = {
      action: body.action,
      accepted,
      edited: edits,
      skipped,
      not_selected: all.map((c) => c.change_id).filter((cid) => !selectedIds.includes(cid)),
      revision_id: revisionId,
      changes: selected,
    };
    tx.update(replanProposals)
      .set({ status, decision, decidedAt })
      .where(eq(replanProposals.id, p.id))
      .run();
    event(tx, ctx, 'proposal.decided', 'replan_proposal', p.id, {
      request_id: p.requestId,
      block_id: p.blockId,
      action: body.action,
      status,
      accepted,
      edited: edits,
      skipped,
      revision_id: revisionId,
    });
    return toProposal(tx, { ...p, status, decision, decidedAt }, req);
  });
}
