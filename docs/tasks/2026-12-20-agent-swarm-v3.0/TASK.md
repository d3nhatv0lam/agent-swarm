# Task: agent-swarm v3.0 — CLI-owned run state, permissions, plan schema, test-first

- **Task-Id:** `2026-12-20-agent-swarm-v3.0`
- **Lifecycle:** `READY`
- **Design:** `design.md`
- **Contracts:** `contracts.md`
- **Spec:** `spec.md` (EARS ACs per plan) · `decisions/` (ADR-0001…0017) · `contracts/` (schemas, `cli.md`, `constitution.json`)

## Plans

| Plan | Status | Base Commit | Closed Commit |
| :--- | :--- | :--- | :--- |
| `plans/01-core-state.md` | `CLOSED` | `1f85e6c` | `cfb9fff` |
| `plans/02-permissions-tasks.md` | `CLOSED` | `fb9c86f` | `pending (human commit)` |

## Checklist

- [x] D — design: spec.md, design.md, 17 ADRs, JSON Schemas, CLI contract, constitution (29 rules), agy rule sweep
- [x] D — user approval of design.md / spec.md (rev 2, 2026-12-20)
- [x] P1 — core state (`01-core-state`) via plan-intake (v2.2 format) — routing ADR-0016
- [x] P2 — permissions, tasks, models, parity suite (`02-permissions-tasks`, READY rev 5, plan-audit PASS) → self-update once
- [ ] P3 — plan schema, generated roles, derived status (v3 core)
- [ ] P4 — test-first: verify / --red / AC mapping / brief
- [ ] P5 — shell matcher
- [ ] P6 — constitution export, prompt slimming, folder moves, leftovers, v3.0.0 release

## Handovers

- [handovers/01-core-state-close.md](handovers/01-core-state-close.md) — Plan 01 (`01-core-state`) close handover (spec PASS, quality PASS, 317/317 tests)
- [handovers/02-permissions-tasks-close.md](handovers/02-permissions-tasks-close.md) — Plan 02 (`02-permissions-tasks`) close handover (spec PASS, quality PASS, 351/351 tests)
