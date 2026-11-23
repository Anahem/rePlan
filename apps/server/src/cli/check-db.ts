import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkDb } from '../ops/backup.js';

/**
 * Checks a restored database file read-only: `PRAGMA integrity_check`, applied
 * migrations and row counts. Used by scripts/restore.sh (SPEC §10). Exits 1 when
 * the file is damaged.
 *
 *   node dist/cli/check-db.js /restore/tracker.db
 */
function main(argv = process.argv.slice(2)) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  const file = positionals[0];
  if (!file) throw new Error('Usage: check-db.js <database file>');
  const result = checkDb(path.resolve(file));
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
