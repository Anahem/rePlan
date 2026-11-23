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
