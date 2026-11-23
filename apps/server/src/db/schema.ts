import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

// M0 creates only `settings` so the migration pipeline runs end to end.
// Every other table in SPEC §3 arrives in M2.

/** Key/value settings (SPEC §3). `value` is JSON text. */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
});
