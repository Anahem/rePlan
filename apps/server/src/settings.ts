import {
  DEFAULT_SETTINGS,
  settingsPatchSchema,
  userSettingsSchema,
  type SettingKey,
  type SettingsPatch,
  type SwapPromptSettings,
  type UserSettings,
} from '@replan/shared';
import { eq } from 'drizzle-orm';
import type { Conn, Db } from './db/index.js';
import { settings } from './db/schema.js';
import { parseBody } from './errors.js';
import { writeEvent } from './events.js';
import type { ActionContext } from './library/service.js';

/**
 * A user setting (SPEC §6): the stored value when it is valid, else the default.
 * Each setting is one row in `settings`, keyed by its name.
 */
export function getSetting<K extends SettingKey>(db: Conn, key: K): UserSettings[K] {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  if (row === undefined) return DEFAULT_SETTINGS[key];
  const parsed = userSettingsSchema.shape[key].safeParse(row.value);
  return parsed.success ? (parsed.data as UserSettings[K]) : DEFAULT_SETTINGS[key];
}

export function allSettings(db: Conn): UserSettings {
  const out = {} as Record<SettingKey, unknown>;
  for (const key of Object.keys(DEFAULT_SETTINGS) as SettingKey[]) out[key] = getSetting(db, key);
  return out as UserSettings;
}

/** Swap-prompt mode and threshold per kind (SPEC §5.9). */
export function swapPromptSettings(db: Conn): SwapPromptSettings {
  return getSetting(db, 'swap_prompts');
}

/** Changes the settings sent; writes one `settings.changed` event with the old and new values. */
export function updateSettings(db: Db, raw: unknown, ctx: ActionContext): UserSettings {
  const patch: SettingsPatch = parseBody(settingsPatchSchema, raw);
  return db.transaction((tx) => {
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(patch) as SettingKey[]) {
      const value = patch[key];
      const before = getSetting(tx, key);
      if (JSON.stringify(before) === JSON.stringify(value)) continue;
      tx.insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
      changed[key] = { from: before, to: value };
    }
    if (Object.keys(changed).length > 0) {
      writeEvent(tx, {
        type: 'settings.changed',
        entityType: 'settings',
        payload: { changed },
        tz: ctx.tz,
        at: ctx.now,
      });
    }
    return allSettings(tx);
  });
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
