# CLAUDE.md – repo guide

Personal tracker PWA (workouts, skincare, diet, metrics). Single user. **`SPEC.md` is the source
of truth.** Never change a spec decision without Puneet's approval.

## Start of every session

1. Read `SPEC.md`, `PROGRESS.md` and `DECISIONS.md` before changing anything.
2. Follow the working rules in SPEC.md ("Working rules for Claude Code"). In short:
   - every commit that changes code, config, schema or docs adds a `PROGRESS.md` change-log
     entry **in the same commit**;
   - update **Current status**, milestone and acceptance-test tables when they change;
   - never rewrite or delete past entries; corrections are new entries;
   - record choices the spec doesn't make as numbered entries in `DECISIONS.md`;
   - questions go under **Questions for Puneet**; ask before hard-to-undo choices;
   - commit messages start with the milestone (`M1: passkey sign-in`);
   - dates are ISO with time zone (`2026-12-02 14:30 IST`);
   - never commit secrets or `.env` contents.

## Layout

| Path               | What                                                                |
| ------------------ | ------------------------------------------------------------------- |
| `apps/web`         | React + Vite PWA (Tailwind, React Router, TanStack Query)           |
| `apps/server`      | Fastify API; serves the built PWA; SQLite via Drizzle               |
| `packages/shared`  | zod schemas, types and pure logic (scheduling, prefill, matching …) |
| `scripts`          | seed, deploy, backup, restore and monitor scripts                   |
| `docs/import`      | Guides for preparing import files (skincare product library CSV)    |
| `docs/COMMANDS.md` | Puneet's copy-paste command cheat sheet (PC, VPS, iPhone)           |
| `deploy`           | `Dockerfile`, compose, `SETUP.md`, `WORKFLOW.md`, `crontab.example` |

Pure rules (SPEC §5) go in `packages/shared` as unit-tested functions. Web and server import
`@replan/shared`; in dev, tests and Vite it resolves to the TypeScript source through the
`source` export condition, and in production Node it uses the compiled `dist`.

## Commands (repo root)

| Command                     | Does                                                             |
| --------------------------- | ---------------------------------------------------------------- |
| `pnpm install`              | Install (Node ≥ 22.12, pnpm via `corepack enable`)               |
| `pnpm dev`                  | Vite on :5173 (proxies `/api`) + API on 127.0.0.1:8080           |
| `pnpm build`                | Build shared, web and server                                     |
| `pnpm start`                | Run the built server (serves `apps/web/dist`)                    |
| `pnpm lint` / `pnpm format` | ESLint / Prettier                                                |
| `pnpm typecheck`            | `tsc --noEmit` in every package                                  |
| `pnpm test`                 | Vitest for all packages                                          |
| `pnpm test:e2e`             | Build, then Playwright (iPhone 15 viewport, Chromium)            |
| `pnpm check`                | lint + format check + typecheck + unit tests                     |
| `pnpm db:generate`          | Generate a Drizzle migration from `apps/server/src/db/schema.ts` |
| `pnpm seed:exercises`       | Seed exercises from free-exercise-db (pinned); `--file <json>`   |

Playwright is pinned to the version whose Chromium is preinstalled in Claude Code cloud
sessions. Elsewhere run `pnpm --filter @replan/web exec playwright install chromium` once.

## Database and migrations

- SQLite file `$DATA_DIR/tracker.db`, WAL mode, foreign keys on.
- Schema in `apps/server/src/db/schema.ts`. After changing it run `pnpm db:generate --name <what>`
  (no `--` before the flag) and commit the SQL and `drizzle/meta` files. Never edit an applied
  migration.
- Migrations run automatically when the server starts (`openDb`).

## Auth (M1, SPEC §10)

- Code: `apps/server/src/auth/` (routes, guard, sessions), shared shapes and pure helpers in
  `packages/shared/src/auth.ts`, screens in `apps/web/src/pages/auth/` and `pages/Devices.tsx`.
- **Every `/api` route needs a session by default.** Mark a route public with
  `{ config: { auth: 'public' } }`, or `auth: 'recovery'` if a recovery-code session may call it.
  Unknown `/api` paths return 404. Writes with a foreign `Origin` header get 403.
- First run: with no passkey, the server logs a one-time setup token at warn level on every start
  (`docker compose logs app | grep "setup token"`). Open `$ORIGIN/setup`, enter it, create the
  passkey, save the 10 recovery codes.
- WebAuthn needs a host name, not an IP: in dev open `http://localhost:5173`, not `127.0.0.1`.
  `pnpm start` on its own serves `:8080`, so set `ORIGIN=http://localhost:8080` for that.
- Unit tests fake the WebAuthn verifiers (`AppDeps.webauthn`); e2e tests use Chromium's virtual
  authenticator. The `setup` Playwright project registers the passkey and saves it, the session
  and the codes in `apps/web/e2e/.auth/` (git-ignored) for the other tests.
- Events: `writeEvent()` in `apps/server/src/events.ts` appends to `events` (SPEC §3).

## Data and library (M2)

- Every SPEC §3 table exists (`apps/server/src/db/schema.ts`, migration `0002_data_model`).
  Later milestones add behaviour, not tables; a new column still needs a migration.
- **Every write writes an event in the same transaction** (`writeEvent(tx, …)`), with `tz` from
  `requestTz(req, …)`. Event types beyond the spec's minimum list are in DECISIONS.md #15, #32.
- Library logic: `apps/server/src/library/service.ts` (create, edit, archive, merge, seed),
  routes in `library/routes.ts`, pure helpers (`normalizeName`, tags, search, seed mapping) in
  `packages/shared/src/library.ts` and `seed.ts`. Item names and aliases are unique per kind
  after `normalizeName`. Merged items keep their row with `merged_into_id`; resolve references
  with `resolveMerged`.
- Seed: `pnpm seed:exercises` (dev) or `docker compose exec app node dist/cli/seed-exercises.js`
  (production). It downloads `dist/exercises.json` at the commit in
  `apps/server/src/library/seed-source.ts` and checks its SHA-256. Re-running is safe; fields the
  user edited (`data.edited_fields`) are never overwritten. In a cloud session the download needs
  `NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt`.
- Validation errors are `400 { error: 'bad_request', issues: [{ path, message }] }`.

## Blocks and imports (M3)

- Definition schema and pure helpers: `packages/shared/src/block.ts` (`validateDefinition`,
  `eachSlot`, `mapDefaults`, `keyFromName`, `endDateFor`, `localDate`); name matching in
  `matching.ts`; CSV in `csv.ts`.
- Stored definitions hold library item IDs as slot defaults; import and export files hold names
  (DECISIONS.md #36). `validateStoredDefinition` checks the IDs and resolves merged items.
- Server: `apps/server/src/blocks/service.ts` (create, revise, activate, queue, archive, re-run,
  export, `runTransitions`), `imports/service.ts` (block preview/confirm/reject, library CSV),
  routes in `blocks/routes.ts`. `runTransitions` (auto-archive, queued activation) runs on every
  block read and write until M5 adds the nightly job.
- Today's local date for block rules comes from `todayFor` (settings `day_end_hour`, default 3,
  in `apps/server/src/settings.ts`).
- Screens: `apps/web/src/pages/blocks/` (list, detail, builder) and `pages/ImportPage.tsx`; API
  calls in `lib/blocks.ts`. Builder copy actions (duplicate, copy a session or day to other
  days) and tag suggestions are pure helpers in `lib/builder.ts` (DECISIONS.md #93).
- API tests use `signedInApp()` from `apps/server/src/test-helpers.ts`. The e2e file
  `m3-blocks.spec.ts` is named to run after `library.spec.ts`, which counts library items in
  the shared database.

## Today and logging (M4)

- Pure rules in `packages/shared/src/logging.ts`: payload schema and checks, `planForDate`,
  `currentLogs` (latest unsuperseded version per slot), `prefillFor`, `rankAlternatives`,
  `workoutCounts`.
- Server: `apps/server/src/logs/service.ts` (`todayView`, `ensurePlans`, `createLog`,
  `deleteLog`, `swapOptions`, `prefillMany`), routes in `logs/routes.ts`. Logs are never
  updated: an edit or a removal is a new version (`supersedes_id`, `deleted`).
- Web: every write goes through the Dexie outbox (`apps/web/src/lib/offline.ts`, `saveLog` in
  `lib/today.ts`) and shows on Today before it syncs. `startSync()` runs in `Layout`. Web unit
  tests get IndexedDB from `fake-indexeddb`.
- E2E specs share one database and run in file-name order; `m4-today.spec.ts` archives active
  blocks before building its own.

## Time rules (M5)

- Pure rules in `packages/shared/src/timerules.ts` (`isPaused`, `datesToClose`, `writeKind`,
  `isLocked`, `adherenceCounts`, `swapPromptCount`, pause and prompt schemas).
- Server: `apps/server/src/timerules/service.ts` (`closeDays`, `runDailyJobs`, pause, resume,
  pause all, `checkSwapPrompt`, `answerPrompt`); `apps/server/src/jobs.ts` runs the daily jobs
  every 15 minutes. Day plans live in `logs/plans.ts`. State the jobs keep (how far days are
  closed) goes in settings keys `state.*` (`getState` / `setState`).
- `closeDays` runs on every Today read, so API tests that count `slot_logs` should read Today
  first. Late logs are stored as `late_logged`; a new log on a slot supersedes its current log.
- Web: missed and paused rows are gaps (`isGap` in `lib/today.ts`); a log on one passes it as
  `target.replaces`. Pause and prompt calls go straight to the API (need a connection).
- E2E `m5-time.spec.ts` runs after `m4-today.spec.ts` and archives active blocks first.

## Journal, photos and metrics (M6)

- Shared: `packages/shared/src/journal.ts` (post, photo and timeline schemas, `postRange`,
  `roundCoord`) and `metrics.ts` (metric and entry schemas, `entryValueIssues`,
  `currentEntries`, `formatMetricValue`).
- Server: `apps/server/src/journal/` (posts, photo upload with sharp, routes for journal,
  photos, timeline and metrics), `metrics/service.ts`, `timeline/service.ts`. Photo files go
  in `AppDeps.photoDir` (default `DATA_DIR/photos`, a temp folder for `:memory:`); tests get a
  temp folder from `signedInApp()` (`t.photoDir`) and send raw bodies with `t.send()`.
- Web: `lib/journal.ts` (`preparePhoto` reads EXIF with exifr before resizing, `savePost`, the
  upload queue started in `Layout`), `lib/metrics.ts`; screens `pages/Timeline.tsx`,
  `pages/journal/Composer.tsx`, `pages/metrics/`. Outbox entries have a `kind`; filter with
  `isLogEntry` where only logs matter.
- E2E `m6-journal.spec.ts` uses the skincare block `m5-time.spec.ts` leaves active.

## Replan (M7)

- Shared: `packages/shared/src/replan.ts` (AI response schema, `parseAiReply`,
  `validateChanges`, `checkMoveTarget`, `validateEstimates`, `applyChanges`, `costGbp`,
  `monthOf`, `nextLock`, API schemas). Plan sessions and slots may carry `moved_from`.
- Server: `apps/server/src/replan/` — `ai.ts` (`ReplanAi` interface, `anthropicAi`, `mockAi`
  for unit tests, `devMockAi` for `AI_MOCK=1`), `prompt.ts` (system prompt), `payload.ts`
  (`ItemIndex`, payload builder, photo resize), `service.ts` (pending, start, run, retry,
  read, decide), `routes.ts`. The AI call runs after the 202 is sent; API tests poll
  `GET /api/replan/:id` until the status leaves `received`.
- Inject the AI in tests with `signedInApp(start, { replanAi: mockAi([...]) })`; extra env
  (such as `AI_MONTHLY_CAP_GBP`) goes in `env`. Without an AI, Replan answers 503.
- Replan day plans (`source = replan`) are written with `writeReplanPlan` in `logs/plans.ts`.
  Revisions with reason `replan` only record a proposal and never generate plans
  (DECISIONS.md #71).
- Price table and default model are in `config.ts` (`AI_PRICES_GBP`, `DEFAULT_AI_MODEL`).
- Web: `lib/replan.ts`, `pages/replan/ReplanButton.tsx` (on Today), `ReplanReview.tsx`
  (`/replan/:id`). E2E `m7-replan.spec.ts` runs after `m6-journal.spec.ts` and uses its
  skincare block; the e2e server sets `AI_MOCK=1`.

## Analysis and export (M8)

- Pure view functions in `packages/shared/src/analysis.ts` (all over `ALog`, the current log
  versions); `toCsv` in `csv.ts`.
- Server: `apps/server/src/analysis/service.ts` (`analysis`, `exerciseHistoryView`,
  `compareBlocks`) and `routes.ts`, which also registers the export routes;
  `apps/server/src/export/service.ts` builds the ZIP with `fflate` into `AppDeps.exportDir`
  (default `DATA_DIR/exports`; tests use a folder inside `t.photoDir`). Exports are read once
  and deleted. Auth tables are never exported (DECISIONS.md #83).
- Web: `pages/analysis/Analysis.tsx` (filters and view picker in the URL query),
  `pages/analysis/Views.tsx`, charts in `components/charts.tsx` (colours from CSS variables
  `--series-1`, `--series-2`, `--chart-band` in `index.css`), `pages/ExportPage.tsx`, API calls
  in `lib/analysis.ts`.
- E2E `m8-analysis.spec.ts` runs after the M4–M7 specs and reads what they logged.

## Settings, push and ops (M9)

- Shared: `packages/shared/src/settings.ts` (`userSettingsSchema`, `DEFAULT_SETTINGS`, push
  schemas, `wallClock`, `isDue`, `isMetricDue`, `sessionMatches`).
- Server: `settings.ts` (`getSetting` for every user setting, `updateSettings`), `push/service.ts`
  (VAPID keys, subscriptions, `sendToAll`, `runReminders`) and `push/routes.ts`
  (`/api/settings`, `/api/push/*`). `jobs.ts` runs reminders every minute. Push state lives in
  `settings` under `push.*`, which the export leaves out. Tests inject a fake with
  `signedInApp(start, { pushSender })`.
- Web: `pages/Settings.tsx` (`/more/settings`), `lib/settings.ts`; push handlers in
  `apps/web/public/push-sw.js`, imported into the generated service worker.
- Ops: `apps/server/src/ops/backup.ts` with the CLIs `dist/cli/backup.js` and
  `dist/cli/check-db.js`; host scripts `scripts/backup.sh`, `restore.sh`, `monitor.sh`
  (shared `lib.sh`); `deploy/crontab.example`; the full server guide is `deploy/SETUP.md`.

## Configuration

Server environment variables are listed in `.env.example` and validated in
`apps/server/src/config.ts`. Production refuses to start without `ORIGIN` and a `SESSION_SECRET`
of at least 32 characters; `RP_ID` defaults to the hostname of `ORIGIN`. `SETUP_TOKEN` (fixed
setup token) is for development and tests only and is refused in production. `HOST` defaults to `127.0.0.1`; the Docker image sets `0.0.0.0`
and compose publishes the port on the host's loopback only.

## Deploy (details in `deploy/SETUP.md`, workflow in `deploy/WORKFLOW.md`, commands in `docs/COMMANDS.md`)

Changes reach the VPS only through GitHub: PR → merge to `main` → the server pulls (its
deploy key is read-only; never commit on the server). Puneet also has a clone on his Windows
PC (`G:\Claude Code\rePlan`, GitHub Desktop) and reaches the server over SSH as `anahem`.
This thread-side Claude can't reach the server: anything to run there is written as
copy-paste commands, and the results he sends back go in `PROGRESS.md`.

```sh
ssh -t anahem@tracker /srv/tracker/scripts/deploy.sh   # from the PC: the whole deploy
```

`scripts/deploy.sh` (DECISIONS.md #91): refuses concurrent runs, a branch other than `main`,
edited tracked files and a `~/.docker` the user doesn't own; `git pull --ff-only`; builds
while the old app serves; snapshots the DB to
`data/backups/pre-deploy-<commit>.db`; restarts; waits for healthy on the new commit (from
`/api/health`'s version); prints the `PROGRESS.md` Deployments row. `--check` only checks,
`--rebuild` forces. Log every deployment in `PROGRESS.md`.

First install (done 2026-11-30):

```sh
cd /srv/tracker
cp .env.example .env               # fill in; never commit
mkdir -p data && sudo chown 1000:1000 data   # container runs as uid 1000
docker compose up -d --build       # root compose.yaml includes deploy/docker-compose.yml
```

Backups: `scripts/backup.sh` nightly to an encrypted rclone remote (`BACKUP_REMOTE`),
`scripts/restore.sh` monthly test (failures ping `/fail`), cron from `deploy/crontab.example`
(SETUP steps 14–15). Shell scripts keep LF endings (`.gitattributes`).
HTTPS is published on the tailnet with
`tailscale serve --bg --https=443 http://127.0.0.1:8080` (never Funnel).
