import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/** Tables whose row counts a backup check reports (the main ones, not all). */
const COUNTED = [
  'library_items',
  'blocks',
  'block_revisions',
  'day_plans',
  'slot_logs',
  'journal_posts',
  'photos',
  'metric_entries',
  'replan_requests',
  'events',
] as const;

export interface CheckResult {
  ok: boolean;
  /** `PRAGMA integrity_check` output: `['ok']` when the file is sound. */
  integrity: string[];
  /** Applied migrations (Drizzle's journal). */
  migrations: number;
  counts: Record<string, number>;
  /** Newest event time, a quick sense of how fresh the copy is. */
  lastEventAt: string | null;
}

/**
 * A consistent copy of a live SQLite file (SPEC §10: `sqlite3 .backup`), made
 * with SQLite's online backup API, so the app can keep writing meanwhile.
 */
export async function backupDb(source: string, dest: string): Promise<void> {
  if (!fs.existsSync(source)) throw new Error(`No database at ${source}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  fs.rmSync(tmp, { force: true });
  const db = new Database(source, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    await db.backup(tmp);
  } finally {
    db.close();
  }
  fs.renameSync(tmp, dest);
}

/** Opens a copy read-only and checks it (SPEC §10: restore test). */
export function checkDb(file: string): CheckResult {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = (db.pragma('integrity_check') as { integrity_check: string }[]).map(
      (r) => r.integrity_check,
    );
    const has = (t: string) =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const counts: Record<string, number> = {};
    for (const t of COUNTED) {
      if (has(t))
        counts[t] = (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n;
    }
    const migrations = has('__drizzle_migrations')
      ? (db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n
      : 0;
    const lastEventAt = has('events')
      ? ((db.prepare('SELECT MAX(at) AS at FROM events').get() as { at: string | null }).at ?? null)
      : null;
    const ok = integrity.length === 1 && integrity[0] === 'ok' && migrations > 0;
    return { ok, integrity, migrations, counts, lastEventAt };
  } finally {
    db.close();
  }
}
