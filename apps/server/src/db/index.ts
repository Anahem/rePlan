import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

/** A database transaction (nested `.transaction()` calls become savepoints). */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The database or an open transaction: service functions accept either. */
export type Conn = Db | Tx;

/** apps/server/drizzle, both from src/ (dev, tests) and dist/ (production). */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../drizzle', import.meta.url));

export const DB_FILENAME = 'tracker.db';

/**
 * Opens the SQLite file in `dataDir` (or in memory for ":memory:"), enables WAL and
 * foreign keys, and applies pending migrations (with foreign keys off, then checked).
 * Tests pass `migrationsFolder` to stop at an older schema.
 */
export function openDb(dataDir: string, migrationsFolder = MIGRATIONS_DIR): Db {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    file = path.join(dataDir, DB_FILENAME);
  }
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');
  const db = drizzle(sqlite, { schema });
  // Foreign keys stay off while migrations rebuild tables (SQLite cannot drop a
  // referenced column in place), then every reference is checked (DECISIONS.md #94).
  sqlite.pragma('foreign_keys = OFF');
  migrate(db, { migrationsFolder });
  const broken = sqlite.pragma('foreign_key_check') as unknown[];
  if (broken.length > 0) {
    throw new Error(`Migration left ${broken.length} broken foreign key reference(s)`);
  }
  sqlite.pragma('foreign_keys = ON');
  return db;
}
