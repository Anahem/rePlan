# Decisions

Numbered choices made where `SPEC.md` was silent or had to change. Newest at the bottom. Never
rewrite an entry; supersede it with a new one that references it.

### 1. App display name is "rePlan" — 2026-11-23 IST

The spec calls it "Personal Tracker App". The PWA name, page title and home-screen label use
"rePlan", the repository's name. The server machine and Docker project stay `tracker` (SPEC §10,
neutral name in certificate logs). Reason: it's the name Puneet gave the repo; trivial to change
in `packages/shared/src/app.ts` and `apps/web/index.html`.

### 2. Node.js 22 LTS — 2026-11-23 IST

`engines.node >= 22.12`; Docker uses `node:22-bookworm` (build) and `node:22-bookworm-slim`
(runtime); `.nvmrc` = 22. Reason: current LTS line that matches the dev and CI environment.

### 3. TypeScript 6.0, not 7.0 — 2026-11-23 IST

typescript-eslint supports TypeScript `< 6.1`. Revisit when it supports 7.x.

### 4. Shared package resolved from source in dev — 2026-11-23 IST

`@replan/shared` exports a custom `source` condition pointing at `src/index.ts`, used by Vite,
Vitest, `tsx` and `tsc --noEmit` (`customConditions`). Production Node uses the compiled
`dist`. Reason: no build step needed before dev or tests, and still plain JS in the image.

### 5. Binding to 127.0.0.1 with Docker — 2026-11-23 IST

SPEC §10 says the container binds to 127.0.0.1. A process bound to 127.0.0.1 _inside_ a
container can't receive published traffic, so the server reads `HOST` (default `127.0.0.1`),
the image sets `HOST=0.0.0.0`, and compose publishes `127.0.0.1:8080:8080`, so the port is
reachable only on the host's loopback for `tailscale serve`. Same security outcome.

### 6. Root `compose.yaml` — 2026-11-23 IST

The stack lives in `deploy/docker-compose.yml` (SPEC §2). A three-line root `compose.yaml`
includes it so `docker compose up -d --build` from `/srv/tracker` works exactly as SPEC §10
writes it. Compose project name: `tracker`.

### 7. Playwright on Chromium with an iPhone profile — 2026-11-23 IST

E2E tests use the `iPhone 15` device profile (viewport, touch, user agent) on Chromium, because
WebKit isn't installed in Claude Code cloud sessions. `@playwright/test` is pinned to 1.63.0 to
match the preinstalled browser. The real-iPhone check stays in M9. A WebKit project can be added
when tests run on Puneet's PC or in CI.

### 8. M0 creates only the `settings` table — 2026-11-23 IST

The first migration creates `settings` (SPEC §3, unchanged) so the migration pipeline runs end to
end. All other tables arrive in M2. The SQLite file is `$DATA_DIR/tracker.db`. Migrations run on
every server start.

### 9. Container runs as non-root — 2026-11-23 IST

The image runs as the `node` user (uid 1000). The host data directory must be owned by
1000:1000 (`sudo chown 1000:1000 data`); documented in CLAUDE.md and later `deploy/SETUP.md`.

### 10. Security headers via @fastify/helmet — 2026-11-23 IST

CSP: `default-src 'self'`, no `unsafe-inline` or `unsafe-eval`, `img-src 'self' data: blob:`,
`frame-ancestors 'none'`, `object-src 'none'`; helmet's other defaults (HSTS, nosniff, referrer
policy) apply. The service worker is registered from an external `registerSW.js` so no inline
script is needed. `index.html`, `sw.js`, `registerSW.js` and the manifest are served
`no-cache`; hashed `assets/` are cached for a year.

### 11. Libraries added when first used — 2026-11-23 IST

M0 installs only what it uses. Dexie (M4), Recharts (M8), SimpleWebAuthn (M1), the Anthropic SDK
(M7), exifr and sharp (M6) join in their milestones. The stack in SPEC §2 is unchanged.

### 12. CI on GitHub Actions — 2026-11-23 IST

Not in the spec. `.github/workflows/ci.yml` runs lint, format check, type-check, Vitest and
Playwright on pushes to `main` and on pull requests. Uses GitHub Actions minutes on the private
repo (well within the free allowance for this size). Delete the file to turn it off.

### 13. Tooling details — 2026-11-23 IST

- Tailwind CSS v4 through `@tailwindcss/vite`; dark mode follows the system setting.
- ESLint flat config with typescript-eslint (not type-aware, for speed) and react-hooks;
  Prettier (single quotes, width 100).
- Vitest `projects` run all packages from the root with one command; web tests use jsdom and
  Testing Library.
- PWA icons are rendered from `apps/web/public/favicon.svg` by `pnpm --filter @replan/web icons`
  and committed as PNGs (192, 512, maskable 512, apple-touch 180).
- The bootstrap commit (SPEC.md and PROGRESS.md) went straight to `main` because the repo was
  empty and a pull request needs a base branch. Everything after goes through pull requests.

### 14. First-run setup token — 2026-11-23 IST

SPEC §10 says `/setup` asks for a one-time `SETUP_TOKEN` printed to the server log. The server
makes a random 80-bit token (`XXXX-XXXX-XXXX-XXXX`, Crockford base32) at every start while no
passkey exists and logs it at **warn** level so it shows at any `LOG_LEVEL` except `silent`. It
stops working once the first passkey is registered. Typing is forgiving (case, spaces, dashes,
O/0, I/L/1). An env var `SETUP_TOKEN` fixes the token for development and tests only; production
refuses to start if it is set.

### 15. `events` table created in M1 — 2026-11-23 IST

SPEC §12 puts "all tables" in M2, but M1 must write `auth.login`. `events` is created now, exactly
as SPEC §3 defines it, with indexes on `at` and `type`. Besides `auth.login` (the spec's minimum
list), M1 writes `auth.logout`, `auth.passkey_added`, `auth.passkey_renamed`,
`auth.passkey_removed`, `auth.session_revoked` and `auth.recovery_codes_created`. Each event's
`tz` comes from an `X-Timezone` header that the PWA sends with every request (falls back to
`DEFAULT_TZ`).

### 16. Auth table columns — 2026-11-23 IST

SPEC §3 only sketches `credentials`, `recovery_codes` and `sessions`. Columns:

- `credentials`: id (ULID), credential_id (base64url, unique), public_key, counter, transports,
  device_type (`singleDevice`/`multiDevice`), backed_up, name, created_at, last_used_at,
  revoked_at.
- `recovery_codes`: id, batch_id, code_hash, created_at, used_at, revoked_at.
- `sessions`: id, token_hash (unique), method (`setup`/`passkey`/`recovery`), credential_id,
  needs_passkey, user_agent, created_at, last_seen_at, expires_at, revoked_at.

Removing a passkey, revoking a session or replacing recovery codes sets `revoked_at`; rows are
never deleted, so the history stays complete.

### 17. Recovery codes — 2026-11-23 IST

Ten codes of 12 Crockford base32 characters (60 random bits) shown as `XXXX-XXXX-XXXX`, hashed
with argon2id (`@node-rs/argon2`, prebuilt binaries so no build step; library defaults: 19 MiB,
2 passes). Shown once at setup. Sign-in & devices shows how many are unused and can **make a new
set**, which revokes the old unused codes (the spec doesn't say how to get more codes once they
run out).

### 18. What a recovery-code session may do — 2026-11-23 IST

SPEC §10: a recovery code "forces registering a new passkey". The session it creates is flagged
`needs_passkey`: every API route except registering a passkey, the auth state and sign-out answers
403 `passkey_required`, and the PWA shows only an "Add a new passkey" screen. Registering clears
the flag.

### 19. Session details — 2026-11-23 IST

- Cookie `replan_session`: a random 32-byte token signed with `SESSION_SECRET`
  (`@fastify/cookie`); only its SHA-256 is stored. httpOnly, Secure, SameSite=Strict, path `/`.
  Secure is set even in development: Chromium and Safari accept Secure cookies on
  `http://localhost`.
- Sliding 30-day expiry: each use pushes `expires_at` 30 days out, written at most every 5
  minutes.
- Removing a passkey does not end sessions that signed in with it; revoke those separately in the
  sessions list (the confirmation says so). The last passkey can't be removed.
- Defence in depth on top of SameSite=Strict: `POST`/`PATCH`/`DELETE` with an `Origin` header
  other than `ORIGIN` get 403.

### 20. The PWA opens offline once signed in — 2026-11-23 IST

The app asks `GET /api/auth/state` on start. If the server can't be reached and this device was
signed in last time (a flag in `localStorage`, no secret), it opens normally so offline logging
(M4) works; the server still checks the session on every request when back online. Otherwise it
shows "Cannot reach the server".

### 21. Route guard and rate limits — 2026-11-23 IST

- Default deny: a global hook requires a session for every `/api` route; routes opt out with
  `config.auth = 'public'` (`/api/health`, auth state, setup, sign-in, recovery, sign-out). Unknown
  `/api` paths still return 404.
- `@fastify/rate-limit`, in memory, per client IP (the real tailnet IP via `X-Forwarded-For` from
  `tailscale serve`): 5 per minute for setup and recovery-code routes and for making new codes; 30
  per minute for the other auth routes.

### 22. WebAuthn settings — 2026-11-23 IST

Discoverable credential required, user verification required (Face ID), attestation `none`,
empty `allowCredentials` at sign-in (the device offers its passkey, or the laptop "use a phone" QR
flow). Account name shown in the passkey picker: "rePlan". The WebAuthn user handle is random,
stored once in `settings` (`auth.user_handle`). Challenges live in server memory for 5 minutes and
are single-use. The sign-in screen fetches its challenge in advance so the Face ID prompt opens
straight from the tap, as Safari prefers.

### 23. Config rules for auth — 2026-11-23 IST

`ORIGIN` and `SESSION_SECRET` (at least 32 characters) are required when `NODE_ENV=production`
(the Docker image). Outside production `ORIGIN` defaults to `http://localhost:5173` (Vite) and a
random secret is made per start. `RP_ID` defaults to the hostname of `ORIGIN` and must be that
hostname or a parent domain.

### 24. Passkey names — 2026-11-23 IST

A new passkey is named from the browser's user agent (e.g. "iPhone · Safari") and can be renamed
in Sign-in & devices. Sessions are listed with the same kind of label.

### 25. E2E auth tests — 2026-11-23 IST

Playwright uses Chromium's virtual authenticator (CDP `WebAuthn` domain) as Face ID, at
`http://localhost:4173` (WebAuthn needs a host name, not `127.0.0.1`). A `setup` project runs
first-run setup and saves the passkey, signed-in state and recovery codes to
`apps/web/e2e/.auth/` (git-ignored); the other tests reuse them. Tests share one in-memory database
and run with one worker.

### 26. ULIDs from the `ulid` package — 2026-11-23 IST

`newId()` in `packages/shared` wraps `ulid` (SPEC §3: all IDs are ULIDs), so the server now and
the PWA's outbox later (M4) make IDs the same way.

### 27. All SPEC §3 tables created in M2, with a few extra columns — 2026-11-23 IST

Migration `0002_data_model` creates every remaining table with the spec's columns. Additions
where the spec implies a value but lists no column:

- `library_items.updated_at` (for the M4 offline cache to know what changed).
- `blocks.lock_through` (SPEC §5.5 speaks of "the block's `lock_through` date").
- `replan_requests.error` (SPEC §7 step 4: "`failed` with the error").
- `created_at` on `block_pauses`, `metric_definitions` and `swap_prompts`.
- `photos.upload_status` values `pending`, `uploaded`, `failed`.

Foreign keys are declared (no cascades: nothing is hard-deleted) with indexes for the lookups
later milestones need (block + date, item + time, supersedes chains). Seeded exercises are found
by `data.seed_id`; the seed keeps it unique (SQLite expression indexes don't survive
drizzle-kit's generator).

### 28. Seed source pinned — 2026-11-23 IST

free-exercise-db commit `f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5` (the default branch head on
2026-11-23), `dist/exercises.json`, SHA-256
`5bb747e3fc658f095a60dcbf6d53c96627acdcc6ffb6fffde86f7e26995d40bf`, 876 exercises. Field names
at that commit match SPEC §11: `id`, `name`, `force`, `level`, `mechanic`, `equipment`,
`primaryMuscles`, `secondaryMuscles`, `instructions`, `category`, `images` (`force`,
`mechanic` and `equipment` can be null). The seed refuses a file with another checksum unless
`--skip-checksum` is given. `level`, `instructions` and `images` are not stored (SPEC §11, §13).

### 29. Seed heuristics — 2026-11-23 IST

SPEC §11 rules, implemented in `packages/shared/src/seed.ts` and unit-tested. Details the spec
leaves open: names are matched after `normalizeName`, so "One-Arm" counts as "one arm";
"alternate" also counts as per-side; `plank` and `hold` must be whole words. Movement patterns
come from an ordered keyword table (carry, lunge, vertical pull, vertical push, horizontal push,
horizontal pull, hinge, squat, core), then `core` for abdominal exercises, then `isolation` for
isolation lifts, else null; stretching and cardio are null. On the pinned file: 601 of 876 get a
pattern.

### 30. Library names are unique per kind — 2026-11-23 IST

Import matching (SPEC §4) needs one answer per name, so a create, rename, new alias or restore
is refused with 409 `name_taken` if the normalised name or an alias equals another live item's
name or alias of the same kind. Archived items count (they can be restored); merged items don't.
Tags are stored lowercase with spaces as hyphens, de-duplicated and sorted. Create takes an
optional client ULID as an idempotency key (SPEC §5.11): repeating it returns the item.

### 31. Merge — 2026-11-23 IST

Merging A into B (same kind only): B gains A's name and aliases as aliases; B's tags and data are
unchanged; A is archived and gets `merged_into_id = B`; items already merged into A are
re-pointed at B. A merged item can't be edited, restored or merged again and is hidden from
lists. Logs and block definitions that point at A (from M3 on) resolve to B through
`resolveMerged`, so history is never rewritten. A merge can't be undone from the app.

### 32. Library and seed events — 2026-11-23 IST

Besides the spec's `library.item_created`, `library.item_archived` and `library.items_merged`,
the library writes `library.item_updated` (payload: each changed field with `from` and `to`),
`library.item_unarchived`, and `library.seeded` (one per seed run with the counts and source
commit, not one per exercise). No-op edits and repeated archives write nothing.

### 33. Seed and user edits — 2026-11-23 IST

"Never overwrites fields the user has edited" (SPEC §11): editing a seeded item records the
changed seed fields in `data.edited_fields`; later seed runs update only the other fields. If a
user item already has a seeded exercise's name, the seed links it (sets `data.seed_id`, marks
every field as edited) instead of making a duplicate. Seeded items that were merged away are
skipped. Archived seeded items stay archived.

### 34. Seed runs on demand — 2026-11-23 IST

The server doesn't seed by itself. Run `pnpm seed:exercises` in development, or
`docker compose exec app node dist/cli/seed-exercises.js` on the server once after the first
deploy (to be written into `deploy/SETUP.md` in M9). `scripts/seed-exercises.ts` (SPEC §2
layout) is a thin wrapper around `apps/server/src/cli/seed-exercises.ts`, which is compiled into
the image.

### 35. Auth state rate limit loosened — 2026-11-23 IST

Amends #21: `GET /api/auth/state` now allows 300 requests a minute (ten times the other auth
routes). The PWA reads it on every page load, and at 30 a minute quick reloads showed "Cannot
reach the server". It reveals nothing beyond whether you are signed in.

### 36. Stored definitions hold library IDs; files hold names — 2026-11-23 IST

SPEC §4 says the stored definition uses library IDs and import/export use names. A stored slot
`default` is the ID of a library item of the block's item kind (workout → exercise, skincare →
product, diet → staple). The server refuses an ID that doesn't exist or is of the wrong kind,
and replaces the ID of a merged item with the item it was merged into. Export swaps IDs for
current item names. The builder and the API both validate with the same zod schema
(`blockDefinitionSchema` in `packages/shared/src/block.ts`).

### 37. Block definition details the spec leaves open — 2026-11-23 IST

- Dosage fields (weight, reps, sets, set_count, amount, grams, kcal, protein, carbs, fat,
  macros, RPE, tempo and similar; the list is `DOSAGE_KEYS`) are looked for anywhere in the file before the
  schema check, so the error names the field path even inside an otherwise valid slot
  (acceptance test 1). Any other unknown field is reported as "Unknown field: x" with its path.
- Session and slot keys: lowercase letters, digits, `_` and `-`, at most 40 characters. The
  builder makes them from the name (`keyFromName`) and keeps them on edits, so logs that point
  at a slot key stay valid.
- Tags are normalised (lowercase, spaces to `-`) rather than refused.
- A weekly schedule needs at least one session; a daily one too.
- Limits: 10 sessions a day, 40 slots a session (at least one), 10 tags a slot, 30 rules.
- `duration.weeks` is 1–104. A block of n weeks ends on start + 7n − 1 days.

### 38. Activation start date — 2026-11-23 IST

The start date is chosen at activation (SPEC §4) and defaults to today's local date (day-end
rule applied). It may be up to 14 days in the past, so a block started a few days ago can be
entered late, and any day in the future. One active block per kind (acceptance test 3): a
second activation gets 409 with the active block's name, and the screen offers Queue instead.

### 39. Queue — 2026-11-23 IST

At most one draft can be queued after an active block of the same kind. It starts the day after
the active block's end date. If the active block is archived early, or is open-ended and gets
archived, the queued block starts the next day. The switch happens when blocks are next read
or written (`runTransitions`); M5's nightly job will call the same function. A queued block can
be taken out of the queue. Events: `block.queued`, `block.unqueued`, and `block.activated` with
`queued_after`.

### 40. Archive and auto-archive — 2026-11-23 IST

An active block is archived automatically the day after its end date (`block.archived` with
`auto: true`). Archiving an active block early sets its end date to today. Archiving a block
whose start date is still in the future clears its dates, since it never ran. Archiving a draft
is allowed. Archived blocks can't be edited (409); re-run them instead.

### 41. Revisions and edits — 2026-11-23 IST

Drafts and active blocks can be edited; each save adds a revision with reason `edit`, effective
from today. A save that changes nothing adds no revision. The kind can't change. Editing an
active block's duration recomputes its end date from the original start date. The block's name
follows the latest revision. Event: `block.revised` with the new version.

### 42. Re-run — 2026-11-23 IST

Re-run (SPEC §6) is offered for active and archived blocks, not drafts. It copies the original
(v1) or latest revision into a new draft with reason `rerun`, the same name, and
`origin_block_id` pointing back. Event `block.rerun` on the new block.

### 43. Import details — 2026-11-23 IST

- Matching (SPEC §4) uses Jaro-Winkler similarity on normalised names and aliases, threshold
  0.8, best 3 suggestions. Archived items are matched too (with a warning); merged items are
  not, since their names live on as aliases of the target.
- "Create new" asks for tags and, for exercises, log type and per side. The kind is not asked:
  it follows from the block's kind.
- Mapping a name saves the file's spelling (trimmed) as an alias of the chosen item, so the next
  import matches it.
- Imports over 256 KB are refused. Preview, reject and confirm are stored in `imports` with
  `import.previewed`, `import.rejected` (also for invalid files) and `import.completed`.
- Confirming the same import twice returns the first result.

### 44. Library CSV import — 2026-11-23 IST

The CSV import (SPEC §4 columns) previews every row as new, already in the library, or error.
Confirm creates the new rows (source `import`) and skips the others; it never updates existing
items. Lists use `;`, `per_side` accepts true/false, yes/no, y/n or 1/0, an empty `log_type` means
`weight_reps`.

### 45. Export events and file name — 2026-11-23 IST

A block export downloads `<block-name>-v<version>.json` with the block's current name. The
`export.created` event is kept for the M8 data export; downloading one block's JSON writes no
event, since it changes nothing.

### 46. Settings defaults in code — 2026-11-23 IST

Until Settings exists (M9), `day_end_hour` is 3 and `block_end_reminder_days` is 7 when the
`settings` table has no row (`apps/server/src/settings.ts`). The block screens read today's
date on the server with this rule.

### 47. Day plans are made when needed — 2026-11-23 IST

Day plans (SPEC §5.3) for each active block are created or brought up to date whenever Today is
read, up to today + 14 days or the block's end. Until M5 adds the nightly job, nothing else makes
them. When the revision in force changes, plans for future dates are replaced. Today's plan is
replaced only while nothing is logged on it, so slots already logged keep their plan. An old plan
is never deleted: it gets `superseded_by_id`. Opening a past date that has no plan makes one from
the revision in force on that date. Generated plans write no event, since they only follow from
revisions, and revisions already have events.

### 48. Who can log what, until M5 — 2026-11-23 IST

- New logs go on the active block, for a date inside its range and not in the future. Archived
  blocks accept corrections (new versions of existing logs) only (SPEC §5.5).
- The date picker on Today opens any past date. Until M5, a log for a past date keeps the status
  the user chose (`done`, `swapped` or `skipped_intentional`). M5 adds `missed`, `late_logged`
  and the lock.
- Logging a different item than planned as `done` is refused; it has to be a swap.
- A workout log needs an exercise. Sets need the fields for the exercise's log type: weight and
  reps, reps (added weight optional), seconds, or metres (seconds optional).

### 49. One-tap Done and Fill session — 2026-11-23 IST

For skincare and diet, Done logs the slot as planned. For a workout slot, Done logs last time's
sets when there are any (the tap is the confirmation SPEC §5.6 asks for), and otherwise opens the
log sheet. Fill session asks first, then logs every unlogged slot in the session that has earlier
values. Slots with no earlier values are left for the user.

### 50. Versions, edits and deletes — 2026-11-23 IST

Editing a log adds a version with `supersedes_id` and writes `log.edited`. Removing one adds a
deleted version and writes `log.deleted` (an event type beyond the spec's list). The current log
of a slot is the latest `logged_at` among versions nobody superseded (SPEC §5.11). A swap also
writes `swap.logged`. Extra-session entries are separate logs (`session_key` `extra`, no slot
key), one chain each.

### 51. Prefill details — 2026-11-23 IST

Prefill leaves out the same block's logs on the date being logged, so editing today's log shows
the time before, not itself. Sets come from the latest full-detail log of the item in any block.
If the latest log was sets-only, its set count is shown too. Today's response carries prefill for
every planned exercise, so the log sheet works offline. The swap list carries prefill for its
options.

### 52. Workout counting rules for analysis — 2026-11-23 IST

`workoutCounts` in `packages/shared/src/logging.ts` is what M8 builds on (acceptance test 7):

- weekly sets count working, drop and superset sets, plus the set count of sets-only logs;
- volume is kg × reps over the same sets of full-detail logs, with reps doubled for `per_side`
  exercises;
- PR candidates are those same sets;
- warm-ups count in none of them.

### 53. Swaps and extra sessions — 2026-11-23 IST

- The swap list (SPEC §5.8) needs a connection. Offline, the sheet says so.
- It shows up to 100 items, with equipment chips built from the options.
- A skincare swap is logged as soon as the product is picked. Workout and diet swaps open the log
  sheet.
- Extra sessions take a name, with suggestions per kind. A workout extra needs an exercise and
  its sets, skincare can name a product, and diet takes free text with staple quick-picks.
- The diet photo button arrives with the journal in M6.

### 54. Offline store — 2026-11-23 IST

- Dexie database `replan` has an `outbox` table, holding each write with its ULID and a preview of
  the saved log, and a `cache` table, holding the last Today response per date.
- Writes are sent in order: on start, when the device comes online, every 30 seconds, and right
  after queuing.
- A write the server refuses (4xx) stays in the outbox, marked with the reason, and Today shows
  it with Dismiss. Other failures leave it queued for the next try.
- Library search and swap lists aren't cached. The block-end banner on Today uses
  `block_end_reminder_days`; the push notification comes in M9.

### 55. Late logs and missed rows — 2026-11-23 IST

Amends #48 now that M5 is built.

- A log for a past date that fills a gap (no log yet, or a `missed` or `paused` row) is stored as
  `late_logged` and written as event `log.late`. Skipping on purpose stays
  `skipped_intentional`. A correction of a late log stays `late_logged`.
- A new log on a slot that already has a current log becomes that log's next version, even
  without `supersedes_id`. That is how a late log replaces the missed row.
- Missed and paused rows can't be removed (409 `not_a_log`); a log can be written over them.
- Archived blocks still take corrections only; a late log on one gets 409 `block_archived`.
- A swap's stored status is `late_logged` when late; the actual item still shows the swap.

### 56. Closing days — 2026-11-23 IST

- Days close when Today is read and every 15 minutes in the server (first run at start). Each
  block's progress is kept in settings key `state.days_closed_through`, so a day closes once.
- The job uses the time zone of the latest event, else `DEFAULT_TZ`, for "today".
- A closed day writes one row per unlogged slot with an empty payload and the event `day.closed`
  `{ date, status, slots }` (a new event type).

### 57. Pauses — 2026-11-23 IST

- Only an active block can be paused, one open or planned pause at a time (409
  `already_paused`). The start is today or later; the end, when given, is on or after it.
- Resume ends the pause yesterday. Resuming a pause that hasn't started cancels it.
- Pushing the end back: a pause with an end date and `extend_end` moves the block's end at once;
  otherwise Resume can do it (`extend_end` on resume). The block's end never moves twice for the
  same days. Revisions keep the added days.
- Pause all skips blocks that already have a pause, and pauses only the kinds asked for (all
  active blocks by default). Pause and resume need a connection. Events `block.paused` and
  `block.resumed`.

### 58. Lock — 2026-11-23 IST

- `blocks.lock_through` is set by Replan in M7. Until then nothing sets it, so nothing is locked.
- On a locked date Today hides Done, Swap, Skip, Log and extra sessions for unlogged slots and
  says the day is locked; Edit still works. Corrections there add `after_lock: true` to
  `log.edited` and `log.deleted`.

### 59. Default-change prompt — 2026-11-23 IST

- Settings key `swap_prompts` holds mode and threshold per kind; defaults are workout total 3,
  skincare consecutive 3, diet total 3.
- Counts use the slot's current logs with `logged_at` after the last answer for the slot, so
  Not now starts the count again. Never stops prompts for that slot of that block.
- No new prompt while one is waiting for the slot. Events `swap_prompt.shown` and
  `swap_prompt.answered` (new types).
- Yes writes revision `default_change`, effective tomorrow, setting the item as the default of
  that slot key in every day the session appears. Day plans from tomorrow are rebuilt.
- Answering needs a connection. Answering twice is a no-op.

### 60. Prompts on Today — 2026-11-23 IST

- Waiting prompts show at the top of Today on any date, with Yes, Not now and Never for this
  slot. They appear after the swap syncs.

### 61. Today response defaults — 2026-11-23 IST

- `paused`, `prompts`, `lockThrough`, `pause` and `pauses` default when missing, so a Today
  response cached offline before M5 still opens.

### 62. Journal posts — 2026-11-24 IST

- A post's block must have started. Its date runs from the block's start to its end date, or to
  today while it has none or the end is still ahead. Drafts (and queued blocks) take no posts;
  dates outside get 409 `outside_block`.
- Posts are never removed. Text can be edited, in place, with the old text in the
  `journal.edited` event (SPEC §8). Text can be cleared only while the post has a photo.
- Posts are created through the outbox with the client's ULID, so they work offline and are
  saved once. Text is up to 5,000 characters; a post holds up to 20 photos per request.

### 63. Photo upload — 2026-11-24 IST

- The post carries each photo's metadata (ID, taken time, coordinates, camera, lens, original
  size), and creates photo rows with `upload_status = pending`. The phone then sends each file
  with `PUT /api/photos/:id` as a raw JPEG body (20 MB at most).
- The phone already rounds coordinates to 2 dp before sending; the server rounds again.
- The upload queue (Dexie `uploads`) waits until the post has left the outbox, then sends one
  photo at a time: on start, when online, after a sync and every 15 s. Failures wait 5 s, 10 s,
  20 s … up to 30 minutes. A 400, 413 or 415 marks the photo refused.
- The server turns photos upright from their EXIF orientation, then re-encodes at quality 85
  (at most 2560 px), which drops all metadata; thumbnails are 400 px at quality 80. Files go
  under `DATA_DIR/photos/YYYY/MM/<id>.jpg` and `<id>.thumb.jpg` by upload month. Sending the
  same photo again is a no-op.
- Photos are served with `Cache-Control: private` so only this browser caches them.
- The 2560 px limit is a constant until Settings arrive in M9.

### 64. Photo archive — 2026-11-24 IST

- New column `photos.archived_at` (SPEC §8 says photos can be archived; the table had no
  field for it). Archived photos stay on disk and in the database, and drop out of posts and the
  timeline. There is no un-archive screen yet.

### 65. Timeline — 2026-11-24 IST

- `GET /api/timeline` returns 14 days per page (`days`, up to 60), newest first, with
  `nextBefore` for the next page until the first date anything happened.
- It shows current log versions except the `missed` and `paused` rows; those are on Today's
  plan-vs-actual view, which "Plan vs actual" opens for the day.
- Block events shown: started, paused, resumed, archived and plan changed.
- Metric entries appear on their local date (day-end hour applied). A kind or block filter hides
  them, as metrics are outside blocks. "Posts only" and "Photos only" show only posts.
- Posts still in the outbox show at the top as "not synced"; photos still uploading show the
  local image with an "Uploading" badge.

### 66. Diet photo button — 2026-11-24 IST

- On the diet log sheet, Photo creates a journal post on the same block and date with the
  photos and no text, at once. It doesn't wait for the log to be saved.

### 67. Metrics — 2026-11-24 IST

- Names are unique among non-archived metrics, after `normalizeName`. The kind can't change
  after creation; name, unit, scale bounds and reminder can.
- Scales take whole numbers between min and max; numbers take any finite value (a comma works
  as the decimal mark on entry); text takes up to 2,000 characters.
- Archived metrics take no new entries but keep their history; corrections still work.
- An edited entry keeps the original `logged_at`, so it stays on its day.
- Reminders are stored (`none`, `daily` at a time, or `weekly` on a day at a time);
  notifications come in M9.
- Entries go through the outbox. Definitions need a connection.

### 68. Outbox kinds — 2026-11-24 IST

- Outbox entries carry a `kind` (`log`, `post` or `metric`); entries saved before M6 have none
  and count as logs. Dexie schema version 2 adds the `uploads` table.

### 69. Replan pending changes — 2026-11-24 IST

- Counted per active block since that block's last **completed** Replan (a failed one doesn't
  reset the count). Before the first one, everything since the block started counts.
- One item per log, by its current version and `logged_at`: swapped, missed, skipped on
  purpose, late-logged, extra session; a diet meal with text and no estimate counts as a meal
  to estimate. Plus `block.paused` and `block.resumed` events, and revisions with reason `edit`
  or `default_change` (building, importing or re-running a block is not a change).
- A Replan includes the active blocks with at least one pending change; only those are locked
  and get a proposal. With none, the server answers 409 `nothing_pending`.

### 70. Sending, running and retrying — 2026-11-24 IST

- Order of checks: the cost cap first (SPEC §7 step 2), then whether an AI is configured (503
  `ai_unavailable`), then whether a request is still running (409 `replan_running`: one at a
  time). None of them locks anything.
- The request row is written as `received` with the 202; the AI call runs after the response
  is sent. `sending` is never stored: the client's "sending" state is the request in flight.
- `lock_through` never moves back: an existing later lock is kept.
- The AI is called once more when its reply isn't the expected JSON shape, and also when it
  declines or is cut off (`refusal`, `max_tokens`). Other errors (network, API) fail at once;
  the SDK already retries those twice. Tokens from every attempt count toward the cost.
- `POST /api/replan/:id/retry` runs a failed request again with the same lock, after the same
  checks. The payload is rebuilt from the current data.

### 71. Replan revisions and day plans — 2026-11-24 IST

- Accepting a proposal that changes at least one day plan writes one revision (reason
  `replan`, effective today, the latest definition copied unchanged, new column
  `block_revisions.replan_proposal_id`, migration `0004_replan_revision`). The new day plans
  point to that revision and to the proposal. Accepting only estimates, or nothing, writes no
  revision.
- Replan revisions never generate plans: plan generation uses the latest non-`replan`
  revision in force.
- Replan day plans stay as they are until a later revision (an edit or a default change)
  replaces the definition; then future dates, and today while unlogged, regenerate from it
  and the Replan change on those dates is gone.
- Moves mark the moved session or slot with `moved_from` (the old date); Today shows "Moved
  from …".

### 72. Validating and applying changes — 2026-11-24 IST

- Besides SPEC §7: the session and slot must exist on that date's plan; a move's target date
  must be today or later, inside the block, outside any pause, and must not already have that
  session (or slot); swaps need a slot and a different item than planned; guidance changes
  need a slot. Item names match names and aliases after `normalizeName`.
- Two changes on the same date and session (or slot): the later one is dropped as a conflict,
  so any subset can be applied on its own.
- "Today's changes touch only unlogged slots" uses logs made before the request was sent. A
  slot logged after it was sent shows the change **flagged** (worked out when the proposal is
  read, so it also covers logs that sync while the review screen is open).
- **Accept** applies every change that isn't flagged. **Accept selected** applies the ticked
  ones, flagged included, with any edits (a different allowed item for a swap, a different date
  for a move, checked like the original). Status: `accepted`, or `edited` when some changes
  were left out or edited.
- When deciding, each change is checked again: a date that has passed, a slot logged today
  before sending, a block no longer active, or a plan that no longer fits skips that change;
  the rest still apply. `decision` stores the action, the applied, skipped (with reasons),
  unticked and edited changes, and the revision.
- Validation errors from estimates for meals that weren't listed go on the diet block's
  proposal; reply blocks that weren't in the request go on the first proposal.

### 73. No amounts in AI guidance — 2026-11-24 IST

- SPEC §1 keeps dosage out of blocks. Besides dosage keys anywhere in a change, a guidance
  change whose text has an amount ("200 g", "500 kcal", "3x10", "2 sets") is dropped.

### 74. Model, price table and the API call — 2026-11-24 IST

- Default model `claude-sonnet-5-5` (SPEC §2 asks for a current Sonnet); `AI_MODEL` overrides
  it.
- The call uses the Messages API with a structured output (`output_config.format` from the
  zod schema in `packages/shared/src/replan.ts`), streamed so a long reply can't time out,
  `max_tokens` 16,000. Photos go as base64 JPEG image blocks before the JSON text.
- No server-side fallback model: a refusal is treated like an unreadable reply (retried once,
  then failed), which keeps the cost table simple.
- Price table in `apps/server/src/config.ts`, in GBP per million tokens: the USD list prices
  at 0.80 GBP per USD (Sonnet 5.5 £1.60 in / £8.00 out). `AI_PRICE_INPUT_GBP_PER_MTOK` and
  `AI_PRICE_OUTPUT_GBP_PER_MTOK` override it; a model not in the table is priced like the
  dearest entry, so the cap errs on the safe side.
- The cap is per calendar month in the time zone of the request, from the summed `cost_gbp`
  of every request, failed ones included. "Reached" means spent ≥ cap, so a cap of 0 turns
  Replan off.

### 75. Stand-in AI for development and e2e — 2026-11-24 IST

- `AI_MOCK=1` (refused in production) replaces the AI with a scripted one: it swaps the first
  upcoming slot that has another allowed item and rates every listed meal "partly",
  400–600 kcal. The Playwright server runs with it. Unit tests inject their own replies
  through `AppDeps.replanAi`.

### 76. Older undecided proposals — 2026-11-24 IST

- Sending a new Replan closes proposals still pending from earlier requests: status
  `rejected`, decision `{ action: 'superseded', by_request_id }`, with a `proposal.decided`
  event. Their changes were worked out from plans the new request replaces.

### 77. Diet estimates — 2026-11-24 IST

- Estimates are stored in the proposal as changes of type `estimate` (one per meal log), so
  they can be ticked like the rest; they are shown as rating chips and kcal ranges.
- Accepting one adds a version of the meal log with `value_source = ai_estimate` and
  `ai_estimate`, keeping the meal's `logged_at` (it stays on its time on the timeline). The
  event is `log.edited` with `source: 'ai_estimate'`. If the meal was edited after the request,
  the estimate is flagged and skipped.
- A later correction of the meal is a manual version without the estimate; it then counts as a
  meal to estimate again.

### 78. Replan payload — 2026-11-24 IST

- Day plans from today to today + 14 (inside the block); today's slots carry their log status.
  Actuals cover today − 14 to today. Alternatives are listed per `session/slot` key, up to 30,
  by name.
- Meal photos: uploaded, not archived, from the diet block's posts dated in the pending window
  (or the last 14 days), newest 6, re-encoded to at most 1024 px JPEG (no metadata). The stored
  `request_payload` keeps the photo IDs, not the images.

### 79. Analysis range and filters — 2026-11-24 IST

- Default range: the 12 weeks (84 days) up to today. Weeks start on Monday.
- One request (`GET /api/analysis`) returns every view for the filters; exercise history
  (`/api/analysis/exercises/:id`, all blocks, all time) and block comparison
  (`/api/analysis/compare?block_ids=…`, each block over its own dates up to today) have their
  own endpoints.
- The block and purpose-tag filters apply to everything except metrics, which are outside
  blocks; the date range applies to everything. Drafts never show.
- Paused periods show as shaded weeks on bar charts and shaded date ranges on line charts.

### 80. What the views count — 2026-11-24 IST

- Adherence counts planned slots (extra sessions aren't planned). Today's slots count once
  they are logged; unlogged ones count as missed once the day closes.
- Weekly sets and volume count every primary muscle of the exercise in full (a leg press with
  quads and glutes adds to both). An exercise with no primary muscles counts as "other".
- PRs use full-detail `working` sets only, as SPEC §9 says, so drop and superset sets set
  no PRs (they still count for volume). Ties on weight go to more reps.
- Exercise history shows the heaviest non-warm-up set per logged session; sets-only sessions
  appear in the table without a weight.
- Swap rate per block: swapped slots over logged slots (done, swapped, late; skips left
  out). Prompt answers count by when they were answered; unanswered prompts as "waiting".
- Skincare streaks: consecutive days on which every slot of the session was done, swapped or
  logged late; paused days and days without rows are skipped, not breaks. "New products" are
  items first used in the range, through a swap, and never used in a skincare block before.
- Diet: ratings come from accepted Replan estimates; meals without one count as "no
  estimate". The kcal band is the sum of each day's meal ranges. A staple counts on a day when
  its name appears in a meal's text (quick-picks add the name) out of the days with any meal.
- Metrics: numbers get a trailing 7-day average over calendar days; scales show as dots on
  their own min–max axis; text metrics aren't charted.
- Replan: changes are counted per kind as accepted, edited (accepted with an edit) or rejected
  (rejected proposals, superseded ones and unticked changes); pending ones are left out of the
  shares. Cost per month uses the UTC month of `sent_at`.

### 81. Charts — 2026-11-24 IST

- Plain SVG charts in `apps/web/src/components/charts.tsx`, no chart library: a single-series
  bar chart and a line chart, each with a tap/hover tooltip and one y-axis. Colours follow the
  dataviz reference palette (blue first series, orange second) with light and dark steps. Two
  series always get a legend. Views with several things to compare (muscles, exercises) pick
  one at a time instead of stacking colours; the rest are tables.

### 82. Export format — 2026-11-24 IST

- `POST /api/exports` builds the ZIP on the server and keeps it under `DATA_DIR/exports/`;
  `GET /api/exports/:id` hands it over once and deletes it. Exports nobody downloads are removed
  after a day. Each one writes `export.created` (with the file name, size and photo count).
- CSVs: UTF-8 with BOM, CRLF, a header row with the database column names, RFC 4180 quoting.
  Timestamps stay UTC ISO strings next to each row's `tz`; dates are `YYYY-MM-DD`. Booleans
  are 0/1 as stored. JSON columns stay JSON text, except `slot_logs`, whose payload and AI
  estimate are also flattened into columns (`set_count`, `sets`, `text`, `notes`, `ai_*`).
- `slot_logs`, `metric_entries` and `day_plans` come as latest versions plus `_history`
  files; every other table in full. `sets.csv` has one row per set of the latest workout logs
  (done, swapped, late); a sets-only log gives one blank row per counted set.
- `blocks/*.json` is each block's latest revision in the import format; a re-used file name
  gets the end of the block ID.
- "Include photos" adds the stored (already stripped) JPEGs under `photos/`, uncompressed.
- A `README.txt` describes the files.

### 83. Export leaves out auth tables — 2026-11-24 IST

- `credentials`, `recovery_codes` and `sessions` are not exported: they hold passkey keys,
  code hashes and session token hashes, and the export is a file that leaves the server.

### 84. Settings — 2026-11-24 IST

- Each user setting is one `settings` row keyed by its name (`day_end_hour`,
  `block_end_reminder_days`, `swap_prompts`, `purpose_tags`, `notifications`,
  `photo_max_edge`), validated by `userSettingsSchema` in `packages/shared/src/settings.ts`. A
  missing or invalid stored value reads as the default.
- Ranges the spec leaves open: day end 00:00–06:00; block-end reminder 1–60 days; swap-prompt
  threshold 1–50; up to 50 purpose tags, unique ignoring case; largest photo edge 640–4096 px
  (default 2560, used by the phone before upload and by the server when re-encoding).
- `PATCH /api/settings` changes only the keys sent and writes one `settings.changed` event with
  each key's old and new value; an unchanged value writes nothing.
- The AI cap is shown, not edited: it stays `AI_MONTHLY_CAP_GBP` on the server, next to this
  month's spend.
- The phone keeps the photo size and purpose tags in `localStorage` so they work offline.

### 85. Web Push storage — 2026-11-24 IST

- Web Push uses the `web-push` library with a VAPID key pair made on first use and kept in
  `settings` as `push.vapid`; browser subscriptions are kept as `push.subscriptions`. No new
  table, so no migration. The VAPID subject is `ORIGIN`.
- Subscription endpoints and keys are capability secrets, so every `push.*` row is left out of
  the export, and events record only the push service's host and the device count.
- A subscription the push service answers 404 or 410 for is removed.
- Permission is asked only from Settings, on a tap (SPEC §6; iOS requires a tap). On iPhone the
  Settings screen explains that push needs the Home Screen app.

### 86. Reminders — 2026-11-24 IST

- Times in Settings (defaults): AM skincare 07:30, PM skincare 21:30, workout 18:00, meals
  20:30, block ending 09:00; metric reminders on (each metric's own daily or weekly time). A
  cleared time turns that reminder off.
- The server checks every minute in the phone's last known time zone. A reminder fires once per
  local date, at its time or up to 2 hours later (after a restart), and only when something is
  still to log: AM/PM skincare count slots in sessions whose name or key says am/morning or
  pm/evening/night/bedtime; workout and meals count unlogged slots in today's plan; paused
  blocks are skipped; a metric is skipped once it has an entry today.
- The block-end reminder is sent once per block and end date (a new end date after a pause is
  told again), at the block-end time, when the block enters `block_end_reminder_days`.
- Messages expire after 4 hours at the push service. Each send writes `notification.sent`.

### 87. Backups and monitoring — 2026-11-24 IST

- The snapshot is made inside the container with SQLite's online backup API
  (`dist/cli/backup.js`), the same result as `sqlite3 .backup` without installing sqlite3 on
  the host, then checked with `PRAGMA integrity_check`.
- Encryption is rclone's `crypt` remote over any storage (object storage or the PC over
  Tailscale). Files: `db/daily/tracker-YYYY-MM-DD.db.gz`, plus `db/weekly/tracker-YYYY-Www.db.gz`
  on Sundays; 14 daily and 8 weekly are kept. Photos go to `photos/` with `rclone copy`, which
  only sends new files and never deletes.
- `scripts/restore.sh` checks a copy in the app image with no network; `--apply` replaces the
  live file after a typed confirmation and keeps the old one. A monthly restore test runs from
  cron.
- `scripts/monitor.sh` pings `HEALTHCHECK_URL` every 5 minutes, or `/fail` when `/api/health`
  fails or the disk is over 80%. The backup pings `BACKUP_HEALTHCHECK_URL` if set, else the same
  check.
- Host script settings (`BACKUP_REMOTE`, `BACKUP_HEALTHCHECK_URL`) live in `.env` with the rest;
  the app ignores them.

### 88. What M9 leaves to Puneet — 2026-11-24 IST

- The server setup, the real-iPhone test and acceptance test 18 (unreachable outside the
  tailnet) need Puneet's hands. `deploy/SETUP.md` gives each step with a check. They stay "not
  started" in `PROGRESS.md` until Puneet reports the results.

### 89. Public SSH stays open — 2026-11-30 IST

- Puneet's choice, changing SPEC §10 ("SSH is reachable only over Tailscale"): ufw also allows
  OpenSSH from anywhere, so the server can be reached without Tailscale. Tailscale is only
  required for the app.
- SSH accepts keys only (password, keyboard-interactive and root logins are off). The app is
  unchanged: 8080 on 127.0.0.1, HTTPS only on the tailnet with `tailscale serve`.

### 90. Import guides live in `docs/import/` — 2026-12-14 IST

- Guides for preparing import files outside the app go in `docs/import/`. The first is the
  skincare product guide for the library CSV import. There is no separate template CSV: the
  guide ends with the exact header line and an example row (Puneet, 2026-12-14).
- Its tag scheme (one product-type tag per product, actives, optional `am`/`pm`, British
  `moisturiser`) is a suggestion for Puneet's own data, not a rule the app enforces.

### 91. One-command deploy script — 2026-12-14 IST

- `scripts/deploy.sh` sits with the other host scripts (and shares `scripts/lib.sh`), not in
  `deploy/`, which holds the Docker and setup files. It needs no sudo.
- Order: refuse on a second concurrent run (`flock`), off `main`, or with edited tracked
  files; `git pull --ff-only`; re-run the freshly pulled copy of itself; build the image while
  the old app serves; snapshot the database; `docker compose up -d app`; wait for Docker's
  `healthy` and `/api/health` reporting the new commit; prune old images.
- "What is running" comes from `/api/health`'s version (`<pkg>+<commit>`), not from the old
  checkout, so a rerun after a failed deploy still snapshots before migrating, and a rerun
  with nothing new does nothing.
- Pre-deploy snapshot: `data/backups/pre-deploy-<old commit>.db`, made with the same
  `dist/cli/backup.js` as the nightly backup, last 3 kept, only when the code changed. A
  snapshot failure stops the deploy if the old app was healthy; if it wasn't, the deploy goes
  on with a warning (the deploy may be the fix).
- No automatic rollback: migrations only go forward, so going back is a documented manual
  step (`deploy/SETUP.md` → Updates → If a deploy fails).
- The script prints a `PROGRESS.md` Deployments row; the deployment is logged by a Claude
  thread from what Puneet pastes back, since the server can't push.
- `.gitattributes` keeps `*.sh` at LF endings, because the repo is now also cloned on Windows.

### 92. Restore-test failures alert — 2026-12-14 IST

- `scripts/restore.sh` sends a `/fail` ping to `BACKUP_HEALTHCHECK_URL` (else
  `HEALTHCHECK_URL`) on any failure, so the monthly cron restore test emails instead of only
  writing `logs/restore.log`. Success sends no ping, so it never hides a failed nightly backup.
- `deploy/SETUP.md` step 14 now creates the rclone remotes with `rclone config create`
  (B2 as the worked example, S3-compatible or SFTP as alternatives), generates the crypt
  passwords, and adds a check that the saved passwords decrypt the backups.
- Removing the passwordless sudo rule added at setup is `deploy/SETUP.md` step 18, done after
  backups and cron, since only installing rclone needs sudo.

### 93. Block builder copy actions and pickers — 2026-12-14 IST

- The copy actions live only in the builder's form state; the stored and exported definition
  format is unchanged (no "same as Monday" reference in the JSON). A copied day is a set of
  independent sessions, so editing one day later never changes another.
- **Duplicate** puts the copy right after the original, named "<name> copy" with no key, so
  the save derives a new unique key from whatever name it ends up with (rename to PM → `pm`).
- **Copy to other days** (one session) appends to each chosen day and keeps the session key,
  so "AM" is the same session key every day; if that day already has the key, a new one is
  derived. **Copy all of <day>** replaces the chosen days' sessions, with a warning naming the
  days that lose sessions; nothing is saved until Save, so leaving the page undoes it.
- Slot keys are kept in copies (unique within a session already).
- Tag suggestions show as tap-to-add chips instead of a `<datalist>`, which iOS Safari only
  shows once typing starts. Chips: the kind's library tags not yet on the slot, prefix
  matches first, then by item count, 12 shown before "Show all".
- The default item is picked from an inline list rather than a native `<select>`: it shows
  each item's tags and the match count, and keeps search and "Show all (ignore tags)". Up to
  100 items are listed; search narrows beyond that.
- For a block where every day is the same, the "Every day" pattern stays the simplest choice;
  the copy actions are for weekly blocks with some differences between days.

### 94. Replan removed completely; migrations run with foreign keys off — 2026-12-16 IST

- Puneet approved the overhaul to a personal skincare and health tracker on 2026-12-15 and
  asked for Replan to be **deleted, not hidden**. This reverses SPEC §7, principle 3, §5.5's
  lock, M7 and acceptance tests 10, 11, 12 and 17; SPEC.md is updated to match.
- Removed: `apps/server/src/replan/`, the Replan screens and button, `packages/shared/src/replan.ts`,
  `@anthropic-ai/sdk`, every `AI_*` and `ANTHROPIC_API_KEY` setting, the Replan part of
  Settings and Analysis, and the e2e spec.
- Migration `0005_remove_replan` drops `replan_requests` and `replan_proposals`,
  `blocks.lock_through`, `block_revisions.replan_proposal_id`, and `day_plans.source` and
  `replan_proposal_id`; revisions with reason `replan` become `edit`, and `replan.*` and
  `proposal.decided` events are deleted. Day plans that Replan wrote stay as they are (they
  are past or will be regenerated).
- Without the lock, a late log is refused only on an archived block (`block_archived`).
- SQLite can't drop a column that a foreign key references, so drizzle-kit rebuilds those
  tables, and the rebuild fails inside a migration with foreign keys on. Migrations run in one
  transaction, where `PRAGMA foreign_keys` can't change, so `openDb` now turns foreign keys
  off, migrates, runs `PRAGMA foreign_key_check` (any broken reference stops the start-up
  with an error, before the app serves anything) and turns them back on.

### 95. Workout and diet removed with their data — 2026-12-16 IST

- Puneet's words (2026-12-15): "Remove all existing data for those two types, including the
  database entries, so all the hundreds of exercises." Skincare, metrics, journal posts on
  skincare blocks and auth are kept. Reverses the workout and diet parts of SPEC §1–§6, §9,
  §11 (exercise seed) and acceptance tests 6 and 7; SPEC.md is updated to match.
- Kinds left: block kind `skincare`, library kind `product`, library sources `user` and
  `import` (seeded rows that remain become `user`). Supplements and cycle come next.
- Migration `0006_remove_workout_diet` deletes, in one transaction: blocks of kind `workout`
  and `diet` with their revisions, day plans, pauses, logs, swap prompts, journal posts and
  photo rows; library items of kind `exercise` and `staple` (the seeded exercises included);
  events about any of those rows (by `entity_id` or `payload.block_id`); block imports of
  those kinds. References to deleted rows (`queued_after_block_id`, `origin_block_id`,
  `merged_into_id`) are cleared first. It strips `sets`, `set_count` and `text` from log
  payloads, drops `slot_logs.detail_level`, `value_source` and `ai_estimate`, and removes
  the workout and diet keys from the `swap_prompts` and `notifications` settings.
  `metric_entries.value_source` stays (metrics are kept as they are).
- This deletes data and can't be undone from inside the app: the PR asks Puneet to copy the
  database before deploying. `deploy.sh` also snapshots it to
  `data/backups/pre-deploy-<commit>.db`.
- Photo **files** of deleted posts stay on disk (a migration shouldn't touch files). A new
  CLI, `node dist/cli/prune-photos.js [--dry-run]`, deletes `.jpg` files under the photo
  folder that no `photos` row points at; it is run by hand after the deploy.
- A log payload is now `{ schema_version, notes }` and not strict, so `sets` or `text` from
  an app version still cached on the phone are dropped instead of refused; an outbox entry's
  old `detail_level` is accepted and ignored. Otherwise a queued offline log from the old
  version would never sync.
- The swap-prompt default for skincare stays `consecutive`; `total` mode is kept as a setting
  (acceptance test 8 now runs in that mode).
- Export: `sets.csv` is gone; logs keep a `notes` column.

### 96. Reminders and push notifications removed — 2026-12-16 IST

- Puneet (2026-12-16): "I don't want any reminders … Remove the reminders mechanic for now, we
  can revisit later." The app is a checklist. Reverses SPEC §5.2's push at block end, §6's
  notification settings and Web Push, §8's metric reminders and that part of M9.
- Removed: the server `push/` module (VAPID keys, subscriptions, `runReminders`, the
  every-minute reminder job, `/api/push/*`), `web-push`, the service worker's `push-sw.js`,
  the Notifications and Reminder times sections in Settings, and each metric's reminder.
  `/api/settings` moved to `apps/server/src/settings-routes.ts` and now returns
  `{ settings }` only.
- Migration `0007_remove_reminders` deletes the `notifications` and `push.*` settings rows
  (the server's push keys and the phone's subscription) and drops
  `metric_definitions.reminder`. Coming back to reminders later means a new key pair and
  turning notifications on again on the phone.
- Kept: the "ending soon" banner on Today (`block_end_reminder_days`), which shows in the
  app and sends nothing. Its Settings label is now "“Ending soon” on Today (days before)";
  the setting key is unchanged so no data moves.
- The block builder's rules hint says "notes for yourself" instead of "reminders".

### 97. The app keeps its name — 2026-12-16 IST

- Puneet (2026-12-16): don't rename the app, the GitHub repository (`Anahem/rePlan`) or the
  server folder (`/srv/tracker`). This replaces the planned rename to "tracker" (and the third
  overhaul PR): `APP_NAME`, package names (`@replan/*`), cookies, storage keys and docs stay.

### 98. Supplements and cycle blocks, plain-text doses, no "ending soon" banner — 2026-12-16 IST

- Approved by Puneet on 2026-12-15: two new block kinds, `supplements` and `cycle`, sharing
  **one library list**: both use the new library kind `supplement` (same fields as products:
  brand, notes). Skincare keeps `product`. One active block per kind still holds, so a
  skincare, a supplements and a cycle block can run at the same time.
- **Dose** (reverses SPEC principle 1 for this one field): any slot, of any kind, may have
  `dose`, free text up to 120 characters ("2 capsules", "250 mg", "0.5 ml"). The planned
  dose is copied into each day plan (`plan.sessions[].slots[].dose`), so past days keep the
  dose they had. The dosage-key check still refuses `dosage`, `amount`, `ml`, `mg`-style keys
  and so on; only `dose` and `dose_steps` are allowed.
- **Doses that change during a cycle**, Puneet: "Those can change during a cycle". Two ways:
  - planned changes go in the slot as `dose_steps`: `[{ from_week, dose }]`, weeks counted
    from the block's start date (week 1 = days 1–7), strictly increasing, starting dose
    required. In the builder they are lines like `5: 500 mg`. Pauses don't shift the weeks.
  - an unplanned change is an ordinary edit, which is a new revision effective today (SPEC
    §5.2). Past day plans keep the old dose.
    The scoping doc had proposed revisions with a future effective date instead. Steps were
    chosen because a later edit can't silently drop a scheduled change (two overlapping dated
    revisions would each hold a full copy of the block), and the steps travel with export and
    import.
- **Mark all done** on each Today session logs every open slot (no log, or a missed/paused
  gap) as `done` with its planned item, one outbox entry each; logged slots are left alone.
- Swap-prompt settings are per kind with defaults (consecutive, 3) for the new kinds; a stored
  setting that has only `skincare` keeps it and fills the rest.
- The Skincare analysis view now covers every kind and is called **Streaks & use** (response
  key `routines`, item instead of product).
- The "ending soon" banner on Today and its setting `block_end_reminder_days` are removed
  (Puneet, 2026-12-16, on top of #96). Migration `0008_remove_ending_soon` deletes the stored
  setting. `todayResponse.endingSoon` is gone.
- Extra-session name suggestions: supplements "Extra dose", "Electrolytes"; cycle "Extra dose".
- Supplement import guide: `docs/import/supplements-guide.md` (library CSV with kind
  `supplement`, and a block JSON example with doses).

### 99. The app reloads itself after an update; schema errors say "out of date" — 2026-12-16 IST

- Cause: after the `8216e3c` deploy the iPhone PWA kept running its cached JavaScript. The
  old code still called the removed `/api/replan/pending`, and its zod schema rejected the new
  `/api/today` response. `errorText` turned every non-API error into "Cannot reach the
  server.", so a healthy server looked down.
- The PWA registers with `registerType: 'autoUpdate'`, so a new service worker takes control
  on its own. `main.tsx` now reloads the page once on `controllerchange` (only when a
  controller already existed, so the first install doesn't reload).
- `errorText` now tells errors apart: a `ZodError` gives "This copy of the app is out of
  date. Close it fully and open it again." (`OUT_OF_DATE`); a `TypeError` (fetch failed) or
  an API `http_error` gives "Cannot reach the server."; anything else gives "Something went
  wrong. Close the app fully and open it again."
