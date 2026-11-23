# Progress

## Current status

- Milestone: M3 – Blocks (done, in pull request; merge to finish)
- Last updated: 2026-11-23 22:20 IST
- Done this session: recorded that M2 merged; built M3: block definition schema, builder, block
  detail with revisions, activate, queue, edit, re-run, archive and auto-archive, JSON export,
  block import with name matching and preview, and library CSV import. Acceptance tests 1, 2
  and 3 pass. Unit, API and end-to-end tests pass.
- Next step: merge the M3 pull request; then M4 – Today and logging
- Blockers: none

## Questions for Puneet

- [ ] none yet

## Milestones

| #   | Milestone           | Status         | Completed  |
| --- | ------------------- | -------------- | ---------- |
| M0  | Scaffold            | done           | 2026-11-23 |
| M1  | Auth                | done           | 2026-11-23 |
| M2  | Data and library    | done           | 2026-11-23 |
| M3  | Blocks              | done (PR open) | 2026-11-23 |
| M4  | Today and logging   | not started    |            |
| M5  | Time rules          | not started    |            |
| M6  | Journal and metrics | not started    |            |
| M7  | Replan              | not started    |            |
| M8  | Analysis and export | not started    |            |
| M9  | Ops and polish      | not started    |            |

## Acceptance tests

| #   | Test                                                                                          | Status      |
| --- | --------------------------------------------------------------------------------------------- | ----------- |
| 1   | Import rejects dosage fields with field path                                                  | passing     |
| 2   | Import name matching suggests, saves alias, re-import matches                                 | passing     |
| 3   | Second active workout block refused unless archived or queued                                 | passing     |
| 4   | Log at 01:30 with day_end_hour 3 belongs to previous date                                     | not started |
| 5   | Unlogged slot becomes missed; inside pause becomes paused, excluded from adherence            | not started |
| 6   | Prefill amber from other block, blank if never logged, nothing saved until confirmed          | not started |
| 7   | Sets-only counts in weekly sets but not volume/PRs; warm-ups in neither                       | not started |
| 8   | Three total workout swaps trigger prompt; Yes creates revision effective tomorrow             | not started |
| 9   | Three consecutive skincare swaps trigger prompt; original resets count                        | not started |
| 10  | Replan unreachable locks nothing; after 202 late logs refused, corrections flagged after_lock | not started |
| 11  | Invalid mocked AI changes dropped and recorded in validation_errors                           | not started |
| 12  | Rejecting a proposal changes nothing; accepting writes linked day plans                       | not started |
| 13  | Uploaded photo stripped of metadata; coordinates rounded to 2 dp                              | not started |
| 14  | Journal post on archived block accepted inside range, refused outside                         | not started |
| 15  | Offline logging syncs once online with no duplicates                                          | not started |
| 16  | Export ZIP opens in Excel, correct dates, one row per set in sets.csv                         | not started |
| 17  | Replan refuses once monthly cost cap reached                                                  | not started |
| 18  | App unreachable from outside the tailnet                                                      | not started |

## Known issues

- E2E tests run on Chromium with an iPhone profile, not WebKit (DECISIONS.md #7). Real-iPhone
  check is part of M9.

## Deployments

| Date | Commit | Changes | Migrations | Result |
| ---- | ------ | ------- | ---------- | ------ |

## Change log (newest first)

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
