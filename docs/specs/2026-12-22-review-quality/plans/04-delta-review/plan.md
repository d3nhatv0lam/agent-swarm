# Plan: Re-review only what changed

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-22-review-quality`
- Depends-On: `01-ac-coverage`, `02-review-gate`, `03-test-audit`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`

## Objective

Reduce repeated reading after a fix while keeping both reviews bound to the current code.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN a review of the same kind starts again after FAIL or an evidenced PASS, with a valid snapshot and changed files, review start SHALL return delta scope with every added, modified and deleted path and the previous verdict file.
- [ ] AC-2 [ADDED] IF any full-scope condition in contract C-04 applies, THEN review start SHALL return full scope with the first matching reason.
- [ ] AC-3 [ADDED] WHEN --full is passed, review start SHALL return full scope with reason requested.
- [ ] AC-4 [MODIFIED] WHILE scope is delta, reviewer prompts SHALL require checking every earlier Critical or Important finding, each changed file and its direct callers, and writing a complete new verdict.
- [ ] AC-5 [MODIFIED] THE SYSTEM SHALL keep contentFp values, the review start cap and the stale-review rule in close unchanged.
- [ ] AC-6 [ADDED] IF a reviewer tries to write a snapshot or previous-verdict file, THEN the hook SHALL deny it.
- [ ] AC-7 [ADDED] THE SYSTEM SHALL require reviewers to finish their whole scope before writing PASS or FAIL, to write INCONCLUSIVE otherwise, and to copy unresolved Critical or Important findings into the new verdict.
- [ ] AC-8 [MODIFIED] WHEN spec-reviewer or quality-reviewer reads its own previous-verdict file with cat or read, the hook SHALL allow it and keep denying other run state files.
- [ ] AC-9 [ADDED] THE SYSTEM SHALL document the ac-untested warning, the evidence rule, review effort, review scope, --full and the d3n-test-audit skill in CHANGELOG.md, and the CLI changes in README.md and spec/SWARM_SPEC.md.

## Scope / Lanes

- `scripts/lib/cmd/review.mjs` — code-agent (scope)
- `scripts/lib/git.mjs` — code-agent (scope)
- `scripts/swarm.mjs` — code-agent (scope)
- `agents/orchestrator.md` — docs-agent (prompts)
- `agents/spec-reviewer.md` — docs-agent (prompts)
- `agents/quality-reviewer.md` — docs-agent (prompts)
- `agents/security-agent.md` — docs-agent (prompts)
- `agents/ui-agent.md` — docs-agent (prompts)
- `README.md` — docs-agent (prompts)
- `CHANGELOG.md` — docs-agent (prompts)
- `tests/v3/delta-review.test.mjs` — test-agent (tests)
- `tests/templates.test.mjs` — test-agent (tests)
- `skills/agent-swarm/SKILL.md` — docs-agent (prompts)
- `spec/SWARM_SPEC.md` — docs-agent (prompts)
- `spec/TOOL_POLICY.md` — docs-agent (prompts)

## Contracts

- [ADDED] C-04 in `../../contracts.md`.
- Share one file-hash walk between `contentFp` and the snapshot; do not walk or hash the tree twice. `contentFp()` keeps returning a string: `close`, `verify` and existing tests call it directly.
- Parse the earlier verdict with `readReviewVerdict` from plan 02; do not copy it. Follow the write order in C-04.
- Delta scope is sound only if the earlier review covered its whole scope. A FAIL that stopped at the first problem would hide unread files, so AC-7 applies to all four reviewers.
- `skills/agent-swarm/SKILL.md` repeats the orchestrator's review loop. Update it for `scope` and `--full`; plan 02 already added `dispatch`.
- The orchestrator passes `scope` to the reviewer, and uses `--full` when a fix touches shared contracts or widely used helpers.
- In `spec-reviewer.md` and `quality-reviewer.md`, add one anchored `commandAllowlist` entry for the role's own file, in the style of the `verify-green.log` entry: `^(?:cat|read)\s+(?:\./)?\.swarm/current/reviews/<kind>\.prev\.md$`. `security-agent` and `ui-agent` already allow `cat`.
- For a deleted path in `changed`, reviewers use `git show <base>:<path>`, which the hook allows.
- Docs for plans 01–03 land here (INV-06). `CHANGELOG.md` gets an upgrade note: finish active runs first, because older versions reject the new `effort` field and a PASS now needs an `Evidence:` list.
- Existing assertions in `tests/templates.test.mjs` stay; add new ones only.

## Test Matrix

- TC-01: FAIL, then one file modified → delta with that path and the previous findings.
- TC-02: Added, deleted and renamed files → all affected paths, sorted.
- TC-03: `quality` FAIL makes an earlier `spec` PASS stale → `spec` gets delta scope.
- TC-04: Each C-04 reason is returned for its case, including `--full` on a first review → `requested`.
- TC-05: Broken JSON, wrong shape, oversized snapshot, or wrong `contentFp` → full, `no-snapshot`.
- TC-06: Stop between snapshot write and `run.json` write → next start is full.
- TC-07: Plan amended → earlier reviews are cleared, so full with `first`.
- TC-08: Fixed sample tree → the same `contentFp` before and after the refactor.
- TC-09: Fourth start → still `E_ATTEMPTS_EXHAUSTED`; stale PASS → still refused by `close`.
- TC-10: Reviewer writes `spec.prev.md` or `spec.files.json` → denied.
- TC-11: Changed paths containing spaces or Unicode → returned unchanged.
- TC-12: Bare PASS refused by `close`, then restarted without code changes → full, `no-evidence`.
- TC-13: Evidenced PASS or FAIL restarted without changes → full, `no-changes`.
- TC-14: Two deltas in a row → the second lists only changes since the first, and `<kind>.prev.md` holds the first delta's verdict.
- TC-15: All four reviewer prompts contain the finish-scope, INCONCLUSIVE and carry-forward rules; the skill and orchestrator prompt mention `scope` and `--full`.
- TC-16: `spec-reviewer` runs `cat` and `rtk read` on `spec.prev.md` → allowed; on `quality.prev.md`, `spec.files.json` or `run.json` → denied. Same for `quality-reviewer`, mirrored.
- TC-17: `CHANGELOG.md` names every item in AC-9; README and `spec/SWARM_SPEC.md` name `--full` and `MISSING_EVIDENCE`.

## Out of Scope

Storing file copies or exact diffs; automatic caller analysis; reusing a stale PASS without a new review.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
