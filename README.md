# rePlan

A personal, single-user iPhone PWA that plans and logs workouts, skincare and diet, plus body
metrics. It runs on a small VPS reachable only over Tailscale. The only AI feature is the
**Replan** button.

- [`SPEC.md`](SPEC.md): the build spec and source of truth
- [`PROGRESS.md`](PROGRESS.md): where the build stands, change log, deployments
- [`DECISIONS.md`](DECISIONS.md): choices made where the spec was silent
- [`CLAUDE.md`](CLAUDE.md): how to run, test, migrate and deploy

## Quick start

```sh
corepack enable          # provides the pinned pnpm
pnpm install
pnpm dev                 # PWA on http://localhost:5173, API on http://127.0.0.1:8080
pnpm check               # lint, format check, type-check, unit tests
pnpm test:e2e            # build, then Playwright on an iPhone viewport
pnpm seed:exercises      # load the ~870 seed exercises into the dev database
```

## Credits

The exercise library is seeded from
[free-exercise-db](https://github.com/yuhonas/free-exercise-db) by yuhonas (public domain,
Unlicense), at a pinned commit (`pnpm seed:exercises`).
