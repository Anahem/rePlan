import { sql } from 'drizzle-orm';
import type {
  ExerciseData,
  LibraryKind,
  LibrarySource,
  ProductData,
  StapleData,
} from '@replan/shared';
import {
  blob,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// Every table in SPEC §3. M0 created `settings`, M1 the auth tables and `events`
// (DECISIONS.md #15), M2 the rest (DECISIONS.md #27). IDs are ULIDs; timestamps are
// UTC ISO-8601 text; local dates are `YYYY-MM-DD`. JSON columns are text, and the
// JSON itself carries `schema_version`. Nothing is hard-deleted.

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

// ---------------------------------------------------------------------------
// M2: library, blocks, plans, logs, journal, metrics, Replan, imports (SPEC §3)

const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>();

/** Exercises, skincare products and diet staples. */
export const libraryItems = sqliteTable(
  'library_items',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<LibraryKind>().notNull(),
    name: text('name').notNull(),
    aliases: json<string[]>('aliases')
      .notNull()
      .default(sql`'[]'`),
    /** Lowercase, hyphenated. */
    tags: json<string[]>('tags')
      .notNull()
      .default(sql`'[]'`),
    source: text('source').$type<LibrarySource>().notNull(),
    archivedAt: text('archived_at'),
    mergedIntoId: text('merged_into_id').references((): AnySQLiteColumn => libraryItems.id),
    data: json<ExerciseData | ProductData | StapleData>('data').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  // Seeded exercises are found by `data.seed_id` (SPEC §11); the seed keeps it unique.
  (t) => [index('library_items_kind_idx').on(t.kind, t.archivedAt)],
);

/** Block header. */
export const blocks = sqliteTable(
  'blocks',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ['workout', 'skincare', 'diet'] }).notNull(),
    name: text('name').notNull(),
    purposeTag: text('purpose_tag'),
    status: text('status', { enum: ['draft', 'active', 'archived'] }).notNull(),
    startDate: text('start_date'),
    /** Null = until disabled. */
    endDate: text('end_date'),
    queuedAfterBlockId: text('queued_after_block_id').references((): AnySQLiteColumn => blocks.id),
    originBlockId: text('origin_block_id').references((): AnySQLiteColumn => blocks.id),
    /** Late logs are refused up to and including this local date (SPEC §5.5). */
    lockThrough: text('lock_through'),
    createdAt: text('created_at').notNull(),
    activatedAt: text('activated_at'),
    archivedAt: text('archived_at'),
  },
  (t) => [index('blocks_kind_status_idx').on(t.kind, t.status)],
);

/** Immutable block definitions. */
export const blockRevisions = sqliteTable(
  'block_revisions',
  {
    id: text('id').primaryKey(),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    version: integer('version').notNull(),
    effectiveFrom: text('effective_from').notNull(),
    reason: text('reason', {
      enum: ['build', 'import', 'rerun', 'edit', 'default_change', 'replan'],
    }).notNull(),
    definition: json<Record<string, unknown>>('definition').notNull(),
    /** Reason `replan`: the proposal it records (SPEC §7). */
    replanProposalId: text('replan_proposal_id').references(
      (): AnySQLiteColumn => replanProposals.id,
    ),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('block_revisions_block_version_idx').on(t.blockId, t.version)],
);

export const blockPauses = sqliteTable(
  'block_pauses',
  {
    id: text('id').primaryKey(),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    startDate: text('start_date').notNull(),
    /** Null while ongoing. */
    endDate: text('end_date'),
    reason: text('reason'),
    extendEnd: integer('extend_end', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('block_pauses_block_idx').on(t.blockId)],
);

/** Concrete plan per block per date. */
export const dayPlans = sqliteTable(
  'day_plans',
  {
    id: text('id').primaryKey(),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    date: text('date').notNull(),
    revisionId: text('revision_id')
      .notNull()
      .references(() => blockRevisions.id),
    plan: json<Record<string, unknown>>('plan').notNull(),
    source: text('source', { enum: ['generated', 'replan'] }).notNull(),
    replanProposalId: text('replan_proposal_id').references(
      (): AnySQLiteColumn => replanProposals.id,
    ),
    supersededById: text('superseded_by_id').references((): AnySQLiteColumn => dayPlans.id),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('day_plans_block_date_idx').on(t.blockId, t.date)],
);

/** What happened per slot per day (versioned: SPEC §3). */
export const slotLogs = sqliteTable(
  'slot_logs',
  {
    id: text('id').primaryKey(),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    date: text('date').notNull(),
    sessionKey: text('session_key').notNull(),
    /** Null for extra sessions. */
    slotKey: text('slot_key'),
    extraSessionName: text('extra_session_name'),
    plannedItemId: text('planned_item_id').references(() => libraryItems.id),
    actualItemId: text('actual_item_id').references(() => libraryItems.id),
    status: text('status', {
      enum: ['done', 'swapped', 'missed', 'late_logged', 'skipped_intentional', 'paused'],
    }).notNull(),
    detailLevel: text('detail_level', { enum: ['full', 'sets_only'] })
      .notNull()
      .default('full'),
    payload: json<Record<string, unknown>>('payload').notNull(),
    valueSource: text('value_source', { enum: ['manual', 'ai_estimate', 'food_db'] })
      .notNull()
      .default('manual'),
    aiEstimate: json<Record<string, unknown>>('ai_estimate'),
    loggedAt: text('logged_at').notNull(),
    tz: text('tz').notNull(),
    version: integer('version').notNull().default(1),
    supersedesId: text('supersedes_id').references((): AnySQLiteColumn => slotLogs.id),
    deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    index('slot_logs_block_date_idx').on(t.blockId, t.date),
    index('slot_logs_actual_item_idx').on(t.actualItemId, t.loggedAt),
    index('slot_logs_supersedes_idx').on(t.supersedesId),
  ],
);

export const journalPosts = sqliteTable(
  'journal_posts',
  {
    id: text('id').primaryKey(),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    date: text('date').notNull(),
    text: text('text'),
    createdAt: text('created_at').notNull(),
    tz: text('tz').notNull(),
  },
  (t) => [index('journal_posts_block_date_idx').on(t.blockId, t.date)],
);

export const photos = sqliteTable(
  'photos',
  {
    id: text('id').primaryKey(),
    postId: text('post_id')
      .notNull()
      .references(() => journalPosts.id),
    path: text('path').notNull(),
    thumbPath: text('thumb_path'),
    width: integer('width'),
    height: integer('height'),
    bytes: integer('bytes'),
    takenAt: text('taken_at'),
    latRounded: real('lat_rounded'),
    lngRounded: real('lng_rounded'),
    meta: json<Record<string, unknown>>('meta'),
    uploadStatus: text('upload_status', { enum: ['pending', 'uploaded', 'failed'] })
      .notNull()
      .default('pending'),
    createdAt: text('created_at').notNull(),
    /** Photos are archived, never deleted (SPEC §8). */
    archivedAt: text('archived_at'),
  },
  (t) => [index('photos_post_idx').on(t.postId)],
);

export const metricDefinitions = sqliteTable('metric_definitions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  unit: text('unit'),
  valueKind: text('value_kind', { enum: ['number', 'scale', 'text'] }).notNull(),
  scaleMin: real('scale_min'),
  scaleMax: real('scale_max'),
  reminder: json<Record<string, unknown>>('reminder'),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull(),
});

/** Metric values (versioned: SPEC §3). */
export const metricEntries = sqliteTable(
  'metric_entries',
  {
    id: text('id').primaryKey(),
    metricId: text('metric_id')
      .notNull()
      .references(() => metricDefinitions.id),
    valueNum: real('value_num'),
    valueText: text('value_text'),
    note: text('note'),
    loggedAt: text('logged_at').notNull(),
    tz: text('tz').notNull(),
    valueSource: text('value_source', { enum: ['manual', 'ai_estimate', 'food_db'] })
      .notNull()
      .default('manual'),
    version: integer('version').notNull().default(1),
    supersedesId: text('supersedes_id').references((): AnySQLiteColumn => metricEntries.id),
    deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('metric_entries_metric_idx').on(t.metricId, t.loggedAt)],
);

/** One per Replan press. */
export const replanRequests = sqliteTable(
  'replan_requests',
  {
    id: text('id').primaryKey(),
    sentAt: text('sent_at').notNull(),
    status: text('status', { enum: ['sending', 'received', 'failed', 'completed'] }).notNull(),
    /** block_id → local date. */
    lockThrough: json<Record<string, string>>('lock_through').notNull(),
    requestPayload: json<Record<string, unknown>>('request_payload'),
    model: text('model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costGbp: real('cost_gbp'),
    /** Why the request failed (SPEC §7 step 4). */
    error: text('error'),
  },
  (t) => [index('replan_requests_sent_idx').on(t.sentAt)],
);

/** One per affected block. */
export const replanProposals = sqliteTable(
  'replan_proposals',
  {
    id: text('id').primaryKey(),
    requestId: text('request_id')
      .notNull()
      .references(() => replanRequests.id),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    summary: text('summary'),
    changes: json<unknown[]>('changes').notNull(),
    aiRaw: text('ai_raw'),
    validationErrors: json<unknown[]>('validation_errors')
      .notNull()
      .default(sql`'[]'`),
    status: text('status', { enum: ['pending', 'accepted', 'edited', 'rejected'] }).notNull(),
    decision: json<Record<string, unknown>>('decision'),
    decidedAt: text('decided_at'),
  },
  (t) => [index('replan_proposals_request_idx').on(t.requestId)],
);

/** Default-change prompts (SPEC §5.9). */
export const swapPrompts = sqliteTable(
  'swap_prompts',
  {
    id: text('id').primaryKey(),
    blockId: text('block_id')
      .notNull()
      .references(() => blocks.id),
    sessionKey: text('session_key').notNull(),
    slotKey: text('slot_key').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => libraryItems.id),
    trigger: text('trigger', { enum: ['total', 'consecutive'] }).notNull(),
    count: integer('count').notNull(),
    response: text('response', { enum: ['yes', 'not_now', 'never'] }),
    respondedAt: text('responded_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('swap_prompts_slot_idx').on(t.blockId, t.sessionKey, t.slotKey)],
);

/** Import attempts. */
export const imports = sqliteTable('imports', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['block', 'library_csv'] }).notNull(),
  raw: text('raw').notNull(),
  preview: json<Record<string, unknown>>('preview'),
  mapping: json<Record<string, unknown>>('mapping'),
  status: text('status', { enum: ['previewed', 'imported', 'rejected'] }).notNull(),
  createdAt: text('created_at').notNull(),
});
