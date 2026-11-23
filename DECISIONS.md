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
