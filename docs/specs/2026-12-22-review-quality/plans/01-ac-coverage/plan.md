# Plan: Warn when an acceptance criterion has no test task

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-22-review-quality`
- Depends-On: None
- Parallel-Group: `foundation`
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`

## Objective

Show plan authors which acceptance criteria no test task covers, before any code is written.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN a plan has a code-agent task and an AC listed by no test-agent task, plan check SHALL exit 0 with one ac-untested warning naming every such AC in plan order.
- [ ] AC-2 [ADDED] WHILE every AC is listed by a test-agent task, or the plan has no code-agent task, plan check SHALL emit no ac-untested warning.
- [ ] AC-3 [ADDED] WHEN start or spec check processes such a plan, THE SYSTEM SHALL return the same warning without refusing it.
- [ ] AC-4 [ADDED] THE SYSTEM SHALL emit no ac-untested warning for the existing v3.0 plan.json files.

## Scope / Lanes

- `scripts/lib/plancheck.mjs` — code-agent (check)
- `tests/v3/p3/glob-plancheck.test.mjs` — test-agent (tests)
- `tests/v3/p3/cli-check.test.mjs` — test-agent (tests)

## Contracts

- [ADDED] C-01 in `../../contracts.md`.
- `checkPlan(planDir, opts)` keeps returning `{ planId, errors, warnings }`.
- Allowed existing-test edits: in the two listed files, plans asserted to have exact warnings may gain a `test-agent` task. Do not loosen the assertions. A trial run broke only these: `glob-plancheck` lines 203 and 206; `cli-check` lines 45, 60, 63 and 361.
- Add the `test-agent` task inside those tests. Do not change `makePlanObject` in `tests/v3/helpers.mjs`; plan 02 owns that file.
- Docs for the new warning are deferred to plan 04 (INV-06).

## Test Matrix

- TC-01: Two ACs, tests cover AC-1 only → one warning with `["AC-2"]`, exit 0.
- TC-02: No `test-agent` task → every AC listed.
- TC-03: Two test tasks cover different ACs → no warning.
- TC-04: Docs-only plan → no warning.
- TC-05: Missing or malformed `acs` on a task → no crash; schema errors stay as they are.
- TC-06: 11 ACs with one untested → `ac-count` first, then `ac-untested`.
- TC-07: `start` and `spec check` → same warning, still accepted.
- TC-08: The six existing v3.0 `plan.json` files → no `ac-untested`. Use `checkPlan().warnings`, not the exit code: `05b-state-seal` already fails `plan check` on its Open Questions.

## Out of Scope

Turning the warning into an error; warning about ACs without a builder task (ADR-01).

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
