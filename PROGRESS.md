# Progress

## Current status

- Milestone: M1 – Auth (done, in pull request; merge to finish)
- Last updated: 2026-11-23 13:20 IST
- Done this session: recorded that M0 merged; built M1: first-run setup with a one-time token,
  passkey (Face ID) sign-in, 10 recovery codes, 30-day sliding sessions, Sign-in & devices
  (add, rename and remove passkeys, list and revoke sessions, make new recovery codes), a
  default-deny API guard, rate limits and `events`. Unit, API and end-to-end tests pass.
- Next step: merge the M1 pull request, then M2 – Data and library
- Blockers: none

## Questions for Puneet

- [ ] none yet

## Milestones

| #   | Milestone           | Status         | Completed  |
| --- | ------------------- | -------------- | ---------- |
| M0  | Scaffold            | done           | 2026-11-23 |
| M1  | Auth                | done (PR open) | 2026-11-23 |
| M2  | Data and library    | not started    |            |
| M3  | Blocks              | not started    |            |
| M4  | Today and logging   | not started    |            |
| M5  | Time rules          | not started    |            |
| M6  | Journal and metrics | not started    |            |
| M7  | Replan              | not started    |            |
| M8  | Analysis and export | not started    |            |
| M9  | Ops and polish      | not started    |            |

## Acceptance tests

| #   | Test                                                                                          | Status      |
| --- | --------------------------------------------------------------------------------------------- | ----------- |
| 1   | Import rejects dosage fields with field path                                                  | not started |
| 2   | Import name matching suggests, saves alias, re-import matches                                 | not started |
| 3   | Second active workout block refused unless archived or queued                                 | not started |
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
