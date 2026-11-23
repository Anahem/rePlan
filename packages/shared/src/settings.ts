import { z } from 'zod';
import { DEFAULT_PURPOSE_TAGS, WEEKDAYS, type BlockKind, type Weekday } from './block.js';
import { PHOTO_MAX_EDGE } from './journal.js';
import type { MetricReminder } from './metrics.js';
import { DEFAULT_SWAP_PROMPTS, SWAP_PROMPT_MODES } from './timerules.js';

// Settings (SPEC §6) and push notifications (SPEC §6, §5.2).

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

/** Reminders with a time of day; `null` turns one off. */
export const REMINDER_NAMES = [
  'skincare_am',
  'skincare_pm',
  'workout',
  'meals',
  'block_end',
] as const;
export type ReminderName = (typeof REMINDER_NAMES)[number];

export const notificationSettingsSchema = z.strictObject({
  skincare_am: time.nullable(),
  skincare_pm: time.nullable(),
  workout: time.nullable(),
  meals: time.nullable(),
  block_end: time.nullable(),
  /** Send each metric's own reminder (More → Metrics). */
  metrics: z.boolean(),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

const swapPrompt = z.strictObject({
  mode: z.enum(SWAP_PROMPT_MODES),
  threshold: z.number().int().min(1).max(50),
});

export const userSettingsSchema = z.strictObject({
  day_end_hour: z.number().int().min(0).max(6),
  block_end_reminder_days: z.number().int().min(1).max(60),
  swap_prompts: z.strictObject({ workout: swapPrompt, skincare: swapPrompt, diet: swapPrompt }),
  purpose_tags: z
    .array(z.string().trim().min(1, 'Tag is empty').max(40))
    .max(50)
    .refine((t) => new Set(t.map((x) => x.toLowerCase())).size === t.length, 'Tags repeat'),
  notifications: notificationSettingsSchema,
  /** Longest photo edge in pixels, on the phone and on the server. */
  photo_max_edge: z.number().int().min(640).max(4096),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;
export type SettingKey = keyof UserSettings;
export const SETTING_KEYS = Object.keys(userSettingsSchema.shape) as SettingKey[];

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  skincare_am: '07:30',
  skincare_pm: '21:30',
  workout: '18:00',
  meals: '20:30',
  block_end: '09:00',
  metrics: true,
};

export const DEFAULT_SETTINGS: UserSettings = {
  day_end_hour: 3,
  block_end_reminder_days: 7,
  swap_prompts: DEFAULT_SWAP_PROMPTS,
  purpose_tags: [...DEFAULT_PURPOSE_TAGS],
  notifications: DEFAULT_NOTIFICATIONS,
  photo_max_edge: PHOTO_MAX_EDGE,
};

/** A partial update: only the keys sent change. */
export const settingsPatchSchema = userSettingsSchema.partial();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const settingsResponseSchema = z.object({
  settings: userSettingsSchema,
  ai: z.object({ capGbp: z.number(), spentGbp: z.number(), available: z.boolean() }),
  push: z.object({ publicKey: z.string().nullable(), devices: z.number().int() }),
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/** A browser's PushSubscription, as `toJSON()` gives it. */
export const pushSubscriptionSchema = z.object({
  endpoint: z.url().refine((u) => u.startsWith('https://'), 'Must be https'),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type PushSubscriptionJson = z.infer<typeof pushSubscriptionSchema>;

export const pushUnsubscribeSchema = z.object({ endpoint: z.url() });

/** What the service worker shows. */
export const pushMessageSchema = z.object({
  title: z.string(),
  body: z.string(),
  url: z.string().default('/'),
  tag: z.string().optional(),
});
export type PushMessage = z.infer<typeof pushMessageSchema>;

// ---------------------------------------------------------------------------
// When a reminder is due
// ---------------------------------------------------------------------------

/** A reminder fires at its time or within this many minutes after (a missed tick, a restart). */
export const REMINDER_WINDOW_MIN = 120;

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Local wall-clock date, time and weekday of an instant (no day-end shift). */
export function wallClock(
  instant: Date,
  tz: string,
): { date: string; time: string; weekday: Weekday } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekday = get('weekday').toLowerCase().slice(0, 3) as Weekday;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
    weekday: WEEKDAYS.includes(weekday) ? weekday : 'mon',
  };
}

/**
 * True when a reminder set for `at` should fire now: the time has come today,
 * less than `REMINDER_WINDOW_MIN` ago, and it hasn't fired on this date yet.
 */
export function isDue(
  at: string,
  now: { date: string; time: string },
  lastSentDate: string | undefined,
): boolean {
  if (lastSentDate === now.date) return false;
  const diff = minutes(now.time) - minutes(at);
  return diff >= 0 && diff < REMINDER_WINDOW_MIN;
}

/** Whether a metric's own reminder is due (daily, or weekly on its weekday). */
export function isMetricDue(
  reminder: MetricReminder,
  now: { date: string; time: string; weekday: Weekday },
  lastSentDate: string | undefined,
): boolean {
  if (reminder.type === 'none') return false;
  if (reminder.type === 'weekly' && reminder.weekday !== now.weekday) return false;
  return isDue(reminder.time, now, lastSentDate);
}

const AM = /\b(am|morning)\b/i;
const PM = /\b(pm|evening|night|bedtime)\b/i;

/** Skincare sessions an AM or PM reminder covers, by key or name. */
export function sessionMatches(which: 'am' | 'pm', s: { key: string; name: string }): boolean {
  const re = which === 'am' ? AM : PM;
  return re.test(s.name) || re.test(s.key.replace(/[-_]/g, ' '));
}

/** Kinds a reminder is about (block_end covers all). */
export const REMINDER_KIND: Record<Exclude<ReminderName, 'block_end'>, BlockKind> = {
  skincare_am: 'skincare',
  skincare_pm: 'skincare',
  workout: 'workout',
  meals: 'diet',
};
