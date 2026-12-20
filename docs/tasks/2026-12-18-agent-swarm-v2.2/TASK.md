# Task: agent-swarm v2.2 — Multi-Plan Continuity, Handover & NFR/UI Gates

- **Task-Id:** `2026-12-18-agent-swarm-v2.2`
- **Lifecycle:** `COMPLETED`
- **Design:** `design.md`
- **Contracts:** `contracts.md`
- **Refactor Notes:** `REFACTOR-NOTES.md` (friction log; one refactor after v2.2 completes)

## Plans

| Plan | Status | Base Commit | Closed Commit |
| :--- | :--- | :--- | :--- |
| `plans/01-prompts-docs-skills.md` | `CLOSED` | `9796134` | `4c6dd95` |
| `plans/02-code-gates.md` | `CLOSED` | `8bdbe8e` | `585512c` |
| `plans/04-guardrail-ergonomics.md` | `CLOSED` | `8bc3197` | `1554f7f` |
| `plans/03-runtime-continuity.md` | `CLOSED` | `4a622e5` | `cce7b06` |

## Checklist

- [x] Boundary commit of this task folder on branch `feat/v2.2-01-prompts` (Base Commit for Plan 01)
- [x] Plan 01 — templates (TASK/DESIGN/CONTRACTS/HANDOVER/CHECKPOINT/LESSONS) + PLAN.template sections
- [x] Plan 01 — Input Handover Brief / Exit Record / pivot rule in SWARM_SPEC + agents
- [x] Plan 01 — skills: brainstorm, nfr-audit, ui-audit (new) + plan-intake, agent-swarm (upgraded)
- [x] Plan 01 — generic skill export (sync-adapters + install) + README companion table
- [x] Plan 01 — CLOSED → handover `handovers/01-prompts-docs-skills-close.md`
- [x] Plan 01 — self-update (user approval)
- [x] CR-01 (guardrail ergonomics) — ADR-14 + new `plans/04-guardrail-ergonomics.md` + Plan 03 paused-run AC (applied at the Plan 01 boundary)
- [x] Merge PR #3 (`test/claude-live-fixture`) into `main`, then `main` into this branch (before Plan 02 Phase 0)
- [x] Plan 02 — verdict parser: ui kind, INCONCLUSIVE, Evidence
- [x] Plan 02 — ui.md ownership (lanes/policy-core/ui-agent) + Hard UI Gate in check-close
- [x] Plan 02 — Plan Metadata validation + check-task.mjs + runtime file protection
- [x] Plan 02 — CLOSED → handover `handovers/02-code-gates-close.md` (self-update done 2026-12-20, bundles @ `75f85fc`)
- [x] Plan 04 — executed-text guards + Law #5 idle opt-in + cross-platform normalize
- [x] Plan 04 — export path rewrites, generic block, clean-loose ownership, test hardening
- [x] Plan 04 — CLOSED → handover `handovers/04-guardrail-ergonomics-close.md` (self-update pending user approval)
- [x] Plan 03 — archive-run.mjs + resume.mjs + policy guard + paused-run unlock
- [x] Plan 03 — v2.2.0 version bump + CHANGELOG release + old plan marked SUPERSEDED verified
- [x] Plan 03 — CLOSED → handover `handovers/03-runtime-continuity-close.md` → Lifecycle COMPLETED (self-update pending user approval)

## Handovers

- `handovers/01-prompts-docs-skills-close.md` — Plan 01 close (2026-12-19)
- `handovers/02-code-gates-close.md` — Plan 02 close (2026-12-19)
- `handovers/04-guardrail-ergonomics-close.md` — Plan 04 close (2026-12-20)
- `handovers/03-runtime-continuity-close.md` — Plan 03 close (2026-12-20)
