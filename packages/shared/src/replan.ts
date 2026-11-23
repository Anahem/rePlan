import { z } from 'zod';
import { BLOCK_KINDS, addDays, findDosageFields, type BlockKind } from './block.js';
import type { DayPlan, PlanSession, PlanSlot } from './logging.js';
import { isPaused, type PauseRange } from './timerules.js';

// Replan (SPEC §7): the AI's response, validation of its changes, and applying them.

export const CHANGE_TYPES = ['move', 'swap', 'drop', 'guidance'] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export const DIET_RATINGS = ['on_plan', 'partly', 'off'] as const;
export type DietRating = (typeof DIET_RATINGS)[number];

export const REPLAN_STATUSES = ['sending', 'received', 'failed', 'completed'] as const;
export type ReplanStatus = (typeof REPLAN_STATUSES)[number];

export const PROPOSAL_STATUSES = ['pending', 'accepted', 'edited', 'rejected'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** Allowed alternatives sent per slot (SPEC §7). */
export const MAX_ALTERNATIVES = 30;
/** Meal photos sent per diet block, and their long edge in px (SPEC §7). */
export const MAX_REPLAN_PHOTOS = 6;
export const REPLAN_PHOTO_EDGE = 1024;
/** Days of actuals sent, and days of plans ahead (SPEC §7). */
export const REPLAN_LOOKBACK_DAYS = 14;
export const REPLAN_LOOKAHEAD_DAYS = 14;

// ---------------------------------------------------------------------------
// AI response (SPEC §7 "AI response schema")

/**
 * The shape the AI must reply in, given to the API as a structured output. Every
 * field is required (nullable where it doesn't apply) so the JSON schema stays
 * simple; the per-change checks below do the real validation.
 */
export const aiChangeSchema = z.object({
  change_id: z.string(),
  type: z.enum(CHANGE_TYPES),
  date: z.string(),
  session_key: z.string(),
  slot_key: z.string().nullable(),
  to_date: z.string().nullable(),
  to_item: z.string().nullable(),
  to_guidance: z.string().nullable(),
  reason: z.string(),
});
export const aiEstimateSchema = z.object({
  log_id: z.string(),
  rating: z.enum(DIET_RATINGS),
  kcal_low: z.number(),
  kcal_high: z.number(),
  note: z.string(),
});
export const aiResponseSchema = z.object({
  blocks: z.array(
    z.object({ block_id: z.string(), summary: z.string(), changes: z.array(aiChangeSchema) }),
  ),
  diet_estimates: z.array(aiEstimateSchema),
});
export type AiResponse = z.infer<typeof aiResponseSchema>;

/**
 * The outer shape, loosely: a malformed change is dropped on its own rather than
 * failing the whole reply. Fails (so the request retries) only when the reply
 * isn't this shape at all.
 */
const looseResponseSchema = z.object({
  blocks: z.array(
    z.object({
      block_id: z.string(),
      summary: z.string().nullish(),
      changes: z.array(z.unknown()).default([]),
    }),
  ),
  diet_estimates: z.array(z.unknown()).nullish(),
});
export type LooseAiResponse = z.infer<typeof looseResponseSchema>;

/** Parses the AI's reply text. Null when it isn't JSON in the expected outer shape. */
export function parseAiReply(text: string): LooseAiResponse | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const r = looseResponseSchema.safeParse(json);
  return r.success ? r.data : null;
}

// ---------------------------------------------------------------------------
// Stored proposal changes

export const aiEstimateValueSchema = z.object({
  rating: z.enum(DIET_RATINGS),
  kcal_low: z.number().int(),
  kcal_high: z.number().int(),
  note: z.string(),
});
export type AiEstimateValue = z.infer<typeof aiEstimateValueSchema>;

/**
 * A validated change as stored in `replan_proposals.changes`. Diet estimates are
 * stored as changes of type `estimate` so they can be ticked like the rest.
 */
export const proposalChangeSchema = z.object({
  change_id: z.string(),
  type: z.enum([...CHANGE_TYPES, 'estimate']),
  date: z.string(),
  session_key: z.string(),
  slot_key: z.string().nullable(),
  to_date: z.string().nullable(),
  /** The item name as the AI wrote it, and the library item it resolved to. */
  to_item: z.string().nullable(),
  to_item_id: z.string().nullable(),
  to_guidance: z.string().nullable(),
  reason: z.string(),
  /** Human text for the review screen. */
  session_name: z.string(),
  slot_label: z.string().nullable(),
  before: z.string(),
  after: z.string(),
  /** Estimates only. */
  log_id: z.string().nullable().default(null),
  estimate: aiEstimateValueSchema.nullable().default(null),
});
export type ProposalChange = z.infer<typeof proposalChangeSchema>;

export interface ValidationError {
  change_id: string | null;
  message: string;
  change: unknown;
}

/** An item the validator can resolve a swap to. */
export interface CandidateItem {
  id: string;
  name: string;
  tags: readonly string[];
  archived: boolean;
}

export interface BlockContext {
  id: string;
  kind: BlockKind;
  status: 'draft' | 'active' | 'archived';
  startDate: string | null;
  endDate: string | null;
  pauses: readonly PauseRange[];
}

export interface ValidateContext {
  today: string;
  block: BlockContext;
  /** The current plan of a date inside the block, or null. */
  planOn: (date: string) => DayPlan | null;
  /** Today's slots with a log made before the request was sent: `session|slot`. */
  loggedToday: ReadonlySet<string>;
  /** Resolves an item name (or alias) of the block's kind. */
  findItem: (name: string) => CandidateItem | null;
  itemName: (id: string) => string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (d: unknown): d is string =>
  typeof d === 'string' && ISO_DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

/**
 * Amounts in guidance text ("200 g rice", "3x10"). Blocks hold the activity,
 * never dosage (SPEC §1), so AI guidance may not add any (DECISIONS.md #73).
 */
const AMOUNT_RE =
  /\d+(?:[.,]\d+)?\s*(?:g|gr|grams?|kg|mg|ml|l|litres?|liters?|oz|lbs?|kcal|cals?|calories|reps?|sets?)\b|\d+\s*[x×]\s*\d+/i;

export function hasAmounts(text: string): boolean {
  return AMOUNT_RE.test(text);
}

/** `session|slot`, or `session|*` for a whole session. */
export const targetKey = (date: string, session: string, slot: string | null) =>
  `${date}|${session}|${slot ?? '*'}`;

function slotsOf(session: PlanSession, slotKey: string | null): PlanSlot[] {
  return slotKey === null ? session.slots : session.slots.filter((s) => s.key === slotKey);
}

function describeSlot(slot: PlanSlot, itemName: (id: string) => string): string {
  if (slot.item_id) return itemName(slot.item_id);
  return slot.guidance ?? slot.label;
}

/** Checks one raw change from the AI. Returns the stored change or an error message. */
export function validateChange(
  raw: unknown,
  ctx: ValidateContext,
): { ok: true; change: ProposalChange } | { ok: false; message: string } {
  const dosage = findDosageFields(raw);
  if (dosage.length) return { ok: false, message: `Dosage field "${dosage[0]!.path}"` };
  const parsed = aiChangeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: 'Malformed change' };
  const c = parsed.data;
  const { block, today } = ctx;
  const fail = (message: string) => ({ ok: false as const, message });

  if (block.status !== 'active' || !block.startDate) return fail('The block is not active');
  const inBlock = (d: string) =>
    d >= block.startDate! && (block.endDate === null || d <= block.endDate);
  if (!isDate(c.date)) return fail('Bad date');
  if (c.date < today) return fail(`${c.date} is in the past`);
  if (!inBlock(c.date)) return fail(`${c.date} is outside the block`);

  const plan = ctx.planOn(c.date);
  const session = plan?.sessions.find((s) => s.key === c.session_key);
  if (!session) return fail(`No session "${c.session_key}" on ${c.date}`);
  const slot = c.slot_key === null ? null : session.slots.find((s) => s.key === c.slot_key);
  if (c.slot_key !== null && !slot) return fail(`No slot "${c.slot_key}" in ${session.name}`);
  if (c.date === today) {
    const touched = slotsOf(session, c.slot_key);
    if (touched.some((s) => ctx.loggedToday.has(`${session.key}|${s.key}`))) {
      return fail('Touches a slot already logged today');
    }
  }

  const base = {
    change_id: c.change_id,
    type: c.type,
    date: c.date,
    session_key: c.session_key,
    slot_key: c.slot_key,
    to_date: null as string | null,
    to_item: null as string | null,
    to_item_id: null as string | null,
    to_guidance: null as string | null,
    reason: c.reason.trim().slice(0, 200),
    session_name: session.name,
    slot_label: slot?.label ?? null,
    before: slot ? describeSlot(slot, ctx.itemName) : session.name,
    after: '',
    log_id: null,
    estimate: null,
  };

  switch (c.type) {
    case 'swap': {
      if (!slot) return fail('A swap needs a slot');
      if (!c.to_item?.trim()) return fail('A swap needs an item');
      const item = ctx.findItem(c.to_item);
      if (!item) return fail(`Unknown item "${c.to_item}"`);
      if (item.archived) return fail(`"${item.name}" is archived`);
      const missing = slot.tags.filter((t) => !item.tags.includes(t));
      if (missing.length)
        return fail(`"${item.name}" lacks the slot's tags: ${missing.join(', ')}`);
      if (item.id === slot.item_id) return fail(`"${item.name}" is already planned`);
      return {
        ok: true,
        change: { ...base, to_item: c.to_item, to_item_id: item.id, after: item.name },
      };
    }
    case 'move': {
      const to = c.to_date;
      if (!isDate(to)) return fail('A move needs a date');
      const moveIssue = checkMoveTarget(to, c.date, session.key, c.slot_key, ctx);
      if (moveIssue) return fail(moveIssue);
      return { ok: true, change: { ...base, to_date: to, after: `Moved to ${to}` } };
    }
    case 'drop':
      return { ok: true, change: { ...base, after: 'Dropped' } };
    case 'guidance': {
      if (block.kind !== 'diet') return fail('Guidance changes are for diet blocks only');
      if (!slot) return fail('A guidance change needs a slot');
      const text = c.to_guidance?.trim();
      if (!text) return fail('A guidance change needs text');
      if (text.length > 500) return fail('Guidance is too long');
      if (hasAmounts(text)) return fail('Guidance may not contain amounts');
      return { ok: true, change: { ...base, to_guidance: text, after: text } };
    }
  }
}

/** Why a move to `to` can't happen, or null. Shared by validation and edits. */
export function checkMoveTarget(
  to: string,
  from: string,
  sessionKey: string,
  slotKey: string | null,
  ctx: Pick<ValidateContext, 'today' | 'block' | 'planOn'>,
): string | null {
  const { block, today } = ctx;
  if (!isDate(to)) return 'Bad date';
  if (to === from) return 'Moves to the same date';
  if (to < today) return `${to} is in the past`;
  if (!block.startDate || to < block.startDate || (block.endDate !== null && to > block.endDate)) {
    return `${to} is outside the block`;
  }
  if (isPaused(to, block.pauses)) return `${to} is inside a pause`;
  const target = ctx.planOn(to);
  if (!target) return `No plan on ${to}`;
  const there = target.sessions.find((s) => s.key === sessionKey);
  if (there && (slotKey === null || there.slots.some((s) => s.key === slotKey))) {
    return `${to} already has that ${slotKey === null ? 'session' : 'slot'}`;
  }
  return null;
}

/**
 * Validates one block's changes (SPEC §7 "Validation"). Invalid changes are
 * dropped and returned as errors. Two changes on the same target: the later one
 * is dropped, so any subset can be applied on its own.
 */
export function validateChanges(
  raws: readonly unknown[],
  ctx: ValidateContext,
): { changes: ProposalChange[]; errors: ValidationError[] } {
  const changes: ProposalChange[] = [];
  const errors: ValidationError[] = [];
  const ids = new Set<string>();
  const targets = new Set<string>();
  for (const raw of raws) {
    const id =
      raw &&
      typeof raw === 'object' &&
      typeof (raw as { change_id?: unknown }).change_id === 'string'
        ? (raw as { change_id: string }).change_id
        : null;
    const r = validateChange(raw, ctx);
    if (!r.ok) {
      errors.push({ change_id: id, message: r.message, change: raw });
      continue;
    }
    const c = r.change;
    if (ids.has(c.change_id)) {
      errors.push({ change_id: id, message: 'Duplicate change ID', change: raw });
      continue;
    }
    // A session change and a slot change in it overlap too.
    const keys =
      c.slot_key === null
        ? [targetKey(c.date, c.session_key, null)]
        : [targetKey(c.date, c.session_key, c.slot_key), targetKey(c.date, c.session_key, null)];
    const overlaps =
      c.slot_key === null
        ? [...targets].some((t) => t.startsWith(`${c.date}|${c.session_key}|`))
        : keys.some((k) => targets.has(k));
    if (overlaps) {
      errors.push({ change_id: id, message: 'Conflicts with an earlier change', change: raw });
      continue;
    }
    ids.add(c.change_id);
    targets.add(keys[0]!);
    changes.push(c);
  }
  return { changes, errors };
}

/** A meal log the AI may estimate. */
export interface EstimateTarget {
  logId: string;
  blockId: string;
  date: string;
  sessionKey: string;
  slotKey: string | null;
  sessionName: string;
  slotLabel: string | null;
  text: string;
}

/** Validates diet estimates (SPEC §7) and turns them into `estimate` changes per block. */
export function validateEstimates(
  raws: readonly unknown[],
  targets: ReadonlyMap<string, EstimateTarget>,
): { byBlock: Map<string, ProposalChange[]>; errors: Map<string, ValidationError[]> } {
  const byBlock = new Map<string, ProposalChange[]>();
  const errors = new Map<string, ValidationError[]>();
  const seen = new Set<string>();
  const push = <T>(m: Map<string, T[]>, k: string, v: T) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const raw of raws) {
    const parsed = aiEstimateSchema.safeParse(raw);
    const logId = parsed.success ? parsed.data.log_id : null;
    const target = logId ? targets.get(logId) : undefined;
    const blockKey = target?.blockId ?? '';
    const fail = (message: string) =>
      push(errors, blockKey, { change_id: logId ? `e:${logId}` : null, message, change: raw });
    if (!parsed.success) {
      fail('Malformed estimate');
      continue;
    }
    if (!target) {
      fail('Estimate for a meal that was not listed');
      continue;
    }
    const e = parsed.data;
    if (seen.has(e.log_id)) {
      fail('Duplicate estimate');
      continue;
    }
    const low = Math.round(e.kcal_low);
    const high = Math.round(e.kcal_high);
    if (!(low >= 0 && high >= low && high <= 10_000)) {
      fail('Bad kcal range');
      continue;
    }
    seen.add(e.log_id);
    const estimate = {
      rating: e.rating,
      kcal_low: low,
      kcal_high: high,
      note: e.note.slice(0, 200),
    };
    push(byBlock, target.blockId, {
      change_id: `e:${e.log_id}`,
      type: 'estimate',
      date: target.date,
      session_key: target.sessionKey,
      slot_key: target.slotKey,
      to_date: null,
      to_item: null,
      to_item_id: null,
      to_guidance: null,
      reason: estimate.note,
      session_name: target.sessionName,
      slot_label: target.slotLabel,
      before: target.text,
      after: `${RATING_LABELS[e.rating]}, ${low}–${high} kcal`,
      log_id: e.log_id,
      estimate,
    });
  }
  return { byBlock, errors };
}

export const RATING_LABELS: Record<DietRating, string> = {
  on_plan: 'On plan',
  partly: 'Partly',
  off: 'Off plan',
};

// ---------------------------------------------------------------------------
// Applying changes (SPEC §7 "Applying decisions")

const clonePlan = (p: DayPlan): DayPlan => JSON.parse(JSON.stringify(p)) as DayPlan;

/**
 * Applies plan changes in order to the given plans. Returns the dates whose plan
 * changed, with the new plan, and the change IDs that no longer applied. Estimate
 * changes are ignored here.
 */
export function applyChanges(
  planOn: (date: string) => DayPlan | null,
  changes: readonly ProposalChange[],
): { plans: Map<string, DayPlan>; skipped: string[] } {
  const plans = new Map<string, DayPlan>();
  const skipped: string[] = [];
  const get = (date: string): DayPlan | null => {
    if (!plans.has(date)) {
      const p = planOn(date);
      if (!p) return null;
      plans.set(date, clonePlan(p));
    }
    return plans.get(date)!;
  };
  for (const c of changes) {
    if (c.type === 'estimate') continue;
    const plan = get(c.date);
    const si = plan?.sessions.findIndex((s) => s.key === c.session_key) ?? -1;
    const session = si >= 0 ? plan!.sessions[si]! : undefined;
    const sli =
      c.slot_key === null ? -1 : (session?.slots.findIndex((s) => s.key === c.slot_key) ?? -1);
    if (!plan || !session || (c.slot_key !== null && sli < 0)) {
      skipped.push(c.change_id);
      continue;
    }
    switch (c.type) {
      case 'swap':
        if (!c.to_item_id || sli < 0) skipped.push(c.change_id);
        else session.slots[sli]!.item_id = c.to_item_id;
        break;
      case 'guidance':
        if (!c.to_guidance || sli < 0) skipped.push(c.change_id);
        else session.slots[sli]!.guidance = c.to_guidance;
        break;
      case 'drop':
        if (c.slot_key === null) plan.sessions.splice(si, 1);
        else {
          session.slots.splice(sli, 1);
          if (!session.slots.length) plan.sessions.splice(si, 1);
        }
        break;
      case 'move': {
        const target = c.to_date ? get(c.to_date) : null;
        if (!target) {
          skipped.push(c.change_id);
          break;
        }
        const there = target.sessions.find((s) => s.key === c.session_key);
        if (c.slot_key === null) {
          if (there) {
            skipped.push(c.change_id);
            break;
          }
          plan.sessions.splice(si, 1);
          target.sessions.push({ ...session, moved_from: c.date });
        } else {
          if (there?.slots.some((s) => s.key === c.slot_key)) {
            skipped.push(c.change_id);
            break;
          }
          const [slot] = session.slots.splice(sli, 1);
          if (!session.slots.length) plan.sessions.splice(si, 1);
          const moved = { ...slot!, moved_from: c.date };
          if (there) there.slots.push(moved);
          else target.sessions.push({ key: session.key, name: session.name, slots: [moved] });
        }
        break;
      }
    }
  }
  // Only dates that a change actually touched.
  for (const [d, p] of [...plans]) {
    const before = planOn(d);
    if (before && JSON.stringify(before) === JSON.stringify(p)) plans.delete(d);
  }
  return { plans, skipped };
}

// ---------------------------------------------------------------------------
// Cost (SPEC §7 "Cost")

export interface Price {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** Cost in GBP of one call, rounded to 1/10000 of a penny. */
export function costGbp(price: Price, inputTokens: number, outputTokens: number): number {
  const cost = (inputTokens * price.inputPerMTok + outputTokens * price.outputPerMTok) / 1e6;
  return Math.round(cost * 1e6) / 1e6;
}

/** `YYYY-MM` of an instant in a time zone. */
export function monthOf(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(instant);
  const y = parts.find((p) => p.type === 'year')!.value;
  const m = parts.find((p) => p.type === 'month')!.value;
  return `${y}-${m}`;
}

// ---------------------------------------------------------------------------
// Pending changes (SPEC §7)

export const PENDING_TYPES = [
  'swapped',
  'missed',
  'skipped',
  'late',
  'extra',
  'meal_estimate',
  'paused',
  'resumed',
  'revised',
] as const;
export type PendingType = (typeof PENDING_TYPES)[number];

export const pendingItemSchema = z.object({
  type: z.enum(PENDING_TYPES),
  blockId: z.string(),
  date: z.string(),
  text: z.string(),
});
export type PendingItem = z.infer<typeof pendingItemSchema>;

export const pendingResponseSchema = z.object({
  count: z.number(),
  items: z.array(pendingItemSchema),
  blocks: z.array(
    z.object({ id: z.string(), name: z.string(), kind: z.enum(BLOCK_KINDS), count: z.number() }),
  ),
  /** The newest request, for the button to link back to it. */
  latest: z
    .object({
      id: z.string(),
      status: z.enum(REPLAN_STATUSES),
      sentAt: z.string(),
      undecided: z.number(),
    })
    .nullable(),
  cap: z.object({ spentGbp: z.number(), capGbp: z.number(), reached: z.boolean() }),
  /** False when the server has no AI key configured. */
  available: z.boolean(),
});
export type PendingResponse = z.infer<typeof pendingResponseSchema>;

export const reviewChangeSchema = proposalChangeSchema.extend({
  /** The slot was logged after the request was sent: shown unticked (SPEC §7). */
  flagged: z.boolean(),
  /** Swaps: other items the slot allows, for editing. */
  alternatives: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});
export type ReviewChange = z.infer<typeof reviewChangeSchema>;

export const proposalSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  blockId: z.string(),
  blockName: z.string(),
  kind: z.enum(BLOCK_KINDS),
  blockEndDate: z.string().nullable(),
  summary: z.string().nullable(),
  status: z.enum(PROPOSAL_STATUSES),
  changes: z.array(reviewChangeSchema),
  validationErrors: z.array(
    z.object({ change_id: z.string().nullable(), message: z.string(), change: z.unknown() }),
  ),
  decision: z.record(z.string(), z.unknown()).nullable(),
  decidedAt: z.string().nullable(),
});
export type Proposal = z.infer<typeof proposalSchema>;

export const replanRequestSchema = z.object({
  id: z.string(),
  status: z.enum(REPLAN_STATUSES),
  sentAt: z.string(),
  lockThrough: z.record(z.string(), z.string()),
  error: z.string().nullable(),
  model: z.string().nullable(),
  costGbp: z.number().nullable(),
  proposals: z.array(proposalSchema),
});
export type ReplanRequest = z.infer<typeof replanRequestSchema>;

export const decisionBodySchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('accept') }),
  z.strictObject({ action: z.literal('reject') }),
  z.strictObject({
    action: z.literal('accept_selected'),
    change_ids: z.array(z.string()).max(200),
    edits: z
      .array(
        z.strictObject({
          change_id: z.string(),
          to_item_id: z.string().optional(),
          to_date: z.iso.date().optional(),
        }),
      )
      .max(200)
      .default([]),
  }),
]);
export type DecisionBody = z.input<typeof decisionBodySchema>;

/** The lock date for a request: yesterday, never earlier than an existing lock. */
export function nextLock(today: string, current: string | null): string {
  const yesterday = addDays(today, -1);
  return current && current > yesterday ? current : yesterday;
}
