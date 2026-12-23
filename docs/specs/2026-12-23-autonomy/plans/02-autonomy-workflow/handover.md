Outcome: closed
Run: 02-autonomy-workflow-20261223T042133Z
Base: a1609a55307c881a6f9de4c869ca0bd50bbb7cd0

# Handover: 2026-12-23-autonomy / 02-autonomy-workflow

## Summary

- **Spec-Id:** `2026-12-23-autonomy`
- **Plan-Id:** `02-autonomy-workflow`
- **Branch:** `feat/autonomy`
- **Status:** the prompts, rules and docs describe the hands-off flow. **No live session has run it yet**, so it is unproven.

## Completed (with proof)

- Flow and stop rules (C-04, C-05) — section 4 of `agents/orchestrator.md`, the same text in `skills/agent-swarm/SKILL.md`; laws 4 and 5 in `rules/AGENTS.md`; merge-policy sentence in `skills/d3n-plan-intake/SKILL.md`.
- Rule text — generic rule 4 in `scripts/sync-adapters.mjs`, R-010 and R-011 in `scripts/schemas/constitution.json`.
- Tests — `tests/v3/autonomy-prompts.test.mjs`; golden file `d3n-plan-intake.expected.md` (one line).
- `d3n-swarm verify` -> 2017 pass, 0 fail, 0 skipped. Reviews: `spec` PASS, `quality` PASS (second round; the first `quality` review failed with 4 Important findings).
- Docs: `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md`, `docs/BACKLOG.md`.

## Frozen Contracts & Invariants

- C-04, C-05 and INV-01 to INV-07. The prompts go further than the text of C-04 in four places; the spec review found no contradiction:
  - Resume also continues at the merge when every plan of a group is closed and committed but not merged.
  - The final check first looks for missing lessons of a merged group.
  - A plan with a `group` always runs in its own worktree, also with `manual` and also when only the plan directory is given. Otherwise `verify-merge` can never merge the group.
  - A dirty group worktree without a run is a reason to ask the human.

## Known Gaps & Deferred

- Live checks: all rows in `plan.md`, "Live check". The user starts them before the PR is merged.
- The installed `d3n-swarm` is 0.2.0 and does not return `autonomy`. The prompts treat that as `manual`, so a live check needs the build from this branch.
- From the quality review (Minor, not fixed):
  - If a group's worktrees were removed with git but the branches remain, `spec worktree open` refuses with `E_RUN_EXISTS`. The prompts do not say what to do then. Suggested text: never delete the branches; run `verify-merge`, or stop if it refuses.
  - `CHANGELOG.md` does not mention that a grouped plan given as a plan directory now runs in a worktree, also with `manual`.
- Not checked: which repository `gh pr create` picks when `origin` is a fork.
- The flow is instructions, not code. The hook does not check `autonomy`.

## After Close

On 2026-12-23, five live cases passed on Claude Code with a fake `gh`. The user agreed to describe them in the README and CHANGELOG before all rows of "Live check" are done, with the open ones listed. They led to a fix in `spec worktree list`. The two Minor findings above are fixed: when `open` refuses because the branches exist, the prompts say to stop and ask the human.

## Pitfalls & Lessons

- The first version put the group rules only in the section after `close`. A new session starts at the top of the prompt, so after a kill before the merge it had no route to the merge. See `docs/LESSONS.md`, `[Plan]`.
- The first tests covered every step, but not the sentences that lead from one step to the next. See `docs/LESSONS.md`, `[Test]`.
- `task brief` leaves out the Test Matrix. Each worker was told to read `plan.md` as well.

## Next Exact Action

The user reviews and approves the commit, then decides on the live checks. No push and no PR yet.
