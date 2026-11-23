import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { DB_FILENAME } from '../db/index.js';
import { backupDb, checkDb } from '../ops/backup.js';

/**
 * Writes a consistent snapshot of the live database and checks it. Used by
 * scripts/backup.sh (SPEC §10):
 *
 *   docker compose exec -T app node dist/cli/backup.js /data/backups/tracker.db
 */
async function main(argv = process.argv.slice(2)) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  const dest = positionals[0];
  if (!dest) throw new Error('Usage: backup.js <destination file>');
  const config = loadConfig();
  const source = path.join(config.DATA_DIR, DB_FILENAME);
  await backupDb(source, path.resolve(dest));
  const result = checkDb(path.resolve(dest));
  console.log(JSON.stringify(result));
  if (!result.ok) throw new Error(`Snapshot failed its check: ${result.integrity.join('; ')}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
