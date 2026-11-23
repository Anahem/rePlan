import {
  DEFAULT_SWAP_PROMPTS,
  swapPromptSettingsSchema,
  type SwapPromptSettings,
} from '@replan/shared';
import { eq } from 'drizzle-orm';
import type { Conn } from './db/index.js';
import { settings } from './db/schema.js';

/** Defaults for settings the spec names (SPEC §5, §6). Settings UI arrives in M9. */
export const SETTING_DEFAULTS = {
  day_end_hour: 3,
  block_end_reminder_days: 7,
} as const;

export function getSetting<K extends keyof typeof SETTING_DEFAULTS>(
  db: Conn,
  key: K,
): (typeof SETTING_DEFAULTS)[K] {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  return (row?.value ?? SETTING_DEFAULTS[key]) as (typeof SETTING_DEFAULTS)[K];
}

/** Swap-prompt mode and threshold per kind (SPEC §5.9); Settings edits them in M9. */
export function swapPromptSettings(db: Conn): SwapPromptSettings {
  const row = db.select().from(settings).where(eq(settings.key, 'swap_prompts')).get();
  const parsed = swapPromptSettingsSchema.safeParse(row?.value);
  return { ...DEFAULT_SWAP_PROMPTS, ...(parsed.success ? parsed.data : {}) };
}

/** Internal bookkeeping values kept in `settings` (not user settings). */
export function getState<T>(db: Conn, key: string, fallback: T): T {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  return (row?.value as T | undefined) ?? fallback;
}

export function setState(db: Conn, key: string, value: unknown): void {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}
