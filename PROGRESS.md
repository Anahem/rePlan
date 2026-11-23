# Progress

## Current status
- Milestone: M0 – Scaffold (not started)
- Last updated: 2026-11-23 05:40 IST
- Done this session: added SPEC.md to the repo
- Next step: build M0 Scaffold
- Blockers: none

## Questions for Puneet
- [ ] none yet

## Milestones
| # | Milestone | Status | Completed |
|---|-----------|--------|-----------|
| M0 | Scaffold | not started | |
| M1 | Auth | not started | |
| M2 | Data and library | not started | |
| M3 | Blocks | not started | |
| M4 | Today and logging | not started | |
| M5 | Time rules | not started | |
| M6 | Journal and metrics | not started | |
| M7 | Replan | not started | |
| M8 | Analysis and export | not started | |
| M9 | Ops and polish | not started | |

## Acceptance tests
| # | Test | Status |
|---|------|--------|
| 1 | Import rejects dosage fields with field path | not started |
| 2 | Import name matching suggests, saves alias, re-import matches | not started |
| 3 | Second active workout block refused unless archived or queued | not started |
| 4 | Log at 01:30 with day_end_hour 3 belongs to previous date | not started |
| 5 | Unlogged slot becomes missed; inside pause becomes paused, excluded from adherence | not started |
| 6 | Prefill amber from other block, blank if never logged, nothing saved until confirmed | not started |
| 7 | Sets-only counts in weekly sets but not volume/PRs; warm-ups in neither | not started |
| 8 | Three total workout swaps trigger prompt; Yes creates revision effective tomorrow | not started |
| 9 | Three consecutive skincare swaps trigger prompt; original resets count | not started |
| 10 | Replan unreachable locks nothing; after 202 late logs refused, corrections flagged after_lock | not started |
| 11 | Invalid mocked AI changes dropped and recorded in validation_errors | not started |
| 12 | Rejecting a proposal changes nothing; accepting writes linked day plans | not started |
| 13 | Uploaded photo stripped of metadata; coordinates rounded to 2 dp | not started |
| 14 | Journal post on archived block accepted inside range, refused outside | not started |
| 15 | Offline logging syncs once online with no duplicates | not started |
| 16 | Export ZIP opens in Excel, correct dates, one row per set in sets.csv | not started |
| 17 | Replan refuses once monthly cost cap reached | not started |
| 18 | App unreachable from outside the tailnet | not started |

## Known issues
- none

## Deployments
| Date | Commit | Changes | Migrations | Result |
|------|--------|---------|------------|--------|

## Change log (newest first)
### 2026-11-23 05:40 IST – Add build spec
- What: SPEC.md (build spec, phase 1) and this PROGRESS.md
- Why: SPEC "Working rules"; the spec is the source of truth for the build
- Tests: none (docs only)
- Spec deviation: none
- Commit: initial commit on main
