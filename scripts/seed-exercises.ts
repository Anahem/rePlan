// Seeds the exercise library from free-exercise-db (SPEC §11).
// Run from the repo root: `pnpm seed:exercises [--file exercises.json]`.
// The logic lives in apps/server/src/cli/seed-exercises.ts so the Docker image can run
// the compiled copy: `docker compose exec app node dist/cli/seed-exercises.js`.
import { runSeed } from '../apps/server/src/cli/seed-exercises.ts';

runSeed().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
