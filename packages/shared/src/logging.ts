import { z } from 'zod';
import {
  BLOCK_KINDS,
  WEEKDAYS,
  addDays,
  type BlockDefinition,
  type BlockKind,
  type BlockSession,
  type Weekday,
  pauseSchema,
} from './block.js';
import { swapPromptSchema } from './timerules.js';
import { LOG_TYPES, type LogType } from './library.js';

// ---------------------------------------------------------------------------
// Log payloads (SPEC §3 `slot_logs.payload`, §5.7)

export const SET_TYPES = ['warmup', 'working', 'drop', 'superset'] as const;
export type SetType = (typeof SET_TYPES)[number];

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

export const DETAIL_LEVELS = ['full', 'sets_only'] as const;
export type DetailLevel = (typeof DETAIL_LEVELS)[number];

export const LOG_PAYLOAD_VERSION = 1;

const num = (max: number) => z.number().finite().min(0).max(max);

export const setSchema = z.strictObject({
  set_type: z.enum(SET_TYPES).default('working'),
  /** Total load in kg, never per hand (SPEC §5.7). For bodyweight exercises: added load. */
  weight_kg: num(2000).nullable().optional(),
  /** Per side for `per_side` exercises. */
  reps: z.number().int().min(0).max(1000).nullable().optional(),
  duration_s: num(86_400).nullable().optional(),
  distance_m: num(1_000_000).nullable().optional(),
});
export type LogSet = z.infer<typeof setSchema>;
export type LogSetInput = z.input<typeof setSchema>;

export const logPayloadSchema = z.strictObject({
  schema_version: z.literal(LOG_PAYLOAD_VERSION).default(LOG_PAYLOAD_VERSION),
  sets: z.array(setSchema).max(50).default([]),
  set_count: z.number().int().min(1).max(100).nullable().optional(),
  /** Diet: what was eaten, free text. */
  text: z.string().trim().max(4000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export type LogPayload = z.infer<typeof logPayloadSchema>;
export type LogPayloadInput = z.input<typeof logPayloadSchema>;

export interface PayloadIssue {
  path: string;
  message: string;
}

/** Which fields a set needs for each exercise log type (SPEC §3 `log_type`). */
export const SET_FIELDS: Record<
  LogType,
  { required: (keyof LogSet)[]; optional: (keyof LogSet)[] }
> = {
  weight_reps: { required: ['weight_kg', 'reps'], optional: [] },
  bodyweight_reps: { required: ['reps'], optional: ['weight_kg'] },
  timed: { required: ['duration_s'], optional: [] },
  distance_time: { required: ['distance_m'], optional: ['duration_s'] },
};

/**
 * Checks a payload against the block kind, status and detail level. Workouts need
 * sets (full) or a set count (sets only); skipped slots carry notes only.
 */
export function payloadIssues(
  kind: BlockKind,
  status: UserLogStatus,
  detail: DetailLevel,
  payload: LogPayload,
  logType: LogType = 'weight_reps',
): PayloadIssue[] {
  const issues: PayloadIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (status === 'skipped_intentional') {
    if (payload.sets.length) add('payload.sets', 'A skipped slot has no sets');
    if (payload.set_count) add('payload.set_count', 'A skipped slot has no set count');
    return issues;
  }
  if (kind !== 'workout') {
    if (payload.sets.length) add('payload.sets', 'Only workouts log sets');
    if (payload.set_count) add('payload.set_count', 'Only workouts log a set count');
    if (detail !== 'full') add('detail_level', 'Only workouts can log sets only');
    return issues;
  }
  if (detail === 'sets_only') {
    if (!payload.set_count) add('payload.set_count', 'Enter how many sets you did');
    if (payload.sets.length) add('payload.sets', 'Sets-only logs have a set count, not sets');
    return issues;
  }
  if (payload.set_count) add('payload.set_count', 'Full-detail logs list their sets');
  if (payload.sets.length === 0) add('payload.sets', 'Add at least one set');
  const fields = SET_FIELDS[logType];
  payload.sets.forEach((s, i) => {
    for (const f of fields.required) {
      if (s[f] === undefined || s[f] === null)
        add(`payload.sets.${i}.${f}`, `Enter ${FIELD_TEXT[f]}`);
    }
  });
  return issues;
}

const FIELD_TEXT: Record<keyof LogSet, string> = {
  set_type: 'the set type',
  weight_kg: 'the weight',
  reps: 'the reps',
  duration_s: 'the time',
  distance_m: 'the distance',
};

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
  /** Set when a Replan moved this slot here from another date (SPEC §3). */
  moved_from: z.string().optional(),
});
export const planSessionSchema = z.object({
  key: z.string(),
  name: z.string(),
  slots: z.array(planSlotSchema),
  /** Set when a Replan moved this session here from another date. */
  moved_from: z.string().optional(),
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

/** The plan for one date from a stored definition (defaults are item IDs). */
export function planForDate(def: Pick<BlockDefinition, 'schedule'>, date: string): DayPlan {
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
  detailLevel: z.enum(DETAIL_LEVELS),
  payload: logPayloadSchema,
  loggedAt: z.string(),
  tz: z.string(),
  version: z.number().int(),
  supersedesId: z.string().nullable(),
  deleted: z.boolean(),
  /** `ai_estimate` once a Replan estimate was accepted (SPEC §7). */
  valueSource: z.enum(['manual', 'ai_estimate', 'food_db']).optional(),
  aiEstimate: z
    .object({
      rating: z.enum(['on_plan', 'partly', 'off']),
      kcal_low: z.number(),
      kcal_high: z.number(),
      note: z.string(),
    })
    .nullable()
    .optional(),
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
// Prefill (SPEC §5.6)

export interface PrefillCandidate {
  log: Pick<SlotLog, 'blockId' | 'date' | 'detailLevel' | 'payload' | 'loggedAt' | 'status'>;
  blockName: string;
  purposeTag: string | null;
}

export const prefillSchema = z.object({
  /** `none`: never logged, show blank. `other_block` shows in amber. */
  source: z.enum(['none', 'same_block', 'other_block']),
  /** Date of the full-detail log the sets come from. */
  date: z.string().nullable(),
  sets: z.array(setSchema),
  blockName: z.string().nullable(),
  purposeTag: z.string().nullable(),
  /** Set count of the latest log when it was sets-only. */
  setsOnly: z.object({ date: z.string(), setCount: z.number().int() }).nullable(),
});
export type Prefill = z.infer<typeof prefillSchema>;

export const EMPTY_PREFILL: Prefill = {
  source: 'none',
  date: null,
  sets: [],
  blockName: null,
  purposeTag: null,
  setsOnly: null,
};

const LOGGED_STATUSES: readonly LogStatus[] = ['done', 'swapped', 'late_logged'];

/**
 * Prefill for one item from its current, non-deleted logs in any block. Sets come
 * from the latest full-detail log; a later sets-only log adds its set count.
 */
export function prefillFor(candidates: readonly PrefillCandidate[], blockId: string): Prefill {
  const usable = candidates
    .filter((c) => LOGGED_STATUSES.includes(c.log.status))
    .sort((a, b) => (a.log.loggedAt < b.log.loggedAt ? 1 : -1));
  const full = usable.find((c) => c.log.detailLevel === 'full' && c.log.payload.sets.length > 0);
  const latest = usable[0];
  const setsOnly =
    latest && latest.log.detailLevel === 'sets_only' && latest.log.payload.set_count
      ? { date: latest.log.date, setCount: latest.log.payload.set_count }
      : null;
  const from = full ?? (setsOnly ? latest : undefined);
  if (!from) return EMPTY_PREFILL;
  return {
    source: from.log.blockId === blockId ? 'same_block' : 'other_block',
    date: full ? full.log.date : null,
    sets: full ? full.log.payload.sets : [],
    blockName: from.blockName,
    purposeTag: from.purposeTag,
    setsOnly,
  };
}

// ---------------------------------------------------------------------------
// Workout counting (SPEC §5.7, acceptance test 7)

export interface WorkoutCounts {
  /** Sets that count towards weekly sets per muscle (warm-ups excluded). */
  sets: number;
  /** kg × reps over working, drop and superset sets of full-detail logs. */
  volumeKg: number;
  /** Sets that may set a PR: non-warm-up sets of full-detail logs. */
  prSets: LogSet[];
}

/**
 * What a workout log contributes to analysis. Sets-only logs add their set count
 * to weekly sets but nothing to volume or PRs; warm-ups count in neither. Reps
 * of a `per_side` exercise count both sides for volume.
 */
export function workoutCounts(
  log: Pick<SlotLog, 'status' | 'detailLevel' | 'payload'>,
  perSide = false,
): WorkoutCounts {
  if (!LOGGED_STATUSES.includes(log.status)) return { sets: 0, volumeKg: 0, prSets: [] };
  if (log.detailLevel === 'sets_only') {
    return { sets: log.payload.set_count ?? 0, volumeKg: 0, prSets: [] };
  }
  const counted = log.payload.sets.filter((s) => s.set_type !== 'warmup');
  const volumeKg = counted.reduce(
    (sum, s) => sum + (s.weight_kg ?? 0) * (s.reps ?? 0) * (perSide ? 2 : 1),
    0,
  );
  return { sets: counted.length, volumeKg, prSets: counted };
}

// ---------------------------------------------------------------------------
// Swaps (SPEC §5.8)

export interface SwapCandidate {
  id: string;
  name: string;
  tags: readonly string[];
  archived: boolean;
  movementPattern: string | null;
  equipment: string | null;
}

/**
 * Alternatives for a slot: non-archived items with all the slot's tags (any of
 * them with `showAll`), without the planned item. Sorted by last use in this slot
 * (most recent first), then same movement pattern as the planned item, then name.
 */
export function rankAlternatives<T extends SwapCandidate>(
  items: readonly T[],
  slotTags: readonly string[],
  planned: Pick<SwapCandidate, 'id' | 'movementPattern'> | null,
  lastUsedInSlot: ReadonlyMap<string, string>,
  showAll = false,
): T[] {
  const fits = (item: T) =>
    slotTags.length === 0 ||
    (showAll
      ? slotTags.some((t) => item.tags.includes(t))
      : slotTags.every((t) => item.tags.includes(t)));
  const pattern = planned?.movementPattern ?? null;
  return items
    .filter((i) => !i.archived && i.id !== planned?.id && fits(i))
    .sort((a, b) => {
      const ua = lastUsedInSlot.get(a.id) ?? '';
      const ub = lastUsedInSlot.get(b.id) ?? '';
      if (ua !== ub) return ua < ub ? 1 : -1;
      const pa = pattern !== null && a.movementPattern === pattern ? 0 : 1;
      const pb = pattern !== null && b.movementPattern === pattern ? 0 : 1;
      if (pa !== pb) return pa - pb;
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
  detail_level: z.enum(DETAIL_LEVELS).default('full'),
  payload: logPayloadSchema.default({ schema_version: 1, sets: [] }),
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
  kind: z.enum(['exercise', 'product', 'staple']),
  tags: z.array(z.string()),
  archived: z.boolean(),
  logType: z.enum(LOG_TYPES).nullable(),
  perSide: z.boolean(),
  equipment: z.string().nullable(),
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
      /** Late logs are refused up to and including this date (SPEC §5.5). */
      lockThrough: z.string().nullable(),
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
  /** Prefill per planned exercise, so logging works offline. */
  prefill: z.record(z.string(), prefillSchema),
  /** Staples for diet quick-picks. */
  staples: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type TodayBlock = z.infer<typeof todayBlockSchema>;

export const todayResponseSchema = z.object({
  date: z.string(),
  today: z.string(),
  kinds: z.array(todayBlockSchema),
  /** Active blocks ending within `block_end_reminder_days` (SPEC §5.2). */
  endingSoon: z.array(
    z.object({ blockId: z.string(), name: z.string(), endDate: z.string(), daysLeft: z.number() }),
  ),
  /** Unanswered default-change prompts (SPEC §5.9). */
  prompts: z.array(swapPromptSchema).default([]),
});
export type TodayResponse = z.infer<typeof todayResponseSchema>;

export const swapOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  tags: z.array(z.string()),
  equipment: z.string().nullable(),
  movementPattern: z.string().nullable(),
  lastUsed: z.string().nullable(),
});
export type SwapOption = z.infer<typeof swapOptionSchema>;

export const swapResponseSchema = z.object({
  options: z.array(swapOptionSchema),
  equipment: z.array(z.string()),
  items: z.record(z.string(), todayItemSchema),
  prefill: z.record(z.string(), prefillSchema),
});
export type SwapResponse = z.infer<typeof swapResponseSchema>;
