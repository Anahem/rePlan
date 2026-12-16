# Build spec – Personal Tracker App (Phase 1)

## 1. Summary and scope

Build a single-user Progressive Web App (PWA) for iPhone that plans and logs three checklists — **skincare**, **supplements** and a **cycle** (doses that can change over the cycle) — plus free-form **body metrics**. It runs on a small VPS reachable only over Tailscale. It is a personal tracker, customised for one person and never shared. There is no AI.

> **2026-12-15 overhaul (approved by Puneet):** workout, diet and Replan were removed completely, code and data (DECISIONS.md #94, #95). Reminders and push notifications were removed too (DECISIONS.md #96). The app keeps its name (DECISIONS.md #97). Supplements and cycle blocks with a plain-text dose were added on 2026-12-16 (DECISIONS.md #98), and the "ending soon" banner was removed.

**How to use this spec:** it is complete on its own. Build in the order of section 12. Where a detail is not specified, choose the simplest option that respects the principles below, and note the choice in `DECISIONS.md` at the repo root.

**Principles (non-negotiable):**

1. **Blocks define the activity and the planned dose, nothing else.** Block templates hold items, their order and an optional plain-text dose per slot (approved exception, DECISIONS.md #98) — never weights, reps, sets, amounts or macros as separate fields.
2. **Append-only history.** Nothing is overwritten or hard-deleted. Edits create new versions; every action writes an event (section 3).
3. **No AI.** Nothing calls an AI service. Everything works offline and costs nothing (Replan was removed, DECISIONS.md #94).
4. **Single user.** One account, one person. No multi-tenancy, no sharing.
5. **Metric units.** kg, cm, km, seconds.
6. **Built to extend.** New log types and analysis views must be addable without migrating old data (schema-versioned JSON payloads).

**Glossary:**

| Term | Meaning |
| --- | --- |
| Library item | A reusable skincare product or supplement (supplements and cycle share one list), with tags |
| Block | A plan for one area (skincare, supplements or cycle) over a date range or open-ended |
| Revision | An immutable version of a block's definition |
| Session | A part of a day inside a block: "AM", "PM" |
| Slot | An ordered position in a session with a tag rule, optional default item and optional guidance text |
| Day plan | The concrete plan for one block on one date, generated from a revision |
| Slot log | What actually happened in one slot on one date |
| Journal post | Photos and/or text tied to a block and a date, independent of logs |
| Metric | A user-defined measurement (weight, body fat, hair quality) logged outside blocks |

## Working rules for Claude Code (read first)

Keep a written record of every change and of overall progress, so anyone — including a Claude project synced to this repo — can see where the build stands without reading code.

**Files to maintain at the repo root:**

| File | Purpose | Who edits |
| --- | --- | --- |
| `SPEC.md` | This spec | Only with Puneet's approval; every edit is also logged in `PROGRESS.md` |
| `PROGRESS.md` | Current status, milestone and test status, known issues, full change log, deployments | Claude Code, continuously |
| `DECISIONS.md` | Numbered decisions where the spec was silent or had to change, with date and reason | Claude Code |
| `CLAUDE.md` | Short repo guide: how to run, test, migrate and deploy; conventions; a pointer to these files | Claude Code |

**Rules:**

1. At the start of every session, read `SPEC.md`, `PROGRESS.md` and `DECISIONS.md` before changing anything.
2. Every commit that changes code, config, schema or docs includes a matching `PROGRESS.md` change-log entry **in the same commit**. Small related changes in one session can share an entry.
3. Update **Current status** at the end of every session, even if nothing was finished.
4. Update the milestone and acceptance-test tables whenever a status changes.
5. Never rewrite or delete past entries. Corrections are new entries that reference the old one.
6. Log every deployment to the VPS (date, commit, what changed, migrations run, result). Never write secrets, keys or `.env` contents anywhere in the repo.
7. Anything that needs Puneet's decision goes under **Questions for Puneet**. Don't guess on choices that are hard to undo (data model changes, deleting data, security settings); ask.
8. Commit messages start with the milestone, e.g. `M3: block import matching`.
9. Dates use ISO format with time zone, e.g. `2026-12-02 14:30 IST`.

**`PROGRESS.md` template:**

```markdown
# Progress

## Current status
- Milestone: M3 – Blocks (in progress)
- Last updated: 2026-12-02 14:30 IST
- Done this session: ...
- Next step: ...
- Blockers: ...

## Questions for Puneet
- [ ] ...

## Milestones
| # | Milestone | Status | Completed |
|---|-----------|--------|-----------|
| M0 | Scaffold | done | 2026-11-30 |

## Acceptance tests
| # | Test | Status |
|---|------|--------|
| 1 | Import rejects dosage fields | passing |

## Known issues
- ...

## Deployments
| Date | Commit | Changes | Migrations | Result |
|------|--------|---------|------------|--------|

## Change log (newest first)
### 2026-12-02 – Block import name matching
- What: normalisation and fuzzy suggestions in packages/shared/matching.ts; import preview UI
- Why: SPEC §4 import flow
- Tests: unit tests for matching; acceptance test 2 passing
- Spec deviation: none (or see DECISIONS.md #4)
- Commit: abc1234
```

## 2. Tech stack and repo layout

One TypeScript monorepo, one Docker container, one SQLite file.

| Layer | Choice |
| --- | --- |
| Monorepo | pnpm workspaces: `apps/web`, `apps/server`, `packages/shared` |
| Frontend | React + Vite + TypeScript, `vite-plugin-pwa` (service worker, manifest), React Router, TanStack Query, Tailwind CSS |
| Offline store | IndexedDB via Dexie: outbox of pending writes + cache of active blocks, day plans, library and recent logs |
| Charts | Recharts (or ECharts if Recharts can't do a chart) |
| Backend | Node.js LTS + Fastify + TypeScript |
| Database | SQLite (WAL mode) via better-sqlite3 + Drizzle ORM and migrations |
| Validation | zod schemas in `packages/shared`, used by both web and server |
| Auth | WebAuthn passkeys via `@simplewebauthn/server` and `@simplewebauthn/browser`; httpOnly session cookie |
| Images | `exifr` to read metadata, `sharp` to strip metadata and make thumbnails |
| Tests | Vitest (unit), Playwright (end-to-end, iPhone viewport) |
| Deploy | Docker Compose on Ubuntu LTS; HTTPS by `tailscale serve` on the host |

Repo layout:

```
/
├─ apps/
│  ├─ web/            # PWA
│  └─ server/         # Fastify API, also serves the built PWA
├─ packages/shared/   # zod schemas, types, pure logic (scheduling, matching)
├─ scripts/           # deploy.sh, backup.sh, restore.sh, monitor.sh
├─ deploy/            # docker-compose.yml, Dockerfile, SETUP.md
├─ SPEC.md            # this spec, exported as Markdown
├─ PROGRESS.md        # status, change log, deployments
├─ DECISIONS.md       # numbered decisions
└─ CLAUDE.md          # repo guide for Claude Code
```

Put all scheduling, missed-day, swap-count and name-matching logic in `packages/shared` as pure functions with unit tests.

Environment variables (server):

| Variable | Purpose | Example |
| --- | --- | --- |
| `DATA_DIR` | SQLite file and photos | `/data` |
| `PORT` | API port, bound to 127.0.0.1 | `8080` |
| `ORIGIN` | Public origin (Tailscale HTTPS name) | `https://tracker.<tailnet>.ts.net` |
| `RP_ID` | WebAuthn relying-party ID (hostname of ORIGIN) | `tracker.<tailnet>.ts.net` |
| `SESSION_SECRET` | Cookie signing | random 64 bytes |
| `DEFAULT_TZ` | Fallback time zone | `Europe/London` |
| `HEALTHCHECK_URL` | Uptime ping URL | — |

## 3. Data model

All IDs are ULIDs (text). Timestamps are UTC ISO-8601; every user action also stores the device's IANA time zone (`tz`). "Local date" means the calendar date in `tz` after applying the day-end rule (section 5). JSON columns carry a `schema_version`.

**Versioning pattern** (used by `slot_logs` and `metric_entries`): an edit inserts a new row with `version + 1` and `supersedes_id` = the old row. Queries read the latest version. Nothing is hard-deleted; a "delete" is a new version with `deleted = true`.

| Table | Purpose | Columns |
| --- | --- | --- |
| `library_items` | Products and supplements | id, kind (`product`, `supplement`), name, aliases (JSON string\[\]), tags (JSON string\[\], lowercase), source (`user`, `import`), archived\_at, merged\_into\_id, data (JSON: see below), created\_at |
| `blocks` | Block header | id, kind (`skincare`, `supplements`, `cycle`), name, purpose\_tag, status (`draft`, `active`, `archived`), start\_date, end\_date (null = until disabled), queued\_after\_block\_id, origin\_block\_id (set on re-runs), created\_at, activated\_at, archived\_at |
| `block_revisions` | Immutable block definitions | id, block\_id, version, effective\_from (local date), reason (`build`, `import`, `rerun`, `edit`, `default_change`), definition (JSON, section 4), created\_at |
| `block_pauses` | Pauses | id, block\_id, start\_date, end\_date (null while ongoing), reason, extend\_end (bool) |
| `day_plans` | Concrete plan per block per date | id, block\_id, date, revision\_id, plan (JSON: sessions → slots with resolved item and guidance), superseded\_by\_id, created\_at |
| `slot_logs` | What happened per slot per day (versioned) | id, block\_id, date, session\_key, slot\_key (null for extra sessions), extra\_session\_name, planned\_item\_id, actual\_item\_id, status (`done`, `swapped`, `missed`, `late_logged`, `skipped_intentional`, `paused`), payload (JSON, below), logged\_at, tz, version, supersedes\_id, deleted |
| `journal_posts` | Journal | id, block\_id, date, text, created\_at, tz |
| `photos` | Journal photos | id, post\_id, path, thumb\_path, width, height, bytes, taken\_at, lat\_rounded, lng\_rounded, meta (JSON: camera, lens, original size), upload\_status, created\_at |
| `metric_definitions` | User-defined metrics | id, name, unit, value\_kind (`number`, `scale`, `text`), scale\_min, scale\_max, archived\_at |
| `metric_entries` | Metric values (versioned) | id, metric\_id, value\_num, value\_text, note, logged\_at, tz, value\_source, version, supersedes\_id, deleted |
| `swap_prompts` | Default-change prompts | id, block\_id, session\_key, slot\_key, item\_id, trigger (`total`, `consecutive`), count, response (`yes`, `not_now`, `never`), responded\_at |
| `imports` | Import attempts | id, kind (`block`, `library_csv`), raw, preview (JSON), mapping (JSON), status (`previewed`, `imported`, `rejected`), created\_at |
| `settings` | Key/value settings | key, value (JSON) |
| `events` | Append-only history | id, at, tz, type, entity\_type, entity\_id, payload (JSON). Never updated or deleted |
| `credentials`, `recovery_codes`, `sessions` | Auth | passkey public keys and counters; hashed one-time codes with used\_at; session tokens with expiry |

**`library_items.data`:** `product` and `supplement`: brand, notes.

**Kinds:** skincare blocks use `product` items; supplements and cycle blocks both use `supplement` items (one shared list).

**`slot_logs.payload`:** `{ schema_version, notes }`. Fields older app versions sent (workout `sets`, diet `text`) are dropped, not refused (DECISIONS.md #95).

**Event types** (minimum): `log.created`, `log.edited`, `log.late`, `metric.logged`, `journal.posted`, `photo.uploaded`, `block.created`, `block.activated`, `block.paused`, `block.resumed`, `block.archived`, `block.revised`, `block.rerun`, `swap.logged`, `swap_prompt.answered`, `import.previewed`, `import.completed`, `import.rejected`, `library.item_created`, `library.item_archived`, `library.items_merged`, `settings.changed`, `export.created`, `auth.login`.

## 4. Block definition, import and export

A block definition is JSON. The same format is stored in `block_revisions.definition` (with library IDs), imported and exported (with item **names**). Define it as a zod schema in `packages/shared`.

```json
{
  "schema_version": 1,
  "kind": "skincare",
  "name": "Barrier repair Jan–Mar",
  "purpose_tag": "barrier repair",
  "duration": { "weeks": 10 },
  "schedule": {
    "pattern": "weekly",
    "days": {
      "mon": [
        { "key": "pm", "name": "PM", "slots": [
          { "key": "cleanse", "label": "Cleanse", "tags": ["cleanser"], "default": "Gel Cleanser" },
          { "key": "active", "label": "Active", "tags": ["retinoid"], "default": "Retinal 0.1%" }
        ]}
      ],
      "tue": [], "wed": [], "thu": [], "fri": [], "sat": [], "sun": []
    }
  },
  "rules": ["No retinoid and exfoliant the same night"]
}
```

Field rules:

- `kind`: `skincare`, `supplements` or `cycle`. `purpose_tag`: free text from an editable list (defaults: barrier repair, acne, maintenance).
- `duration`: one of `{ "weeks": n }`, `{ "end_date": "YYYY-MM-DD" }` or `{ "open_ended": true }`. The start date is chosen at activation.
- `schedule.pattern`: `weekly` (keys `mon`…`sun`, empty array = rest day) or `daily` (`"sessions": [...]` repeated every day).
- Session: `key` (unique in the day), `name`, `slots` (ordered).
- Slot: `key` (unique in the session), `label`, `tags` (an item is allowed if it has **all** of them), optional `default` (item name), optional `guidance` (free text), optional `dose` (free text, up to 120 characters, e.g. "2 capsules" or "250 mg") and optional `dose_steps` (`[{ "from_week": 5, "dose": "500 mg" }]`: planned changes, in week order, week 1 starting on the block's start date; needs `dose`). A slot needs a `default`, a `guidance`, or both. An unplanned dose change is an ordinary edit, effective today.
- `rules`: free-text notes for yourself (e.g. "No retinoid and exfoliant the same night").
- **Never** include weights, reps, sets, amounts or macros. Reject unknown fields with a clear error.

**Import flow** (block JSON; library lists as CSV with columns `name,kind,tags,aliases,brand,notes`, lists separated by `;`):

1. Parse and validate against the zod schema. Show every error with its JSON path.
2. Resolve each item name. **Normalise** both sides: Unicode NFKC, trim start and end, collapse internal whitespace, lowercase, remove punctuation except `+` and `%`. Match against names and aliases.
3. For unmatched names, suggest up to 3 close matches (trigram or Jaro-Winkler similarity ≥ 0.8), best first.
4. Show a preview: the block as it would look, plus one row per unmatched name with three choices: **map to existing** (saves the original spelling as an alias), **create new** (asks tags), or **reject the whole import**. Fixes apply in the preview; the file is never re-uploaded.
5. Warn (not block) when a slot's tags match no library item, or a default item doesn't satisfy its slot's tags.
6. On confirm, save as a **draft** block with revision 1 (reason `import`). Every attempt and outcome is stored in `imports` and `events`.

**Export:** any block (any revision) downloads in the same JSON format with names. A re-uploaded export imports cleanly as a new draft.

## 5. Core rules

Implement each rule as a pure, unit-tested function in `packages/shared`.

**5.1 Local day and time zones**

- A timestamp's **local date** = the calendar date in the device's current `tz` after subtracting `day_end_hour` (setting, default 3). A log at 01:30 belongs to the previous day.
- "Today" always follows the device's current time zone. Each log stores its `tz`.
- Travel rule: days are identified by local date strings, so a date can't be counted twice. If a flight skips a date, that date's slots become missed as normal; the user can backfill or pause.

**5.2 Block lifecycle**

- `draft` → `active` → `archived`. At most **one active block per kind**. Activating asks for a start date (default today).
- A draft can be **queued** after the active block of its kind; it activates the day after that block ends.
- When an active block passes its end date it archives automatically. With nothing queued, Today shows "No active plan" for that kind.
- **Re-run:** copies an archived or active block into a new draft, starting from either the **original** revision or the **latest** revision (user chooses). Sets `origin_block_id`.
- **Editing an active block** creates a new revision effective from today. Slots already logged today keep their plan; future day plans regenerate. Past days never change.

**5.3 Day plans**

- For each active block, keep `day_plans` generated from today to today + 14 days (or the end date), extending as days pass.
- Regenerate future day plans (and today's unlogged slots) when a revision changes.
- Past day plans are immutable.

**5.4 Slot status**

- When a local day ends, every planned slot with no log gets a `missed` row (evaluated on app open and by a nightly server job; idempotent).
- Dates inside a pause get `paused` instead of `missed`.
- One tap marks a slot **skipped on purpose** (`skipped_intentional`): counted separately from missed in analysis.
- An **extra session** (e.g. "Mask") is logged beside the plan and never replaces a planned slot.

**5.5 Backfill and corrections**

- A missed slot can be logged late (`late_logged`) on an active block. (The Replan lock was removed with Replan, DECISIONS.md #94.)
- **Corrections** (fixing a log already saved) are always allowed: they create a new version and a `log.edited` event.
- Archived blocks accept corrections and journal posts within their date range, but no late logs.

**5.6 Prefill** and **5.7 Detail level and set types**: removed with workouts (DECISIONS.md #95).

**5.8 Swaps**

- Tapping a slot lists alternatives: non-archived items of the block's kind that have **all** the slot's tags. Sort: items used in this slot before (most recent first), then name. A **Show all** button relaxes the rule to any of the slot's tags.
- A swap logs `status = swapped` with planned and actual item.

**5.9 Default-change prompt**

- Per block, slot and item. Mode `consecutive` (skincare default): **3 consecutive** uses of the same swapped item; using the original resets the count. Mode `total`: **3 total** swaps to the same item since the block started or since the user last answered for that slot. Thresholds and modes are settings per kind.
- Shown right after the triggering log is saved. **Yes** creates a revision (reason `default_change`) effective tomorrow; **Not now** resets the count; **Never** stops prompts for that slot in this block. Store every prompt in `swap_prompts`.

**5.10 Pause**

- Pause one block or all, from today or a future date, open-ended or with an end date, with an optional reason.
- Paused dates get status `paused`, are excluded from adherence, and show as shaded periods in charts.
- On resume, the user chooses whether to extend the block's end date by the paused days.

**5.11 Offline and sync**

- Every write is created on the phone with a client-generated ULID, stored in the Dexie outbox, and sent when online. The server treats IDs as idempotency keys.
- If two versions of the same log conflict, both are kept; the one with the latest `logged_at` is current.

## 6. Screens and UX

Mobile-first (iPhone, portrait), installable to the home screen, dark and light themes following the system. Navigation is a bottom tab bar: **Today · Timeline · Blocks · Analysis · More**.

| Screen | Contents and behaviour |
| --- | --- |
| **Today** | Header: local date and offline indicator. One card per kind with an active block, each listing its sessions and slots in order. Each slot shows planned item or guidance, the dose for that date, status chip, and tap targets: **Done**, **Swap**, **Skip on purpose**, **Log**. "+ Extra session" per kind (e.g. Mask). Each session has **Mark all done** (logs every open slot as done). Kinds with no active block show "No active plan" and a button to activate or queue one. A date picker opens any past date for backfill. |
| **Log sheet** | Notes on a step (Done or Swapped); remove the log. |
| **Swap picker** | Alternatives per section 5.8 with **Show all**. Picking one saves the swap. |
| **Timeline** | Reverse-chronological feed merging logs, journal posts with photo thumbnails, metric entries and system events (pauses, block changes). Filters: kind, block, posts only, photos only. Tapping a day opens plan-vs-actual for that day. |
| **Journal composer** | Pick block (active, or archived if the date is in range), date, text and/or photos from camera or library. Photos upload through the background queue. |
| **Blocks** | Lists by kind: active, queued, drafts, archived. Block detail: definition by day, revisions history, pauses, Activate, Queue, Pause/Resume, Edit (creates a revision), Re-run (original or latest), Archive, Export JSON. |
| **Block builder** | Create or edit a definition: pattern (weekly/daily), sessions, ordered slots with label, tags (chips with autocomplete), default item (filtered by tags), guidance, dose and dose changes ("5: 500 mg" lines), rules. Validates with the same zod schema as import. |
| **Analysis** | Section 9. |
| **More** | Library (search, filter by kind and tag, create, edit, archive, merge), Metrics (definitions + quick entry), Import, Export, Settings, Sign-in & devices. |
| **Settings** | Day end hour, swap-prompt thresholds and mode per kind, purpose-tag list, photo max size. |

Notifications: none. The app is a checklist; reminders and Web Push were removed on 2026-12-16 at Puneet's request (DECISIONS.md #96), to be revisited later.

## 7. Replan (removed)

Removed completely on 2026-12-15 at Puneet's request: code, AI settings and the `replan_requests` and `replan_proposals` tables (DECISIONS.md #94). Nothing in the app calls an AI.

## 8. Journal, photos and metrics

**Journal posts**

- A post belongs to exactly one block and one local date. It has text, one or more photos, or both. Posts are independent of slot logs.
- The block can be active or archived, but the date must fall within the block's date range (start to end date, or start to today if open-ended).
- Editing a post's text creates an `events` entry with the old text; photos can be added or archived, never hard-deleted.

**Photo pipeline**

1. On the phone, read metadata with `exifr` **before** any resizing: taken\_at, GPS, camera make/model, lens, original size.
2. Convert to JPEG and resize to a max long edge of 2560 px (setting) on a canvas. Store the blob and metadata in the Dexie upload queue.
3. Upload in the background with retries and exponential backoff. Uploads never block logging; the timeline shows a pending badge until done.
4. On the server, re-encode with `sharp` stripping **all** metadata from the file, and create a 400 px thumbnail. Store under `DATA_DIR/photos/YYYY/MM/<id>.jpg`.
5. Store metadata in `photos.meta`. Store GPS only as `lat_rounded` / `lng_rounded` at 2 decimal places (about 1 km, roughly postcode-district scale). Never store exact coordinates.
6. Serve photos only to an authenticated session.

**Metrics**

- User-defined in More → Metrics: name, unit, kind (`number`, `scale` with min/max, `text`). Examples: Weight (kg, number), Body fat (%, number), Hair quality (1–5 scale).
- Quick entry from Today (a "Log metric" button) or the metric's page. Entries are versioned like logs.
- Metrics are not tied to blocks and are never affected by pauses, but can be read by analysis alongside block data.

## 9. Analysis and export

All analysis runs on the server over the latest log versions. Every view has filters for date range, block and purpose tag, and shows paused periods as shaded bands.

| View | Definition |
| --- | --- |
| Adherence | Per block and kind, per week: planned slots vs `done` + `swapped` + `late_logged`. Paused slots are excluded from the denominator; `skipped_intentional` and `missed` are shown as separate counts. |
| Swaps | Most common swaps per slot, swap rate per block, default-change prompt answers. |
| Streaks & use | Streaks per session (every kind), item usage counts, swaps to new items. |
| Metrics | Line chart per metric with a 7-day moving average for numbers; scale metrics as dots over time. |
| Block comparison | Two or more blocks side by side (same kind, ideally same purpose tag): adherence, swaps, metric change across each block. |

**Export** (More → Export): a ZIP with one CSV per table (latest versions plus a full-history version), `events.csv`, and `blocks/*.json` in the import format. A separate option includes photos. Exports are generated server-side and downloaded once; each writes `export.created`. The CSVs must open cleanly in Excel and Alteryx: UTF-8 with BOM, ISO dates, one header row, JSON columns flattened where practical (log notes as a column).

## 10. Auth, security, deployment and operations

**Authentication (passkeys)**

- **First run:** with no credentials stored, `/setup` asks for a one-time `SETUP_TOKEN` printed to the server log at start-up, then registers the first passkey (Face ID on iPhone) and shows **10 recovery codes** once. Codes are stored hashed (argon2) and are single-use.
- **Sign-in:** passkey via WebAuthn. A laptop without Face ID uses the browser's built-in "use a phone" QR flow. More passkeys can be added from Settings → Sign-in & devices.
- **Recovery:** a recovery code signs in once and forces registering a new passkey.
- **Sessions:** httpOnly, Secure, SameSite=Strict cookie; 30-day sliding expiry; list and revoke sessions in Settings. Rate-limit auth endpoints.
- Every API route except auth and `/api/health` requires a session. Photos are served through an authenticated route.

**Network**

- The app is reachable **only over Tailscale**. Use `tailscale serve` (never Funnel) to publish HTTPS on the tailnet: `tailscale serve --bg --https=443 http://127.0.0.1:8080`. The address is `https://tracker.<tailnet>.ts.net`.
- The container binds to `127.0.0.1` only. The host firewall (ufw) denies all incoming traffic except on the `tailscale0` interface; SSH is reachable only over Tailscale.
- Name the machine neutrally (`tracker`): certificate names appear in public certificate-transparency logs.
- Security headers: strict Content-Security-Policy, no third-party scripts, fonts or analytics.

**Server setup (OVHcloud VPS-1, London, Ubuntu LTS)** — document as `deploy/SETUP.md`:

1. Create a non-root sudo user with SSH keys; disable password and root SSH login.
2. Install Tailscale, run `tailscale up --ssh`, set the machine name to `tracker`, enable MagicDNS and HTTPS certificates in the Tailscale admin console.
3. Enable ufw: default deny incoming, allow in on `tailscale0`. Confirm SSH works over Tailscale before closing public port 22.
4. Enable `unattended-upgrades` for security updates.
5. Install Docker and the Compose plugin. Clone the private repo to `/srv/tracker`, create `.env` from `.env.example`, run `docker compose up -d`. Data lives in the volume `/srv/tracker/data`.
6. Run `tailscale serve` as above. Install the Tailscale app on the iPhone (enable on-demand connection), open the address in Safari, run `/setup`, then **Add to Home Screen**.
7. Migrations run automatically on container start. Updates: `git pull && docker compose up -d --build`.

**Backups and monitoring**

- Nightly at 03:30 server time: `sqlite3 .backup` to a snapshot file, plus an incremental copy of photos, encrypted and pushed off-server with `rclone` (an object-storage bucket, or my PC over Tailscale). Keep 14 daily and 8 weekly copies.
- `scripts/restore.sh` restores a backup into a temporary directory and runs `PRAGMA integrity_check`. Run it once after setup and monthly.
- Uptime: a cron job pings `HEALTHCHECK_URL` (e.g. a free healthchecks.io check) every 5 minutes after checking `/api/health`, and again after each successful backup. A missed ping alerts by email.
- The same cron job alerts when disk use passes 80%.

## 11. Exercise library seed (removed)

Removed with workouts on 2026-12-15 (DECISIONS.md #95): the seed script and every seeded exercise were deleted.

## 12. Build milestones and acceptance tests

Build in this order. Each milestone ends with passing tests, a commit, and an entry in `DECISIONS.md` for any choices made.

| # | Milestone | Done when |
| --- | --- | --- |
| M0 | Scaffold | PROGRESS.md, DECISIONS.md and CLAUDE.md created; monorepo, lint, type-check, Vitest and Playwright running; Dockerfile and compose; `/api/health`; PWA installs with a placeholder screen |
| M1 | Auth | First-run setup, passkey sign-in, recovery codes, sessions, add/revoke devices |
| M2 | Data and library | All tables and migrations, `events` written on every action, library CRUD, archive and merge, exercise seed (seed removed 2026-12-15) |
| M3 | Blocks | Builder, zod schema, import with matching and preview, export, activate, queue, re-run, archive, revisions |
| M4 | Today and logging | Day plans, Today screen, log sheets for all kinds, swaps, skip on purpose, extra sessions, offline outbox and sync |
| M5 | Time rules | Day-end hour, time zones, missed rows, pause/resume, backfill, corrections, default-change prompt |
| M6 | Journal and metrics | Journal posts, photo pipeline and upload queue, timeline, metric definitions and entries |
| M7 | Replan | Removed 2026-12-15 (DECISIONS.md #94) |
| M8 | Analysis and export | Every view in section 9; ZIP export |
| M9 | Ops and polish | Push notifications (removed 2026-12-16), settings, `deploy/SETUP.md`, backup and restore scripts, monitoring, end-to-end test on a real iPhone |
| M10 | Tracker overhaul | Workout, diet, Replan and reminders removed with their data; supplements and cycle blocks with a dose field (approved 2026-12-15; the app keeps its name) |

**Acceptance tests** (automate where possible):

1. Importing a block whose JSON contains `"weight": 80` anywhere is rejected with the field path.
2. Importing "  cerave   hydrating CLEANSRE " offers "CeraVe Hydrating Cleanser" as a suggestion; mapping it saves the alias, and a re-import matches automatically.
3. Activating a second block of a kind while one is active is refused unless the first is archived or the new one is queued.
4. A log at 01:30 local time with `day_end_hour = 3` belongs to the previous date.
5. A planned slot with no log becomes `missed` after the day ends; inside a pause it becomes `paused` and is excluded from adherence.
6. Removed with workouts (prefill).
7. Removed with workouts (sets and volume).
8. In `total` mode, three swaps to the same item trigger the default prompt; "Yes" creates a revision effective tomorrow and leaves past days unchanged.
9. Three consecutive skincare uses of a swapped product trigger the prompt; using the original in between resets the count.
10. Removed with Replan.
11. Removed with Replan.
12. Removed with Replan.
13. An uploaded photo with GPS has no metadata in the stored file, and `lat_rounded`/`lng_rounded` have 2 decimal places.
14. A journal post on an archived block is accepted for a date inside its range and refused outside it.
15. With the network off, logging works and syncs once back online, with no duplicates.
16. The export ZIP opens in Excel with correct dates.
17. Removed with Replan.
18. The app is unreachable from outside the tailnet (verified from a non-Tailscale network).
19. A cycle slot with dose "250 mg" and a change to "500 mg" from week 2 shows 250 mg on days 1–7 and 500 mg from day 8; the export holds both.
20. Supplements and cycle blocks share one library list, can be active alongside skincare, and refuse items of the other library kind.
21. **Mark all done** logs every open slot of a session as done and leaves logged slots alone.

## 13. Out of scope for phase 1

Do not build these, but don't block them either:

- More than one active block per kind.
- Side-by-side progress-photo comparison.
- Native iOS app, Apple Health, widgets, Apple Watch.
- Reverse-geocoding photo locations to postcode districts (coordinates are already stored rounded).
- Multiple users, sharing or public access of any kind.
