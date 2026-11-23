import { sql } from 'drizzle-orm';
import { blob, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// M0 created `settings`; M1 adds the auth tables and `events` (DECISIONS.md #15).
// Every other table in SPEC §3 arrives in M2. Timestamps are UTC ISO-8601 text.

/** Key/value settings (SPEC §3). `value` is JSON text. */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
});

/** Append-only history (SPEC §3). Never updated or deleted. */
export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    at: text('at').notNull(),
    tz: text('tz').notNull(),
    type: text('type').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    payload: text('payload', { mode: 'json' })
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [index('events_at_idx').on(t.at), index('events_type_idx').on(t.type)],
);

/** WebAuthn passkeys (SPEC §10). A removed passkey keeps its row with `revoked_at`. */
export const credentials = sqliteTable('credentials', {
  id: text('id').primaryKey(),
  /** Base64url credential ID from the authenticator. */
  credentialId: text('credential_id').notNull().unique(),
  publicKey: blob('public_key', { mode: 'buffer' }).notNull(),
  counter: integer('counter').notNull().default(0),
  transports: text('transports', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  /** `singleDevice` or `multiDevice` (synced, e.g. iCloud Keychain). */
  deviceType: text('device_type').notNull(),
  backedUp: integer('backed_up', { mode: 'boolean' }).notNull().default(false),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
  revokedAt: text('revoked_at'),
});

/** Single-use recovery codes, argon2id hashes (SPEC §10). Regenerating revokes the old batch. */
export const recoveryCodes = sqliteTable('recovery_codes', {
  id: text('id').primaryKey(),
  batchId: text('batch_id').notNull(),
  codeHash: text('code_hash').notNull(),
  createdAt: text('created_at').notNull(),
  usedAt: text('used_at'),
  revokedAt: text('revoked_at'),
});

/** Sign-in sessions (SPEC §10). The cookie holds a random token; only its SHA-256 is stored. */
export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  /** How the session was created: `setup`, `passkey` or `recovery`. */
  method: text('method', { enum: ['setup', 'passkey', 'recovery'] }).notNull(),
  credentialId: text('credential_id').references(() => credentials.id),
  /** Recovery sign-in: everything but registering a passkey is refused until one is added. */
  needsPasskey: integer('needs_passkey', { mode: 'boolean' }).notNull().default(false),
  userAgent: text('user_agent'),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  revokedAt: text('revoked_at'),
});
