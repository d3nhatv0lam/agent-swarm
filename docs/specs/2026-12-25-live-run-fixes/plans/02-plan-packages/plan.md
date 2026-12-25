# Plan: Packages in the plan

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-live-run-fixes`
- Depends-On: `01-review-loop-and-ui-checks`
- Parallel-Group: None
- Inherited-Invariants: None

## Objective

A plan can say which packages a task adds. The human approves the list with the plan, `plan check` finds a missing manifest or lockfile before the run, and the worker sees the list in its brief. Nothing can be installed yet: plan 03 opens the hook.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN a task has valid `packages` THE SYSTEM SHALL accept the plan; an entry that C-03 refuses SHALL give a `schema` error and exit 2.
- [ ] [ADDED] AC-2: IF the globs of a task with `packages` miss `package.json` or every lockfile of C-03 THEN `plan check` SHALL report `packages-files` with the task and `missing`, and exit 2; a task with `packages` in another role than `code-agent` or `test-agent` SHALL give `packages-role`.
- [ ] [ADDED] AC-3: WHEN `start` runs THE SYSTEM SHALL copy `packages` into the task in `run.json`, and SHALL write no such key for a task without them.
- [ ] [ADDED] AC-4: WHEN an amended plan changes the `packages` of any task THE SYSTEM SHALL require the human confirmation of a risky amendment, and SHALL write the new list only after it.
- [ ] [ADDED] AC-5: WHEN `task brief` runs for a task with `packages` THE SYSTEM SHALL show them as in C-03, in the text and in the JSON.
- [ ] [MODIFIED] AC-6: WHEN a plan or a `run.json` has no `packages` THE SYSTEM SHALL behave exactly as in 0.7.0.
- [ ] [MODIFIED] AC-7: WHEN `npm test` runs on Linux THE SYSTEM SHALL pass with 0 failures; skipped Windows-only tests are allowed.

## Scope / Lanes

- `packages-tests` (test-agent, heavy): `tests/v3/plan-packages.test.mjs`
- `packages-cli` (code-agent, normal): `scripts/schemas/plan.schema.json`, `scripts/schemas/run.schema.json`, `scripts/lib/plancheck.mjs`, `scripts/lib/cmd/start.mjs`, `scripts/lib/cmd/amend.mjs`, `scripts/lib/cmd/brief.mjs`
- Order: tests first. New tests fail until the code task is done.
- The docs follow in plan 03, together with the behavior that users see.

## Contracts

C-03 of `contracts.md`. The existing places: the task objects in `scripts/lib/cmd/start.mjs` and `scripts/lib/cmd/amend.mjs`, `detectRisk` in `scripts/lib/cmd/amend.mjs`, `formatBrief` in `scripts/lib/cmd/brief.mjs`.

## Test Matrix

- TC-01: `react`, `@types/node`, `vite@^7` → pass; a range with a space, `a@>=1 <3` → refused
- TC-02: `[]`, `""`, `-g`, `--prefix`, 51 entries → `schema` error; 1 and 50 entries pass
- TC-03: `react@.`, `react@..`, `react@$(id)`, `https://x/y.tgz`, `git+ssh://x`, `user/repo`, `./local`, `../x`, `C:\x`, `foo.tgz`, `foo@x.TGZ`, `a@npm:b`, `a@file:b` → `schema` error
- TC-04: globs with only `package.json` → `missing: ["lockfile"]`; only a lockfile → `["package.json"]`; neither → both; `*.json` with `yarn.lock` → passes
- TC-05: a `docs-agent` task with packages → `packages-role`; `test-agent` → passes
- TC-06: start with and without packages → the key is there with the same list, or absent
- TC-07: amend that adds, removes or changes an entry, or adds a task with packages, without a terminal → refused with `E_AMEND_NEEDS_HUMAN`, and `run.json` stays byte-identical
- TC-08: amend that changes only the title of a plan with packages → no confirmation
- TC-09: brief as text and JSON → C-03 section directly after `## globs`; no section without packages
- TC-10: a `run.json` written by 0.7.0 → `status`, `task brief` and `task done` still work
- TC-11: concurrency → not applicable: no new write path; the existing `rev` check covers it

## Out of Scope

- The hook: installs stay refused until plan 03.
- A warning for packages that are only named in the text of `plan.md`.
- Version comparison between the plan and the manifest.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
