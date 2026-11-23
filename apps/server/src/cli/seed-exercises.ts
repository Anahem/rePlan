import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { mapSeedExercise, seedFileSchema } from '@replan/shared';
import { loadConfig } from '../config.js';
import { openDb } from '../db/index.js';
import { seedExercises, type SeedResult } from '../library/service.js';
import { SEED_COMMIT, SEED_REPO, SEED_SHA256, SEED_URL } from '../library/seed-source.js';

/**
 * Seeds the exercise library from free-exercise-db at a pinned commit (SPEC §11).
 * Safe to re-run: items are keyed by the dataset id and user edits are kept.
 *
 *   pnpm seed:exercises                      # dev, downloads the pinned file
 *   pnpm seed:exercises --file exercises.json
 *   docker compose exec app node dist/cli/seed-exercises.js
 */
export async function runSeed(argv: string[] = process.argv.slice(2)): Promise<SeedResult> {
  const { values } = parseArgs({
    args: argv,
    options: { file: { type: 'string' }, 'skip-checksum': { type: 'boolean', default: false } },
  });

  let raw: Buffer;
  if (values.file) {
    // pnpm runs scripts inside apps/server; resolve the path from where it was typed.
    raw = fs.readFileSync(path.resolve(process.env.INIT_CWD ?? process.cwd(), values.file));
  } else {
    console.log(`Downloading ${SEED_URL}`);
    const res = await fetch(SEED_URL);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    raw = Buffer.from(await res.arrayBuffer());
  }
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  if (sha !== SEED_SHA256 && !values['skip-checksum']) {
    throw new Error(
      `exercises.json checksum ${sha} does not match the pinned file (${SEED_SHA256}). ` +
        'Use --skip-checksum only for a file you have checked.',
    );
  }

  const exercises = seedFileSchema.parse(JSON.parse(raw.toString('utf8'))).map(mapSeedExercise);
  const config = loadConfig();
  const db = openDb(config.DATA_DIR);
  try {
    const result = seedExercises(db, exercises, {
      tz: config.DEFAULT_TZ,
      now: new Date(),
      sourceRef: `${SEED_REPO}@${SEED_COMMIT}`,
    });
    console.log(
      `Seeded ${exercises.length} exercises: ${result.created} new, ${result.updated} updated, ` +
        `${result.unchanged} unchanged, ${result.linked} linked to your own items, ` +
        `${result.skipped} skipped (merged).`,
    );
    return result;
  } finally {
    db.$client.close();
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  runSeed().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
