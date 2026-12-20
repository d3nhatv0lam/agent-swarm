# Task: agent-swarm v3.0 — CLI-owned run state, permissions, plan schema, test-first

- **Task-Id:** `2026-12-20-agent-swarm-v3.0`
- **Lifecycle:** `READY`
- **Location:** moved from `docs/tasks/` to `docs/specs/2026-12-20-agent-swarm-v3.0/` at the ADR-0017 cutover (after P2).
- **Plan status:** derived, not stored here — from `spec.json` (plan DAG) and each `plans/<id>/handover.md` (CLOSED iff its first line is `Outcome: closed`, ADR-0014). From P3 on, `d3n-swarm spec status docs/specs/2026-12-20-agent-swarm-v3.0` prints it. The table below is a convenience snapshot.
- **Design:** `design.md`
- **Contracts:** `contracts.md`
- **Spec:** `spec.md` (EARS ACs per plan, rev 3) · `spec.json` · `decisions/` (ADR-0001…0020) · `contracts/` (schemas, `cli.md`, `constitution.json`)

## Plans

| Plan | Status (snapshot) | Base Commit | Closed Commit |
| :--- | :--- | :--- | :--- |
| `plans/01-core-state/plan.md` | `CLOSED` | `1f85e6c` | `cfb9fff` |
| `plans/02-permissions-tasks/plan.md` | `CLOSED` | `fb9c86f` | `0e20435` |
| `plans/03-plan-schema/{plan.json,plan.md}` | `CLOSED` | `f275e37` | `fdf7065` |
| `plans/04-test-first/{plan.json,plan.md}` | `CLOSED` | `152b185` | `c847a7a` |
| `plans/05-shell-matcher/{plan.json,plan.md}` | `ABORTED` (ADR-0020) | `474d4b6` | — |
| `plans/05-thin-hook/{plan.json,plan.md}` | `DRAFT rev 1` | — | — |
| `plans/05b-state-seal/{plan.json,plan.md}` | `DRAFT rev 1` | — | — |
| `plans/06-release/{plan.json,plan.md}` | `DRAFT rev 2` | — | — |

## Checklist

- [x] D — design: spec.md, design.md, 17 ADRs, JSON Schemas, CLI contract, constitution (29 rules), agy rule sweep
- [x] D — user approval of design.md / spec.md (rev 2, 2026-12-20)
- [x] P1 — core state (`01-core-state`) via plan-intake (v2.2 format) — routing ADR-0016
- [x] P2 — permissions, tasks, models, parity suite (`02-permissions-tasks`, READY rev 5, plan-audit PASS) — closed, committed `0e20435`
- [x] Cutover (ADR-0017) — spec moved to `docs/specs/`, `spec.json`, P1/P2 `plans/<id>/{plan.md,handover.md}`; spec rev 3 + ADR-0018/0019 + constitution (30 rules) + P3–P6 drafts rev 2
- [x] P3 — plan schema, derived status, deps and lessons gates (v3 core)
- [x] P4 — test-first: verify / --red / AC mapping / brief
- [ ] P5 — thin hook, publish option, prompts without deleted scripts
- [ ] P5b — run-state seal and restore
- [ ] P6 — constitution export, prompt slimming, legacy retirement, config writer, safe self-update, folder moves, v3.0.0 release

After every plan close and human commit: Claude runs self-update + install (ADR-0013 amendment).

## Handovers

- [plans/01-core-state/handover.md](plans/01-core-state/handover.md) — Plan 01 (`01-core-state`) close handover (spec PASS, quality PASS, 317/317 tests)
- [plans/02-permissions-tasks/handover.md](plans/02-permissions-tasks/handover.md) — Plan 02 (`02-permissions-tasks`) close handover (spec PASS, quality PASS, 351/351 tests)
