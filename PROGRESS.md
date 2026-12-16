# Progress

## Current status

- Milestone: M10 – Tracker overhaul, done and deployed (PRs 19 and 20; `8216e3c`,
  2026-12-16 17:21 IST)
- Last updated: 2026-12-16 17:45 IST
- Done this session: fixed the old app copy showing "Cannot reach the server." after the
  deploy: the app reloads itself when an update takes over, and schema errors say the app is
  out of date (DECISIONS.md #99). Needs merge and deploy.
- Next step: Puneet uses the supplements and cycle blocks for real; real-use checklist
  (SETUP step 17) still open.
- Blockers: none; backups are still not set up.

## Questions for Puneet

- [x] Rename the GitHub repository and the server folder? **No** (Puneet, 2026-12-16 03:54 IST).
      Later the same night: don't rename the app either (DECISIONS.md #97).
- [x] Keep the AM/PM skincare reminders? **No**: all reminders and push notifications are
      removed for now (Puneet, 2026-12-16 03:55 IST; DECISIONS.md #96).
- [ ] Backups (step 14) and the backup and restore-test cron jobs (step 15) are still to do.
      Which storage: Backblaze B2 (the worked example), another S3-compatible bucket, or the
      PC over Tailscale?
- [ ] Remove the passwordless sudo rule (step 18) once backups and cron work.
- [x] ~~Replan needs an Anthropic API key~~ (Replan removed, DECISIONS.md #94).

## Milestones

| #   | Milestone           | Status                             | Completed  |
| --- | ------------------- | ---------------------------------- | ---------- |
| M0  | Scaffold            | done                               | 2026-11-23 |
| M1  | Auth                | done                               | 2026-11-23 |
| M2  | Data and library    | done                               | 2026-11-23 |
| M3  | Blocks              | done                               | 2026-11-23 |
| M4  | Today and logging   | done                               | 2026-11-23 |
| M5  | Time rules          | done                               | 2026-11-24 |
| M6  | Journal and metrics | done                               | 2026-11-24 |
| M7  | Replan              | removed 2026-12-16 (DECISIONS #94) | 2026-11-24 |
| M8  | Analysis and export | done                               | 2026-11-24 |
| M9  | Ops and polish      | deployed; real-use checklist left  |            |
| M10 | Tracker overhaul    | done, deployed                     | 2026-12-16 |

## Acceptance tests

| #   | Test                                                                                     | Status  |
| --- | ---------------------------------------------------------------------------------------- | ------- |
| 1   | Import rejects dosage fields with field path                                             | passing |
| 2   | Import name matching suggests, saves alias, re-import matches                            | passing |
| 3   | Second active block of a kind refused unless archived or queued                          | passing |
| 4   | Log at 01:30 with day_end_hour 3 belongs to previous date                                | passing |
| 5   | Unlogged slot becomes missed; inside pause becomes paused, excluded from adherence       | passing |
| 6   | Removed with workouts (prefill), DECISIONS.md #95                                        | removed |
| 7   | Removed with workouts (sets, volume, PRs), DECISIONS.md #95                              | removed |
| 8   | Three total swaps (total mode) trigger prompt; Yes creates revision effective tomorrow   | passing |
| 9   | Three consecutive skincare swaps trigger prompt; original resets count                   | passing |
| 10  | Removed with Replan, DECISIONS.md #94                                                    | removed |
| 11  | Removed with Replan, DECISIONS.md #94                                                    | removed |
| 12  | Removed with Replan, DECISIONS.md #94                                                    | removed |
| 13  | Uploaded photo stripped of metadata; coordinates rounded to 2 dp                         | passing |
| 14  | Journal post on archived block accepted inside range, refused outside                    | passing |
| 15  | Offline logging syncs once online with no duplicates                                     | passing |
| 16  | Export ZIP opens in Excel, correct dates (sets.csv removed)                              | passing |
| 17  | Removed with Replan, DECISIONS.md #94                                                    | removed |
| 18  | App unreachable from outside the tailnet                                                 | passing |
| 19  | Cycle dose 250 mg, 500 mg from week 2: right dose per day; export keeps both             | passing |
| 20  | Supplements and cycle share one library list, run alongside skincare, refuse other kinds | passing |
| 21  | Mark all done logs every open slot of a session, leaves logged slots alone               | passing |

## Known issues

- E2E tests run on Chromium with an iPhone profile, not WebKit (DECISIONS.md #7). The
  real-iPhone check is the checklist in `deploy/SETUP.md` step 17, still to be run.
- Push delivery to a real iPhone is untested until the server is up (unit tests use a fake
  sender; headless Chromium has no push service).
- Library CSV import does not enforce the API's tag and alias limits (30 tags of ≤ 40
  characters, 30 aliases of ≤ 120 characters); the library create and edit API does.

## Deployments

| Date                 | Commit    | Changes                                                                                                     | Migrations                                                                                   | Result                                          |
| -------------------- | --------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 2026-11-30 02:35 IST | `fe5fa16` | First deployment (M0–M9)                                                                                    | all, on first start                                                                          | healthy; health ok over the tailnet HTTPS name  |
| 2026-12-14 21:15 IST | `baa9e7c` | M9: one-command deploy script, backup and sudo steps, PC workflow                                           | none                                                                                         | healthy                                         |
| 2026-12-14 21:26 IST | `7a9ffaa` | M9: log deploy baa9e7c; deploy.sh `~/.docker` check (PR 16)                                                 | none                                                                                         | healthy                                         |
| 2026-12-16 17:21 IST | `8216e3c` | M10: overhaul (PRs 17–20): remove workout, diet, Replan, reminders; supplements and cycle blocks with doses | 0005_remove_replan, 0006_remove_workout_diet, 0007_remove_reminders, 0008_remove_ending_soon | healthy; prune-photos dry run: 0 orphaned files |

## Change log (newest first)

### 2026-12-16 17:45 IST – M10 Old app copy showed "Cannot reach the server."

- What: after the `8216e3c` deploy the iPhone PWA ran its cached JavaScript, which still
  called the removed `/api/replan/pending` and rejected the new `/api/today` shape, and
  showed "Cannot reach the server." The server was healthy (health ok, 9/9 migrations
  applied). Workaround until this is deployed: close the app fully and open it again.
  Fix: `main.tsx` reloads the page once when a new service worker takes control (not on
  first install); `errorText` in `lib/blocks.ts` says "out of date" for schema errors,
  "Cannot reach the server." only for network and HTTP errors, and "Something went wrong"
  otherwise (DECISIONS.md #99).
- Why: a healthy server must not look down, and an update should not need a manual restart.
- Tests: new `apps/web/src/lib/errors.test.ts` (schema error, network errors, other errors).
- Spec deviation: none.

### 2026-12-16 17:30 IST – M10 Overhaul deployed

- What: logged the `8216e3c` deployment (PRs 19 and 20, plus PRs 17 and 18 not deployed
  before), run by Puneet on the VPS with `scripts/deploy.sh` at 2026-12-16 11:51 GMT.
  Migrations 0005–0008 ran on start; health check ok on the new commit. The pre-deploy
  snapshot counted 890 library items, 3 blocks and 30 slot logs before the deletion
  migrations. `prune-photos --dry-run` found 0 orphaned files (no photos were stored), so
  the real run was skipped. Status, milestone M10 and Deployments updated.
- Why: working rule, every deployment is logged.
- Tests: none (docs only).
- Spec deviation: none.

### 2026-12-16 16:30 IST – M10 Supplements and cycle blocks with doses (overhaul PR 2)

- What:
  - Block kinds `supplements` and `cycle`; both use the new library kind `supplement` (one
    shared list); skincare keeps `product`.
  - Slots take `dose` (free text) and `dose_steps` (planned changes by week); day plans carry
    the dose for their date; Today and block detail show it; the builder has Dose and Dose
    changes fields (`parseDoseSteps` in `apps/web/src/lib/builder.ts`).
  - Today: **Mark all done** per session.
  - "Ending soon" banner and `block_end_reminder_days` removed; migration
    `0008_remove_ending_soon` deletes the stored setting.
  - Analysis: the Skincare view is now **Streaks & use** over every kind.
  - Swap-prompt settings per kind (new kinds default to 3 in a row).
  - Docs: SPEC.md (§1, glossary, §3, §4, §5.2, §6, §9, §12 tests 19–21), DECISIONS.md #98,
    CLAUDE.md, `docs/import/supplements-guide.md` (new), skincare guide and
    `docs/COMMANDS.md` (kind column).
- Why: Puneet's approved overhaul (2026-12-15) and his choice to drop the banner (2026-12-16).
- Tests: shared dose and kind tests, server tests for shared list, kind checks, side-by-side
  activation, dose per week and export; web test for dose lines; new e2e
  `m10-supplements.spec.ts`. 214 unit and API tests and 22 e2e tests passing.
- Spec deviation: none; spec changed with approval (DECISIONS.md #98).
- Commit: M10 commit on branch `claude/project-thread-rwa6ec`

### 2026-12-16 04:20 IST – M10 Remove reminders and push; keep the app's name

- What: reminders and Web Push removed (server `push/` module and reminder job, `web-push`,
  `push-sw.js`, Notifications and Reminder times in Settings, metric reminders); migration
  `0007_remove_reminders` deletes the notification and push settings and drops
  `metric_definitions.reminder`; `/api/settings` moved to `settings-routes.ts`. The "ending
  soon" banner on Today stays. SPEC.md (§1, §3, §4, §5.2, §6, §8, §12), CLAUDE.md,
  `deploy/SETUP.md` (step 16 marked removed) and `docs/COMMANDS.md` updated. The rename to
  "tracker" is dropped (DECISIONS.md #97).
- Why: Puneet: no reminders for now, a checklist only; don't rename the app, repo or folder.
- Tests: settings API tests moved to `apps/server/src/settings.test.ts`; the migration test
  now also covers 0007; 206 unit and API tests and 21 e2e tests passing.
- Spec deviation: none; spec changed with approval (DECISIONS.md #96, #97).
- Commit: M10 commit on branch `claude/project-thread-rwa6ec`

### 2026-12-16 03:56 IST – M10 Repo and server folder names stay

- What: Questions for Puneet updated with his answer: the GitHub repository and the server
  folder are not renamed.
- Why: Puneet's decision (private repo, the name doesn't matter)
- Tests: none (docs only)
- Spec deviation: none
- Commit: M10 commit on branch `claude/project-thread-rwa6ec`

### 2026-12-16 03:45 IST – M10 Remove Replan, workout and diet (overhaul PR 1)

- What:
  - Replan deleted: server module, screens, shared schemas, AI SDK and every AI setting,
    the Replan parts of Settings and Analysis, the lock on late logs (DECISIONS.md #94).
  - Workout and diet deleted: kinds, exercise and staple library kinds, the exercise seed
    (`pnpm seed:exercises`, `seed-exercises` CLI), set logging, prefill, detail level,
    staples, the workout and diet analysis views (weekly sets, volume, PRs, exercise
    history, diet), workout and meal reminders, `sets.csv` in the export (DECISIONS.md #95).
  - Migrations `0005_remove_replan` and `0006_remove_workout_diet` delete the data (see
    #94, #95). `openDb` runs migrations with foreign keys off, then checks every reference.
  - New `node dist/cli/prune-photos.js [--dry-run]` deletes photo files no row points at.
  - Library CSV columns are now `name,kind,tags,aliases,brand,notes`, and brand and notes
    are imported.
  - Log sheet is notes only; picking a swap saves it; extra sessions take an optional
    product and notes.
  - SPEC.md updated (Puneet's approval 2026-12-15): §1, glossary, §2, §3, §4, §5.3–5.11,
    §6, §7 and §11 marked removed, §9, §12 (M7 removed, M10 added, tests 6, 7, 10, 11, 12
    and 17 removed, 2, 3, 4, 8 and 16 reworded), §13. CLAUDE.md, README, `.env.example`,
    `deploy/SETUP.md`, `docs/COMMANDS.md` and the skincare import guide updated.
- Why: Puneet approved turning the app into a personal skincare and health tracker
  (2026-12-15) and asked for workout, diet and Replan to be deleted, data included.
- Tests: unit and API tests re-homed to skincare (219 passing); new tests for the deletion
  migration (`apps/server/src/db/migrations.test.ts`, builds an old-schema database with
  workout, diet and skincare rows, then migrates) and for photo pruning; e2e specs rewritten
  for skincare (21 passing).
- Spec deviation: none; spec changed with approval (DECISIONS.md #94, #95).
- Deploy note: **copy the database before deploying** (the migration deletes data).
- Commit: M10 commit on branch `claude/project-thread-rwa6ec`

### 2026-12-14 22:15 IST – M9 Command cheat sheet

- What: `docs/COMMANDS.md`, one page of copy-paste commands, each marked PC (PowerShell), VPS
  or iPhone: SSH sign-in over Tailscale, PC git (GitHub Desktop and PowerShell), deploy and
  version check (`deploy.sh`, `--check`, `/api/health`, `docker compose ps`), docs-only pull,
  logs and restart (`restart` vs `up -d` after `.env` changes), getting a new version on the
  iPhone, a troubleshooting table matched to `deploy.sh`'s real messages, Claude Code on the
  PC and the server, the two imports under More → Import, and backups and sudo removal as
  "not set up yet" (SETUP steps 14, 15, 18). Linked from `deploy/WORKFLOW.md` and `CLAUDE.md`.
- Why: Puneet asked for a single cheat sheet he can save and keep with the project files
- Tests: none (docs only); commands and messages checked against `scripts/deploy.sh`,
  `deploy/docker-compose.yml`, `/api/health` and the Import page
- Spec deviation: none
- Commit: M9 commit on branch `claude/project-thread-yimcwm`

### 2026-12-14 21:50 IST – M3 Faster block builder: copy sessions, tag chips, default-item list

- What:
  - Builder (`apps/web/src/pages/blocks/BlockBuilder.tsx`): each session has **Duplicate**
    (a copy right below, named "<name> copy", e.g. to make PM from AM) and, in the weekly
    pattern, **Copy to other days** (weekday toggles plus All; adds a copy to each day). Above
    a day's sessions, **Copy all of <day> to other days** replaces the chosen days' sessions
    with copies, and warns which days already have sessions.
  - Tags: the slot's tag field now shows the library's tags for the block's kind as
    tap-to-add chips (most used first, 12 then "Show all"); typing filters them, and Enter or
    comma still adds a new tag.
  - Default item: a tappable list (button showing the current item, then search, "Show all
    (ignore tags)", and the items with all the slot's tags, each with its tags) instead of a
    search box above a native select.
  - Pure helpers in `apps/web/src/lib/builder.ts` (`duplicateSession`, `copySessionToDays`,
    `copyDayToDays`, `daysWithSessions`, `suggestTags`).
  - Deployments: logged `7a9ffaa` (PR 16), deployed 2026-12-14 15:56 GMT from the PC with
    `scripts/deploy.sh`, healthy, no migrations.
- Why: Puneet's first real skincare block took a session and its slots typed out per day, and
  the existing tag autocomplete (a `<datalist>`) and the default select were easy to miss on
  the iPhone. SPEC §6 already asks for "chips with autocomplete" and a default "filtered by
  tags"; both existed, so this is a usability fix, not a missing feature.
- Tests: `apps/web/src/lib/builder.test.ts` (8); e2e `m3-blocks.spec.ts` new builder test
  (tag chips, filtered default list, duplicate, copy a session and a day, saved definition
  checked through export) and the first test updated for the new default picker. All 22 e2e
  tests pass on the iPhone 15 viewport; `pnpm check` passes.
- Spec deviation: none. The block JSON format is unchanged (DECISIONS.md #93).

### 2026-12-14 21:20 IST – M9 First scripted deploy logged; `~/.docker` permission check

- What:
  - Deployments: `baa9e7c` deployed at 21:15 IST with `scripts/deploy.sh` (Puneet's run on the
    server). Snapshot `data/backups/pre-deploy-fe5fa16.db` checked (integrity ok, 5
    migrations, 876 library items); no new migrations; restart, then healthy with version
    `0.0.0+baa9e7c`; old images removed.
  - The first attempt that day failed safely at the image build (the old app kept serving):
    `/home/anahem/.docker` held root-owned files, left by an earlier `sudo docker` run, so the
    build could not write there. Fixed on the server with
    `sudo chown -R anahem:anahem /home/anahem/.docker`; the second run succeeded.
  - `scripts/deploy.sh`: the preflight now stops, before pulling, when the Docker config folder
    (`$DOCKER_CONFIG` or `~/.docker`) has files the user doesn't own, and prints the `chown`
    command.
  - `deploy/SETUP.md`: Troubleshooting row and a short section for this error;
    `deploy/WORKFLOW.md`: run `docker` without `sudo` on the server; `CLAUDE.md` deploy note.
- Why: log the deployment and make the failure self-explaining next time.
- Not done yet (still on the server): SETUP steps 14, 15 (backups, cron) and 18 (sudo rule).
- Decisions: none (a preflight check inside DECISIONS.md #91).
- Migrations: none.

### 2026-12-14 20:58 IST – M9 Deploy script, backup steps and workflow docs

- What:
  - `scripts/deploy.sh`: one command on the server (or from the PC over SSH) that pulls `main`
    fast-forward only, builds while the old app serves, snapshots the database to
    `data/backups/pre-deploy-<commit>.db` (last 3 kept), restarts, waits for healthy on the new
    commit, prunes old images and prints the Deployments row. Refuses concurrent runs, a
    branch other than `main` and edited tracked files; safe to rerun; logs to
    `logs/deploy.log`.
  - `scripts/restore.sh`: a failure now sends a `/fail` healthcheck ping, so the monthly
    restore test alerts.
  - `deploy/SETUP.md`: steps 14–15 rewritten as exact copy-paste commands (rclone remotes
    made with `rclone config create`, generated crypt passwords, first backup, test restore,
    a check that the saved passwords decrypt, cron installed and run once with cron's
    environment); new step 18 removes the passwordless sudo rule safely; Updates uses the
    deploy script and says how to roll back; the server login is `anahem`.
  - New `deploy/WORKFLOW.md`: PC (`G:\Claude Code\rePlan`, GitHub Desktop), GitHub and server
    loop. `CLAUDE.md` points to it and to the deploy script. `.gitattributes` keeps `*.sh` LF.
- Why: Puneet asked for a single-command deploy, documented backups with a test restore,
  sudo clean-up and the PC workflow.
- Decisions: DECISIONS.md #91, #92 (#90 is the skincare import guide, in the same PR).
- Migrations: none.
- Checks: `shellcheck` clean; the deploy script was run against a stub Docker and a local git
  remote (first deploy, rerun with nothing new, new commit with a migration and snapshot,
  build failure then rerun, unhealthy app, edited file, detached HEAD, concurrent run,
  `--check`); the restore failure ping and the `rclone config create` and password-check
  commands were run with rclone 1.72.0 on a local remote. Nothing was run on the VPS.

### 2026-12-14 20:57 IST – M9 Skincare product import guide

- What: `docs/import/skincare-products-guide.md` (columns, allowed values, tag scheme, name and
  alias matching, pitfalls, header line and example row) for building Puneet's product list in
  another chat. No template CSV: Puneet asked to keep only the guide (DECISIONS.md #90).
- Checked: a six-product CSV in these columns went through `POST /api/imports/library` and
  confirm with 6 rows new and 6 products created (temporary test, not committed). No code
  changes.
- Found: SPEC §4 and the importer agree on the eight columns. The CSV cannot set a product's
  `brand` or `notes` (SPEC §3 `data`); they are edited per product in the app. The CSV path does
  not apply the API's limits of 30 tags of at most 40 characters and 30 aliases (left as is).

### 2026-11-30 02:58 IST – M9 iPhone checks after deployment

- What: Puneet's results on the iPhone: passkey sign-in at `/setup` works, the 10 recovery codes
  are saved, the app runs from the Home Screen, and a test notification arrived. With Tailscale
  off the app does not load, so acceptance test 18 passes.
- Left: the real-use checklist in `deploy/SETUP.md` step 17 (logging, offline sync, photo,
  Replan, export, locked-phone notification, next-day sign-in).

### 2026-11-30 02:50 IST – M9 First deployment to the VPS

- What: followed `deploy/SETUP.md` on the VPS (Ubuntu 24.04, user `anahem`, uid 1001):
  - Step 1: time zone set to Europe/London; packages were already current; SSH already had
    password and root logins off (`00-hardening.conf`), so no new sshd file.
  - Step 2: Tailscale was already up; the machine is renamed `tracker` (`tailscale set`).
    Tailscale SSH (`--ssh`) is not on; plain sshd is used over the tailnet.
    Puneet approved Serve/HTTPS for the tailnet in the admin console.
  - Step 3: ufw denies incoming except on `tailscale0`, and also allows OpenSSH from anywhere
    at Puneet's request (DECISIONS.md #89). Only port 22 and the tailnet listeners are open;
    the app's 8080 is on 127.0.0.1 and 443 is on the Tailscale address only.
  - Steps 4–8: unattended-upgrades already on; Docker installed; read-only deploy key
    (`~/.ssh/replan_deploy`); code in `/srv/tracker`; `.env` with ORIGIN, RP_ID and a new
    SESSION_SECRET; `docker compose up -d --build` healthy.
  - Step 9: `tailscale serve --bg --https=443 http://127.0.0.1:8080`; `/api/health` answers on
    the tailnet HTTPS name.
  - Step 12: seeded 876 exercises.
  - Step 15 (part): cron runs `monitor.sh` and the weekly log trim; the backup and restore-test
    lines are left out until backups exist.
- Not done yet: AI key (11; Puneet will add it later), healthchecks.io (13; optional),
  backups (14). iPhone steps 10, 16 and 17 are Puneet's.
- Tests: health check on 127.0.0.1 and over the tailnet; `monitor.sh` exit 0.
- Decisions: #89.

### 2026-11-24 02:25 IST – M9 Ops and polish (repo side)

- What:
  - Settings: shared schema and defaults (`packages/shared/src/settings.ts`), every setting
    read through `getSetting`, `GET`/`PATCH /api/settings` with a `settings.changed` event, and
    More → Settings (`pages/Settings.tsx`). The block builder's purpose tags and the photo size
    (phone and server) now come from Settings.
  - Push: `web-push` with VAPID keys made on first use, subscribe/unsubscribe/test routes, a
    service-worker push handler (`public/push-sw.js`), and reminders checked every minute
    (skincare AM/PM, workout, meals, block ending, metric reminders), sent only when something
    is still to log.
  - Ops: `dist/cli/backup.js` (SQLite backup API + integrity check) and `dist/cli/check-db.js`;
    `scripts/backup.sh` (encrypted rclone remote, 14 daily and 8 weekly, incremental photos),
    `scripts/restore.sh` (restore test, `--apply` for real), `scripts/monitor.sh` (health and
    disk, healthchecks.io pings), `deploy/crontab.example`, and `deploy/SETUP.md`.
  - The export leaves out `push.*` settings rows.
- Why: SPEC §6, §10 and §12 M9.
- Decisions: DECISIONS.md #84–#88.
- Migrations: none.
- Checks: `pnpm check` (269 tests) and `pnpm test:e2e` (21 tests) pass; the backup, restore
  and monitor scripts were run against a stub docker and rclone (success, pruning, a corrupt
  backup, a missing remote, the app down).

### 2026-11-24 02:05 IST – M8 merged

- What: PR #9 (M8 Analysis and export) merged into `main` as `c82a95d`.
- Why: record the merge.

### 2026-11-24 02:02 IST – M8 Analysis and export

- What:
  - Shared (`packages/shared/src/analysis.ts`): week helpers and pure functions for every
    SPEC §9 view (`adherence`, `weeklySets`, `volume`, `prs` with Epley, `exerciseHistory`,
    `swapStats`, `streaks`, `productUsage`, `dietStats`, `movingAverage`, `replanStats`) and
    the API shapes; `toCsv` in `csv.ts` (BOM, CRLF, quoting).
  - Server: `GET /api/analysis` (from, to, block_id, purpose_tag; every view plus pause
    bands), `GET /api/analysis/exercises/:id`, `GET /api/analysis/compare?block_ids=…`
    (`apps/server/src/analysis/`); `POST /api/exports` and `GET /api/exports/:id` (one
    download) in `apps/server/src/export/service.ts`, with `fflate` for the ZIP.
  - Web: the Analysis tab (`pages/analysis/`: filters in one row, a view picker, SVG bar and
    line charts with tooltips in `components/charts.tsx`, tables) and More → Export.
  - Tests: shared unit tests for each view and the CSV writer; API tests for the views, the
    filters, history, comparison and the export (acceptance 16: one row per set, BOM, ISO
    dates, latest versions, no auth tables, one download); e2e `m8-analysis.spec.ts`.
- Why: SPEC §9 and §12 M8.
- Decisions: DECISIONS.md #79–#83.
- Migrations: none.
- Checks: `pnpm check` (244 tests) and `pnpm test:e2e` (20 tests) pass.

### 2026-11-24 01:50 IST – M7 merged

- What: PR #8 (M7 Replan) merged into `main` as `eeaf3a7`.
- Why: record the merge.

### 2026-11-24 01:44 IST – M7 Replan

- What:
  - Shared (`packages/shared/src/replan.ts`): the AI response schema, a loose reply parser,
    per-change validation (`validateChanges`, `checkMoveTarget`, `validateEstimates`),
    `applyChanges`, cost and month helpers, `nextLock`, and the API shapes. Plan sessions and
    slots gain `moved_from`; slot logs expose `valueSource` and `aiEstimate`.
  - Server (`apps/server/src/replan/`): `GET /api/replan/pending`, `POST /api/replan` (cap
    check, lock through yesterday, `replan.sent`, 202), `GET /api/replan/:id`,
    `POST /api/replan/:id/retry`, `POST /api/replan/proposals/:id/decision`. The AI sits behind
    `ReplanAi` (`ai.ts`): Anthropic Messages with a structured output, or a mock
    (`AppDeps.replanAi`; `AI_MOCK=1` in development and e2e). System prompt in `prompt.ts`,
    payload in `payload.ts` (names not IDs, 14 days each way, alternatives, meals and up to 6
    photos at 1024 px). Cost from a GBP price table in `config.ts` (env overrides
    `AI_PRICE_INPUT_GBP_PER_MTOK`, `AI_PRICE_OUTPUT_GBP_PER_MTOK`).
  - Applying a decision writes Replan day plans linked to the proposal, superseding the old
    ones, and a `replan` revision that references it (new column
    `block_revisions.replan_proposal_id`, migration `0004_replan_revision`); accepted diet
    estimates become new log versions with `value_source = ai_estimate`. Replan revisions
    never generate plans; a later edit regenerates future plans.
  - Web: the Replan (n) button on Today (hidden at 0, disabled offline, confirm with the list
    of changes and the month's spend), "Review replan" link, and the review screen
    `/replan/:id` (polls while running; per block: summary, changes with checkboxes, swap item
    and move date edits, flagged changes unticked, meal estimate chips, dropped changes,
    Accept / Accept selected / Reject; Try again when failed). Today shows "Moved from" and
    meal estimates.
  - Tests: shared unit tests for validation and applying; API tests for acceptance 10, 11, 12
    and 17, retries, flagging, estimates and the cap; e2e `m7-replan.spec.ts` (aborted request
    locks nothing; send, review, accept).
- Why: SPEC §7 and §12 M7.
- Decisions: DECISIONS.md #69–#78.
- Migrations: `0004_replan_revision`.
- Checks: `pnpm check` and `pnpm test:e2e` (18 tests) pass.

### 2026-11-24 01:25 IST – M6 merged

- What: PR #7 (M6 Journal and metrics) merged into `main` as `8409485`.
- Why: record the merge.

### 2026-11-24 00:35 IST – M6 Journal and metrics

- What:
  - Shared (`packages/shared/src/journal.ts`, `metrics.ts`): post, photo, timeline and metric
    schemas; post date range per block; coordinate rounding; entry value checks; current
    entry versions; value formatting.
  - Server: posts (`POST /api/posts`, `GET|PATCH /api/posts/:id`, `POST /api/posts/:id/photos`),
    photos (`PUT /api/photos/:id` raw JPEG, `GET /api/photos/:id[/thumb]`,
    `POST /api/photos/:id/archive`), `GET /api/timeline`, metrics (`/api/metrics` CRUD,
    archive, restore, entries; `POST /api/metric-entries`, `…/:id/delete`). Photos are
    re-encoded with sharp (no EXIF, GPS, XMP, IPTC or ICC), at most 2560 px, with a 400 px
    thumbnail, under `DATA_DIR/photos/YYYY/MM/`. New column `photos.archived_at` (migration
    `0003_photo_archive`). Events `journal.posted`, `journal.edited`, `journal.photos_added`,
    `photo.uploaded`, `photo.archived`, `metric.created`, `metric.updated`, `metric.archived`,
    `metric.restored`, `metric.logged`, `metric.edited`, `metric.deleted`.
  - Web: Timeline tab (filters by kind, block, posts or photos; Older; Plan vs actual per day;
    edit post text, archive photos), journal composer, photo button on the diet log sheet,
    Dexie upload queue (`uploads` table) with backoff, More → Metrics (list, create, edit,
    archive, entries with edit and remove), Log metric on Today. Posts and metric entries go
    through the outbox, so they work offline.
- Why: SPEC §6, §8 and §12 M6
- Tests: shared unit tests (`journal.test.ts`); API tests (`journal/journal.test.ts`,
  `metrics/metrics.test.ts`: posts, acceptance 13 and 14, uploads, archive, timeline merge,
  filters and paging, metric kinds, versions); web upload-queue tests; e2e `m6-journal.spec.ts`
  (metric from Today and edit, post with a photo that uploads stripped, timeline filters).
  Acceptance 13 and 14 passing.
- Spec deviation: none; choices the spec leaves open are DECISIONS.md #62–#68
- Commit: see the M6 pull request

### 2026-11-24 00:13 IST – M5 merged

- What: M5 pull request #6 merged into `main` (merge commit `63a9b72`).
- Why: SPEC working rule 5
- Tests: CI green on the pull request
- Spec deviation: none
- Commit: 63a9b72

### 2026-11-23 23:45 IST – M5 Time rules

- What:
  - Shared (`packages/shared/src/timerules.ts`): pause checks, dates to close, closed status,
    adherence counts without paused days, late/new/correction rule, lock check, prompt counting
    (total and consecutive), prompt and pause API shapes. Block and Today shapes gain the lock
    date, the current pause and the pauses list.
  - Server (`apps/server/src/timerules/service.ts`, `jobs.ts`): day close writes `missed` or
    `paused` rows for unlogged slots (event `day.closed`) on every Today read and every 15
    minutes; late logs become `late_logged` and supersede the missed row; late logs on or before
    `lock_through` get 409 `locked`; corrections there carry `after_lock`; pause and resume one
    block (`POST /api/blocks/:id/pause|resume`) or all (`POST /api/pauses`), optionally pushing
    the end date back; default-change prompts after 3 swaps (`swap_prompts`), answered with
    `POST /api/swap-prompts/:id/answer`; Yes writes a revision effective tomorrow.
  - Screens: Today shows Missed, Paused and Late chips, logs missed slots late, says when a day
    is locked, shows a pause banner with Resume, and the prompt card with Yes, Not now and
    Never. Block detail gets Pause, Resume and a pauses list; Blocks gets Pause all.
- Why: SPEC §5.1, §5.4, §5.5, §5.9, §5.10 and §12 M5
- Tests: shared unit tests (`timerules.test.ts`); API tests (`timerules/timerules.test.ts`:
  01:30 rule, missed and paused rows, late logs, lock, archived blocks, pause extensions, pause
  all, prompts total, consecutive, Not now and Never); e2e `m5-time.spec.ts` (missed day, late
  swap, prompt Yes, pause and resume). Acceptance 4, 5, 8 and 9 passing; the lock rules of 10
  passing.
- Spec deviation: none; choices the spec leaves open are DECISIONS.md #55–#61
- Commit: see the M5 pull request

### 2026-11-23 23:30 IST – M4 merged

- What: M4 pull request #5 merged into `main` (merge commit `e8f4167`).
- Why: SPEC working rule 5
- Tests: CI green on the pull request
- Spec deviation: none
- Commit: e8f4167

### 2026-11-23 23:05 IST – M4 Today and logging

- What:
  - Shared (`packages/shared/src/logging.ts`): log payload schema with set types, payload checks
    per log type and detail level, day plan generation, current-version rule, prefill, swap
    ranking, workout counting (sets, volume, PR sets), API shapes.
  - API: `GET /api/today` (plans, current logs, items, prefill, staples, block-end banner),
    `POST /api/logs` (create or new version, idempotent by client ULID), `POST
/api/logs/:id/delete` (deleted version), `GET /api/swaps`. Events `log.created`,
    `log.edited`, `log.deleted`, `swap.logged`. Day plans kept 14 days ahead and replaced for
    future dates when a revision changes.
  - Screens: Today with a card per kind, slots with Done, Swap, Skip on purpose and Log, status
    chips, date picker for past days, sync status, block-end banner; log sheets (workout sets
    with prefill placeholders, Same as last, + Set, Sets only, notes; skincare notes; diet text
    with staple quick-picks); swap picker with equipment chips and Show all; extra sessions;
    Fill session; edit and remove.
  - Offline: Dexie outbox and read cache (`apps/web/src/lib/offline.ts`); writes sync in order
    when online.
- Why: SPEC §5.3–5.8, §5.11, §6 and §12 M4
- Tests: shared unit tests (plans, payloads, versions, prefill, counts, swaps); API tests
  (`logs.test.ts`); outbox tests with fake IndexedDB; e2e `m4-today.spec.ts` (prefill amber
  and nothing saved on cancel, Same as last, swap with blank prefill, extra diet session, log
  offline, reload offline, sync once). Acceptance 6 and 15 passing; 7's counting rules
  passing.
- Spec deviation: none; choices the spec leaves open are DECISIONS.md #47–#54
- Commit: see the M4 pull request

### 2026-11-23 22:46 IST – M3 merged

- What: M3 pull request #4 merged into `main` (merge commit `57f24f5`).
- Why: SPEC working rule 5
- Tests: CI green on the pull request
- Spec deviation: none
- Commit: 57f24f5

### 2026-11-23 22:20 IST – M3 blocks

- What:
  - Shared (`packages/shared`): block definition zod schema with dosage-field scan and JSON
    paths in errors (`block.ts`), Jaro-Winkler name matching (`matching.ts`), CSV parser and
    library CSV row schema (`csv.ts`), local-date and end-date helpers.
  - API: `/api/blocks` list, create (idempotent client ULID), detail by revision, edit (new
    revision), activate with start date, queue and unqueue, archive, re-run (original or
    latest), JSON export with names. One active block per kind; queued block starts the day
    after the active one ends; active blocks past their end date archive automatically.
  - Imports: `/api/imports/blocks` preview (errors, warnings, unmatched names with up to 3
    suggestions), confirm with map (saves alias) or create fixes, reject;
    `/api/imports/library` CSV preview and confirm. Every attempt stored in `imports` with
    events.
  - Screens: Blocks tab (by kind: active, queued, drafts, archived), block detail (definition
    by day, revision picker, actions), builder (weekly or daily, day tabs, sessions and slots
    with reorder, tag chips with autocomplete, default item filtered by tags with Show all,
    guidance, rules), More → Import (block JSON and library CSV).
  - `test-helpers.ts` for signed-in API tests; library service accepts a transaction.
- Why: SPEC §4, §5.2, §6 and §12 M3
- Tests: shared unit tests for schema, matching, dates and CSV; API tests for lifecycle,
  import, export round-trip and CSV; e2e `m3-blocks.spec.ts` (build, activate, second refused,
  queue, edit, export, archive, re-run, import with dosage error and misspelt name). Acceptance
  tests 1, 2 and 3 passing.
- Spec deviation: none; choices the spec leaves open are DECISIONS.md #36–#46
- Commit: see the M3 pull request

### 2026-11-23 21:58 IST – M2 merged

- What: M2 pull request #3 merged into `main` (merge commit `cca6e61`).
- Why: SPEC working rule 5
- Tests: CI green on the pull request
- Spec deviation: none
- Commit: cca6e61

### 2026-11-23 20:15 IST – M2 data and library

- What:
  - Database: migration `0002_data_model` adds the 14 remaining SPEC §3 tables (library, blocks,
    revisions, pauses, day plans, slot logs, journal, photos, metrics, Replan, swap prompts,
    imports) with foreign keys and indexes.
  - Library API (`/api/library`): list with search (names and aliases), kind, tag and archive
    filters; tag counts; get; create (idempotent client ULID); edit; archive and restore;
    merge. Names unique per kind; data validated per kind with field paths in errors.
  - Events: `library.item_created`, `library.item_updated`, `library.item_archived`,
    `library.item_unarchived`, `library.items_merged`, `library.seeded`, written in the same
    transaction as each change.
  - Seed: `scripts/seed-exercises.ts` / `pnpm seed:exercises` and the compiled
    `dist/cli/seed-exercises.js`; free-exercise-db pinned by commit and SHA-256; SPEC §11
    mapping as tested pure functions; idempotent; keeps user edits.
  - Shared: `normalizeName` (SPEC §4), tag and alias cleaning, search scoring,
    `resolveMerged`, data schemas per kind, seed mapping.
  - PWA: More → Library (search, kind and tag chips, archived view, list) and an item screen
    (create, edit kind-specific fields, archive or restore, merge into another item).
  - Auth: the auth-state route's rate limit raised to 300 a minute (DECISIONS.md #35).
  - Docs: CLAUDE.md data and library section, README credit, DECISIONS.md #27–#35.
- Why: SPEC §12 M2 ("all tables and migrations, `events` written on every action, library CRUD,
  archive and merge, exercise seed")
- Tests: `pnpm check` passing (83 unit and API tests); `pnpm test:e2e` passing (11 tests,
  including a library create, search, edit, archive and merge run). The seed was run twice on a
  fresh database (876 new, then 876 unchanged), from both the dev script and the compiled CLI,
  and once downloading the pinned file.
- Spec deviation: none; spec gaps recorded in DECISIONS.md #27–#35
- Commit: M2 commit on branch `claude/project-thread-0wgsr5`

### 2026-11-23 20:14 IST – M1 merged

- What: the M1 pull request (#2) was merged to `main` on 2026-11-23. The 13:20 entry said "PR
  open"; this records the merge (rule 5).
- Why: keep the record accurate
- Tests: none (record only)
- Spec deviation: none
- Commit: M2 commit on branch `claude/project-thread-0wgsr5`

### 2026-11-23 13:20 IST – M1 auth

- What: passkey auth per SPEC §10.
  - Server (`apps/server/src/auth/`): first-run `/setup` with a one-time token logged at start;
    WebAuthn registration and sign-in via `@simplewebauthn/server`; 10 argon2id-hashed
    single-use recovery codes; a recovery sign-in must register a new passkey before anything
    else; httpOnly Secure SameSite=Strict session cookie with 30-day sliding expiry; list and
    revoke sessions; add, rename and remove passkeys (never the last); make a new set of
    recovery codes; sign out. Every `/api` route now needs a session except health and the
    public auth routes. Origin check on writes, rate limits on auth routes, `auth.*` events.
  - Database: migration `0001_auth` adds `credentials`, `recovery_codes`, `sessions` and `events`.
  - Config: `ORIGIN` and `SESSION_SECRET` required in production; `RP_ID` derived from `ORIGIN`;
    dev-only `SETUP_TOKEN`.
  - Shared: auth schemas, code generation and normalising, session expiry, device labels,
    `newId()` (ULID).
  - PWA: auth gate (setup, sign-in, recovery code, forced new passkey), recovery-code screen
    shown once, More tab with Sign-in & devices; opens offline when previously signed in.
  - Docs: CLAUDE.md auth section and corrected `pnpm db:generate --name` usage; `.env.example`
    notes; DECISIONS.md #14–#26.
- Why: SPEC §12 M1 ("first-run setup, passkey sign-in, recovery codes, sessions, add/revoke
  devices")
- Tests: `pnpm check` passing (57 unit and API tests); `pnpm test:e2e` passing (10 tests,
  including setup, passkey sign-in, recovery code, session revoke and new codes with a virtual
  authenticator). The production bundle (`pnpm deploy --prod`) was started with
  `NODE_ENV=production` and served the auth state and a 401 for a protected route. The Docker
  image was not rebuilt in this session.
- Spec deviation: none; spec gaps recorded in DECISIONS.md #14–#26
- Commit: M1 commit on branch `claude/project-thread-0wgsr5`

### 2026-11-23 13:00 IST – M0 merged

- What: the M0 pull request (#1) was merged to `main` on 2026-11-23. The 05:50 entry below said
  "PR open"; this entry records the merge (rule 5: past entries are not rewritten).
- Why: keep the record accurate
- Tests: none (record only)
- Spec deviation: none
- Commit: M1 commit on branch `claude/project-thread-0wgsr5`

### 2026-11-23 05:50 IST – M0 scaffold

- What: pnpm workspaces (`apps/web`, `apps/server`, `packages/shared`); React + Vite + Tailwind
  PWA with manifest, icons, service worker and a placeholder app shell (Today · Timeline ·
  Blocks · Analysis · More); Fastify server with strict CSP, `/api/health`, static PWA serving
  and SPA fallback; SQLite (WAL) via better-sqlite3 + Drizzle with migrations on start (first
  migration: `settings`); env validation with zod; `deploy/Dockerfile`, `deploy/docker-compose.yml`
  and root `compose.yaml`; ESLint, Prettier, Vitest (14 tests), Playwright (4 tests, iPhone 15
  profile); GitHub Actions CI; README, CLAUDE.md, DECISIONS.md (#1–#13)
- Why: SPEC §12 M0
- Tests: `pnpm check` and `pnpm test:e2e` passing; Docker image built and run with compose,
  container healthy, `/api/health` ok
- Spec deviation: none; spec gaps recorded in DECISIONS.md #1–#13
- Commit: M0 scaffold commit on branch `claude/project-thread-chmflv`

### 2026-11-23 05:40 IST – Add build spec

- What: SPEC.md (build spec, phase 1) and this PROGRESS.md
- Why: SPEC "Working rules"; the spec is the source of truth for the build
- Tests: none (docs only)
- Spec deviation: none
- Commit: initial commit on main
