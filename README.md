# rePlan

A personal, single-user iPhone PWA that tracks skincare routines as a checklist, plus body
metrics (supplements and cycle blocks next). It runs on a small VPS reachable only over
Tailscale. There is no AI; workout, diet and Replan were removed in December 2026.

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
```
