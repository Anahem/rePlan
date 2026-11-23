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
