import { z } from 'zod';
import {
  BLOCK_KINDS,
  WEEKDAYS,
  addDays,
  doseFor,
  type BlockDefinition,
  type BlockSession,
  type Weekday,
  pauseSchema,
} from './block.js';
import { LIBRARY_KINDS } from './library.js';
import { swapPromptSchema } from './timerules.js';

// ---------------------------------------------------------------------------
// Log payloads (SPEC §3 `slot_logs.payload`)

export const LOG_STATUSES = [
  'done',
  'swapped',
  'missed',
  'late_logged',
  'skipped_intentional',
  'paused',
] as const;
export type LogStatus = (typeof LOG_STATUSES)[number];

/** Statuses the user sets from Today. `missed`, `paused` and `late_logged` come with M5. */
export const USER_LOG_STATUSES = ['done', 'swapped', 'skipped_intentional'] as const;
export type UserLogStatus = (typeof USER_LOG_STATUSES)[number];

export const LOG_PAYLOAD_VERSION = 1;

/**
 * A log's payload: notes only. Not strict, so fields older versions sent (workout
 * sets, diet text; DECISIONS.md #95) are dropped instead of refused.
 */
export const logPayloadSchema = z.object({
  schema_version: z.literal(LOG_PAYLOAD_VERSION).default(LOG_PAYLOAD_VERSION),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type LogPayload = z.infer<typeof logPayloadSchema>;
export type LogPayloadInput = z.input<typeof logPayloadSchema>;

// ---------------------------------------------------------------------------
// Day plans (SPEC §5.3)

export const DAY_PLAN_HORIZON_DAYS = 14;

export const planSlotSchema = z.object({
  key: z.string(),
  label: z.string(),
  tags: z.array(z.string()),
  /** Library item ID, or null for guidance-only slots. */
  item_id: z.string().nullable(),
  guidance: z.string().nullable(),
  /** The dose on this date (DECISIONS.md #98); plans written before it have none. */
  dose: z.string().nullable().default(null),
});
export const planSessionSchema = z.object({
  key: z.string(),
  name: z.string(),
  slots: z.array(planSlotSchema),
});
export const dayPlanSchema = z.object({
  schema_version: z.literal(1),
  sessions: z.array(planSessionSchema),
});
export type PlanSlot = z.infer<typeof planSlotSchema>;
export type PlanSession = z.infer<typeof planSessionSchema>;
export type DayPlan = z.infer<typeof dayPlanSchema>;

/** Monday-first weekday of a `YYYY-MM-DD` date. */
export function weekdayOf(date: string): Weekday {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return WEEKDAYS[(day + 6) % 7]!;
}

/**
 * The plan for one date from a stored definition (defaults are item IDs). The block's
 * start date places the date in a week for dose changes.
 */
export function planForDate(
  def: Pick<BlockDefinition, 'schedule'>,
  date: string,
  startDate: string | null = null,
): DayPlan {
  const sessions: BlockSession[] =
    def.schedule.pattern === 'daily' ? def.schedule.sessions : def.schedule.days[weekdayOf(date)];
  return {
    schema_version: 1,
    sessions: sessions.map((s) => ({
      key: s.key,
      name: s.name,
      slots: s.slots.map((slot) => ({
        key: slot.key,
        label: slot.label,
        tags: [...slot.tags],
        item_id: slot.default ?? null,
        guidance: slot.guidance ?? null,
        dose: doseFor(slot, date, startDate),
      })),
    })),
  };
}

/** Dates that need a day plan: today (or the start) to today + horizon, inside the block. */
export function planDates(
  start: string,
  end: string | null,
  today: string,
  horizon = DAY_PLAN_HORIZON_DAYS,
): string[] {
  const first = start > today ? start : today;
  let last = addDays(today, horizon);
  if (end && end < last) last = end;
  const out: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a: string, b: string): number {
  return Math.round(
    (new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000,
  );
}

// ---------------------------------------------------------------------------
// Logs and versions (SPEC §3 versioning, §5.11)

export const EXTRA_SESSION_KEY = 'extra';

export const slotLogSchema = z.object({
  id: z.string(),
  blockId: z.string(),
  date: z.string(),
  sessionKey: z.string(),
  slotKey: z.string().nullable(),
  extraSessionName: z.string().nullable(),
  plannedItemId: z.string().nullable(),
  actualItemId: z.string().nullable(),
  status: z.enum(LOG_STATUSES),
  payload: logPayloadSchema,
  loggedAt: z.string(),
  tz: z.string(),
  version: z.number().int(),
  supersedesId: z.string().nullable(),
  deleted: z.boolean(),
});
export type SlotLog = z.infer<typeof slotLogSchema>;

type LogLike = Pick<
  SlotLog,
  'id' | 'blockId' | 'date' | 'sessionKey' | 'slotKey' | 'supersedesId' | 'loggedAt' | 'deleted'
>;

/** Identity of the thing a log describes: a planned slot, or one extra-session entry. */
export function logSubject(log: LogLike, rootOf: (id: string) => string): string {
  return log.slotKey === null
    ? `extra:${rootOf(log.id)}`
    : `${log.blockId}|${log.date}|${log.sessionKey}|${log.slotKey}`;
}

/**
 * The current log per slot (SPEC §3, §5.11): versions nobody superseded, and of
 * those the latest `logged_at` wins. A current version marked deleted leaves the
 * slot unlogged. Extra-session entries are grouped by their first version.
 */
export function currentLogs<T extends LogLike>(logs: readonly T[]): T[] {
  const byId = new Map(logs.map((l) => [l.id, l]));
  const rootOf = (id: string): string => {
    let cur = byId.get(id);
    const seen = new Set<string>();
    while (cur?.supersedesId && byId.has(cur.supersedesId) && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = byId.get(cur.supersedesId);
    }
    return cur?.id ?? id;
  };
  const superseded = new Set(logs.map((l) => l.supersedesId).filter((x): x is string => !!x));
  const best = new Map<string, T>();
  for (const l of logs) {
    if (superseded.has(l.id)) continue;
    const key = logSubject(l, rootOf);
    const cur = best.get(key);
    if (!cur || l.loggedAt > cur.loggedAt || (l.loggedAt === cur.loggedAt && l.id > cur.id)) {
      best.set(key, l);
    }
  }
  return [...best.values()].filter((l) => !l.deleted);
}

// ---------------------------------------------------------------------------
// Swaps (SPEC §5.8)

export interface SwapCandidate {
  id: string;
  name: string;
  tags: readonly string[];
  archived: boolean;
}

/**
 * Alternatives for a slot: non-archived items with all the slot's tags (any of
 * them with `showAll`), without the planned item. Sorted by last use in this slot
 * (most recent first), then name.
 */
export function rankAlternatives<T extends SwapCandidate>(
  items: readonly T[],
  slotTags: readonly string[],
  planned: Pick<SwapCandidate, 'id'> | null,
  lastUsedInSlot: ReadonlyMap<string, string>,
  showAll = false,
): T[] {
  const fits = (item: T) =>
    slotTags.length === 0 ||
    (showAll
      ? slotTags.some((t) => item.tags.includes(t))
      : slotTags.every((t) => item.tags.includes(t)));
  return items
    .filter((i) => !i.archived && i.id !== planned?.id && fits(i))
    .sort((a, b) => {
      const ua = lastUsedInSlot.get(a.id) ?? '';
      const ub = lastUsedInSlot.get(b.id) ?? '';
      if (ua !== ub) return ua < ub ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
}

// ---------------------------------------------------------------------------
// API shapes

const ulidSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Expected a ULID');
const isoDate = z.iso.date();

/** `POST /api/logs`: a new log, or a new version of one (`supersedes_id`). */
export const logCreateBodySchema = z.strictObject({
  /** Client ULID: the idempotency key (SPEC §5.11). */
  id: ulidSchema,
  block_id: z.string().min(1),
  date: isoDate,
  /** Planned session key; ignored for extra sessions. */
  session_key: z.string().min(1).max(60).nullable().optional(),
  /** Null for an extra session. */
  slot_key: z.string().min(1).max(60).nullable(),
  extra_session_name: z.string().trim().min(1).max(60).nullable().optional(),
  actual_item_id: z.string().min(1).nullable().optional(),
  status: z.enum(USER_LOG_STATUSES),
  /** Sent by app versions from before DECISIONS.md #95 (still queued offline); ignored. */
  detail_level: z.string().optional(),
  payload: logPayloadSchema.default({ schema_version: 1 }),
  /** When the user saved it on the device (ISO instant). */
  logged_at: z.iso.datetime({ offset: true }),
  supersedes_id: z.string().min(1).nullable().optional(),
});
export type LogCreateBody = z.input<typeof logCreateBodySchema>;

/** `POST /api/logs/:id/delete`: a deleted version (SPEC §3: nothing is hard-deleted). */
export const logDeleteBodySchema = z.strictObject({
  id: ulidSchema,
  logged_at: z.iso.datetime({ offset: true }),
});
export type LogDeleteBody = z.input<typeof logDeleteBodySchema>;

export const todayItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(LIBRARY_KINDS),
  tags: z.array(z.string()),
  archived: z.boolean(),
});
export type TodayItem = z.infer<typeof todayItemSchema>;

export const todayBlockSchema = z.object({
  kind: z.enum(BLOCK_KINDS),
  block: z
    .object({
      id: z.string(),
      name: z.string(),
      purposeTag: z.string().nullable(),
      status: z.enum(['draft', 'active', 'archived']),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      /** The ongoing or next pause. */
      pause: pauseSchema.nullable(),
    })
    .nullable(),
  /** The date is inside a pause of this block. */
  paused: z.boolean().default(false),
  plan: dayPlanSchema.nullable(),
  /** Current logs for the date, extra sessions included. */
  logs: z.array(slotLogSchema),
  /** Every item the plan or logs mention. */
  items: z.record(z.string(), todayItemSchema),
});
export type TodayBlock = z.infer<typeof todayBlockSchema>;

export const todayResponseSchema = z.object({
  date: z.string(),
  today: z.string(),
  kinds: z.array(todayBlockSchema),
  /** Unanswered default-change prompts (SPEC §5.9). */
  prompts: z.array(swapPromptSchema).default([]),
});
export type TodayResponse = z.infer<typeof todayResponseSchema>;

export const swapOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  tags: z.array(z.string()),
  lastUsed: z.string().nullable(),
});
export type SwapOption = z.infer<typeof swapOptionSchema>;

export const swapResponseSchema = z.object({
  options: z.array(swapOptionSchema),
  items: z.record(z.string(), todayItemSchema),
});
export type SwapResponse = z.infer<typeof swapResponseSchema>;
