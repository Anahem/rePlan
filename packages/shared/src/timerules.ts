import { z } from 'zod';
import { BLOCK_KINDS, addDays, type BlockKind } from './block.js';
import type { LogStatus, SlotLog } from './logging.js';

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------------------
// Pauses (SPEC §5.10)

export interface PauseRange {
  startDate: string;
  /** Null while ongoing. */
  endDate: string | null;
}

/** True when `date` falls inside any pause. An ongoing pause covers every later date. */
export function isPaused(date: string, pauses: readonly PauseRange[]): boolean {
  return pauses.some((p) => p.startDate <= date && (p.endDate === null || date <= p.endDate));
}

/** Days a finished pause covered (0 when it ended before it began). */
export function pausedDays(p: { startDate: string; endDate: string }): number {
  return Math.max(0, daysBetween(p.startDate, p.endDate) + 1);
}

// ---------------------------------------------------------------------------
// Closing a day (SPEC §5.4)

/** Status for a planned slot nobody logged once its day is over. */
export function closedStatus(date: string, pauses: readonly PauseRange[]): 'missed' | 'paused' {
  return isPaused(date, pauses) ? 'paused' : 'missed';
}

/** Dates to close for a block: from its start to yesterday (or its end), after `closedThrough`. */
export function datesToClose(
  start: string,
  end: string | null,
  today: string,
  closedThrough: string | null,
): string[] {
  let first = start;
  if (closedThrough && closedThrough >= first) first = addDays(closedThrough, 1);
  let last = addDays(today, -1);
  if (end && end < last) last = end;
  const out: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * Adherence counts (SPEC §5.4, §5.10): done, swapped and late-logged count as
 * done; skipped on purpose is its own column; paused days are left out.
 */
export function adherenceCounts(logs: readonly Pick<SlotLog, 'status'>[]) {
  const c = { done: 0, missed: 0, skipped: 0, paused: 0, planned: 0 };
  for (const l of logs) {
    if (l.status === 'paused') {
      c.paused++;
      continue;
    }
    c.planned++;
    if (l.status === 'missed') c.missed++;
    else if (l.status === 'skipped_intentional') c.skipped++;
    else c.done++;
  }
  return { ...c, rate: c.planned ? c.done / c.planned : null };
}

// ---------------------------------------------------------------------------
// Late logs and locking (SPEC §5.5)

export type LogKindOfWrite = 'new' | 'late' | 'correction';

/**
 * What a write is. A first log or a log over a `missed`/`paused` row for a past
 * date is late; a new version of a real log is a correction; anything for today
 * is new.
 */
export function writeKind(
  date: string,
  today: string,
  previousStatus: LogStatus | null,
): LogKindOfWrite {
  const fillsGap =
    previousStatus === null || previousStatus === 'missed' || previousStatus === 'paused';
  if (!fillsGap) return 'correction';
  return date < today ? 'late' : 'new';
}

/** Late logs are refused on and before `lock_through`. */
export function isLocked(date: string, lockThrough: string | null): boolean {
  return lockThrough !== null && date <= lockThrough;
}

// ---------------------------------------------------------------------------
// Default-change prompt (SPEC §5.9)

export const SWAP_PROMPT_MODES = ['total', 'consecutive'] as const;
export type SwapPromptMode = (typeof SWAP_PROMPT_MODES)[number];

export const swapPromptSettingsSchema = z.record(
  z.enum(BLOCK_KINDS),
  z.object({ mode: z.enum(SWAP_PROMPT_MODES), threshold: z.number().int().min(1).max(50) }),
);
export type SwapPromptSettings = Record<BlockKind, { mode: SwapPromptMode; threshold: number }>;

export const DEFAULT_SWAP_PROMPTS: SwapPromptSettings = {
  workout: { mode: 'total', threshold: 3 },
  skincare: { mode: 'consecutive', threshold: 3 },
  diet: { mode: 'total', threshold: 3 },
};

type PromptLog = Pick<SlotLog, 'status' | 'plannedItemId' | 'actualItemId' | 'date' | 'loggedAt'>;

const used = (l: PromptLog) =>
  l.status === 'done' || l.status === 'swapped' || l.status === 'late_logged';
const isSwapTo = (l: PromptLog, item: string) =>
  used(l) && l.actualItemId === item && l.plannedItemId !== item;

/**
 * How many times `item` counts towards the prompt for one slot. `logs` are the
 * slot's current logs since the block started or the last answer.
 * - total: every swap to the item;
 * - consecutive: swaps to the item since the last use of anything else (using the
 *   original resets); missed, paused and skipped days don't break the run.
 */
export function swapPromptCount(
  logs: readonly PromptLog[],
  item: string,
  mode: SwapPromptMode,
): number {
  if (mode === 'total') return logs.filter((l) => isSwapTo(l, item)).length;
  const ordered = [...logs]
    .filter(used)
    .sort((a, b) =>
      a.date === b.date ? (a.loggedAt < b.loggedAt ? -1 : 1) : a.date < b.date ? -1 : 1,
    );
  let run = 0;
  for (const l of ordered) run = isSwapTo(l, item) ? run + 1 : 0;
  return run;
}

export const swapPromptSchema = z.object({
  id: z.string(),
  blockId: z.string(),
  blockName: z.string(),
  sessionKey: z.string(),
  slotKey: z.string(),
  slotLabel: z.string(),
  itemId: z.string(),
  itemName: z.string(),
  plannedName: z.string().nullable(),
  trigger: z.enum(SWAP_PROMPT_MODES),
  count: z.number().int(),
});
export type SwapPrompt = z.infer<typeof swapPromptSchema>;

export const SWAP_PROMPT_RESPONSES = ['yes', 'not_now', 'never'] as const;
export const swapPromptAnswerSchema = z.strictObject({ response: z.enum(SWAP_PROMPT_RESPONSES) });

// ---------------------------------------------------------------------------
// Pause API

const isoDate = z.iso.date();

export const pauseBodySchema = z.strictObject({
  /** Default today; today or later. */
  start_date: isoDate.optional(),
  /** Null or missing: open-ended. */
  end_date: isoDate.nullable().optional(),
  reason: z.string().trim().min(1).max(200).nullable().optional(),
  /** For a pause with an end date: extend the block's end by the paused days. */
  extend_end: z.boolean().default(false),
});
export type PauseBody = z.input<typeof pauseBodySchema>;

export const pauseAllBodySchema = pauseBodySchema.extend({
  /** Kinds to pause; all active blocks when missing. */
  kinds: z.array(z.enum(BLOCK_KINDS)).min(1).optional(),
});

export const resumeBodySchema = z.strictObject({ extend_end: z.boolean().default(false) });
