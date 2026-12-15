import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { openDb } from '../db/index.js';
import { photoDirFor } from '../journal/service.js';
import { pruneOrphanPhotos } from '../ops/prune-photos.js';

/**
 * Deletes photo files that no journal post uses any more (DECISIONS.md #95). Run once
 * after the deploy that removed workout and diet; `--dry-run` only lists them.
 *
 *   docker compose exec app node dist/cli/prune-photos.js --dry-run
 */
function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { 'dry-run': { type: 'boolean' } } });
  const config = loadConfig();
  const db = openDb(config.DATA_DIR);
  const dryRun = values['dry-run'] === true;
  const result = pruneOrphanPhotos(db, photoDirFor(config), { dryRun });
  for (const f of result.removed) console.log(`${dryRun ? 'would remove' : 'removed'} ${f}`);
  console.log(
    `${result.removed.length} orphaned file(s) ${dryRun ? 'found' : 'removed'}; ${result.kept} kept.`,
  );
  db.$client.close();
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
