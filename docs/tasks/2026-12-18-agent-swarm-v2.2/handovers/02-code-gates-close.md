# Handover: 2026-12-18-agent-swarm-v2.2 / 02-code-gates (close)

> Written by Orchestrator at a plan boundary after `Status: CLOSED` (`docs/tasks/<task-id>/handovers/<plan-id>-close.md`).

## Summary

- **Task-Id:** `2026-12-18-agent-swarm-v2.2`
- **Plan-Id:** `02-code-gates`
- **Branch / Commit:** `feat/v2.2-02-code-gates` @ Base `8bdbe8e` (plan rev 3 after `[plan-audit]`) → Plan 02 work commit `585512c` + this boundary commit (local only, not pushed)
- **Status:** `CLOSED` on 2026-12-19 with the installed bundle's `check-close.mjs --json` → `ok: true`:
  - spec `PASS`, 14/14 AC;
  - quality `PASS`;
  - `qualityRequired: true`;
  - `Reviewed-Diff: sha256:80b9298b44026df343de9dbb2b026988c9269d17006994b56e5b1cfddd20277a`.
- **What landed:** the review and multi-plan rules are now mechanical gates:
  - C-08 verdicts (`ui` kind, `INCONCLUSIVE`, `Evidence:` required for `PASS`);
  - the C-09 Hard UI Gate in hook and CLI;
  - `ui-agent` as sole writer of `ui.md`;
  - C-10 Orchestrator-only runtime files;
  - C-03 Plan Metadata validation;
  - the new read-only `scripts/check-task.mjs` (C-11).
- **Orchestration:** hybrid, run from a Claude Code Orchestrator.
  - Builders: `agy -p` workers on `gemini-helium-high` (`SWARM_ROLE` Mode B).
  - Security and reviewers: Claude subagents.

## Completed (with proof)

- **Phase 0:** `check-plan` ready. `[plan-audit]` went rev 1 FAIL → rev 2 FAIL → rev 3 `PASS` (`Reviewed-Plan: sha256:eb36976e…`).
- **Phase 1A `T-SPINE`:** `lanes.mjs` (4 review owners, +2 state files, `ORCHESTRATOR_STATE_DIRS` enforcement) and `state.mjs` (`LOCKED_REVIEWER_ROLES` += `ui-agent`). `npm test` was unchanged afterwards (baseline only).
- **Phase 1B:** `T-GATES`, `T-TASK`, `T-TEST` and `T-DOCS` ran in parallel.
  - `T-TEST` needed a retry: the first headless run was killed by a `read_file` permission auto-deny.
- **Phase 2:**
  - `npm test` #1 gave 206/212.
    - Three were test bugs, fixed by `T-TEST-FIX-1`.
    - Two came from a C-01 contract defect (`[pivot]` below, `T-TASK-FIX-1`).
  - `T-SEC` found no Critical or Important issues. Its Minor finding (`--no-renames` in `listChangedPaths`) was fixed by `T-GATES-FIX-1` with regression test TC-05b (`T-TEST-FIX-2`).
  - Final `npm test`: 213 tests, 212 pass. The only failure is baseline-red `tests/normalize.test.mjs:24`, as AC-14 allows.
  - `check-task --task docs/tasks/2026-12-18-agent-swarm-v2.2 --json` → exit 0, `ready: true`.
- **Phase 2.5 (v2.1 verdict format per Contract 9):**
  - `.swarm/reviews/spec.md` `PASS` (7 Minor).
  - `.swarm/reviews/quality.md` `PASS` (5 Minor).

## Decision Changes

- [pivot] TASK: 02-code-gates | TRIGGER: contract-defect | Supersedes: contracts.md C-01 task-id regex `^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,63}$` → `^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9.-]{0,63}$` (human-approved 2026-12-19).
  - Why: the live folder `2026-12-18-agent-swarm-v2.2` failed its own validator, so `check-plan` reported every task plan not ready and `check-close` could not pass.
  - What changed: `TASK_ID_RE` in `scripts/lib/plan.mjs` follows the new regex; `..` is still rejected. The plan file is unchanged (fingerprint unchanged).
  - Because Law #1 blocks the Orchestrator from editing `docs/**` while ACTIVE, the human applied `contracts.md:28`.

## Frozen Contracts & Invariants

- C-08 verdict format (Evidence for PASS, INCONCLUSIVE + Reason) is now parsed and enforced. After the self-update, **every Phase 2.5 verdict of Plans 04 and 03 must include `Evidence:` for `PASS`**. The in-repo `check-close` already reports the v2.1-format Plan 02 verdicts as INVALID, which is expected.
- `checkClose` returns exactly `{ ok, spec, quality, qualityRequired, ui, uiRequired, reasons }`.
- `check-plan --json` keeps its 7 keys.
- `check-task --json` keys follow C-11. Its `task` field is the repo-relative task path.
- `REVIEW_ROLE_OWNERS`, `ORCHESTRATOR_STATE_FILES` and `ORCHESTRATOR_STATE_DIRS` are imported from `lanes.mjs`; never re-declare them.

## Known Gaps & Deferred

- `tests/normalize.test.mjs:24` is still red on POSIX → Plan 04 AC-3.
- 12 review Minors (7 spec + 5 quality) and security note 3 (the UI gate uses config `uiGlobs` only, while `SWARM_SPEC.md:14` / `ui-agent.md` say "active preset `uiGlobs`") are **not** scheduled into Plans 04/03.
  - At the user's request they are logged in `../REFACTOR-NOTES.md` (sections B and D), together with all gate friction seen so far, for one refactor after v2.2 completes.
- Self-update of the installed bundles to this version is pending human approval. Until then the installed hooks do not know `ui.md`, C-10 runtime dirs or Evidence.

## Pitfalls & Lessons

- **Contract defect only visible at runtime.** Phase-0 `[plan-audit]` cannot execute new validators, so the C-01 regex defect surfaced only when `check-task` ran on the live folder. Dry-run new validators against the live task folder as soon as they land.
- **agy headless auto-denies permission prompts.** Allow `read_file` in `~/.gemini/antigravity-cli/settings.json` and tell workers to read only inside the repo.
- **Spec-first tests in parallel with code.** These guess unpinned details (`spec: null` vs `MISSING`, `task` name vs path). Pin every observable output in the AC, or expect one test-fix round.
- **Reviewer allowlists are too narrow** to run tests or `check-close --json`, so the Orchestrator must validate each verdict file right after it lands.

## Next Exact Action

1. The human pushes `feat/v2.2-02-code-gates`, then opens and merges the PR.
2. The human approves the self-update of the installed bundles (Claude `~/.agents/plugins/agent-swarm`, Antigravity `~/.gemini/config/plugins/agent-swarm`).
3. The Orchestrator archives the `.swarm/` run, branches from `main` for Plan 04, and runs `check-task` + `check-plan --json` on `plans/04-guardrail-ergonomics.md`.
4. Plan 04 Phase 0 `[plan-audit]` (reviewers now use C-08 with `Evidence:`).
