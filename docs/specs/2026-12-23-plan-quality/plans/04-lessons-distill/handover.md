Outcome: closed
Run: 04-lessons-distill-20261223T093705Z
Base: b8b5d110d721205b36b778d413d7f05d99aab195

# Handover: 2026-12-23-plan-quality / 04-lessons-distill

## Summary

- **Spec-Id:** `2026-12-23-plan-quality`
- **Plan-Id:** `04-lessons-distill`
- **Branch:** `feat/plan-quality`
- **Result:** `close` returns the number of lessons. From 40 up it also returns and prints the path of `spec/DISTILL.md`, the procedure for distilling them. This is the last plan of the spec; the first distilling is still to do.

## Completed (with proof)

- AC-1 to AC-3: `countLessons` and `DISTILL_THRESHOLD` in `scripts/lib/cmd/close.mjs`; the reminder line in `scripts/swarm.mjs`.
- AC-4: `spec/DISTILL.md`. AC-5: the close step in `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`.
- AC-6: "Next Exact Action" below.
- Tests: `tests/v3/lessons-reminder.test.mjs`, 18 tests. Each rule and each sentence they cover was broken once in a temporary copy, and a test went red every time.
- `d3n-swarm verify` ran the full suite after the last change. Reviews: `spec` and `quality`.
- Docs: `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md`, `docs/BACKLOG.md`. README and CHANGELOG now also say that a change by the user at the approval starts the design challenge again (left over from plan 02).

**Check of the `quality` finding**, run live with Sonnet on a small list, one run per version: the session was stopped after the first approved row. With the old text, the next session did not know the approved table and proposed again. With the new text it continued from `docs/lessons-distill.md`. The steps from the commit to the PR were not reached, because the test session had no permission for git.

## Frozen Contracts & Invariants

- C-08 and C-09 are unchanged. The threshold is fixed at 40; a new number is a separate change to `close.mjs`, C-08, the tests and the docs.

## Known Gaps & Deferred

- The installed `d3n-swarm` is an older build, so the reminder appears only after the bundle is updated.
- `skills/d3n-plan-intake/SKILL.md` accepts a `design.md` that is still `DRAFT` (from plan 02). It is not in the backlog yet; the user decides.
- `spec/DISTILL.md`, two Minor review findings, not fixed:
  - The saved table is on the work branch, so a session that starts on another branch does not see it and proposes again.
  - It tells the agent to commit, but does not say that approving the table covers those commits. Ask for both approvals together.
- Whether a distilled lesson stops the mistake from coming back is untested.

## Pitfalls & Lessons

- The orchestrator passed on review findings and worker reports without checking them, until the user asked how anyone knows that they are right. New `[Test]` lesson in `docs/LESSONS.md`. The finding of plan 04 was then reproduced; the one of plan 02 was only shown to be fixed, not reproduced on the old text.
- The first `quality` review failed because `spec/DISTILL.md` did not save the approved table, so a stopped session lost it. That is the `[Plan]` lesson about resumable flows. It was in `docs/LESSONS.md`, but not in the brief of the worker who wrote the file.
- An acceptance criterion about the handover can only be reviewed when the handover exists. It was written before the reviews.

## Next Exact Action

1. The user approves the commit of this plan.
2. **First distilling**, outside a run, on `feat/plan-quality`, following `spec/DISTILL.md`: propose one row for each lesson in `docs/LESSONS.md` (53 today; the spec counted 50) and wait for the user's approval, also with `autonomy: "auto"`.
3. Save the approved table as `docs/lessons-distill.md` and commit it. If that file already exists, continue with it and do not propose again. Then apply the approved rows in separate commits. `check` rows that need more than a small test go to `docs/BACKLOG.md`, and their lessons stay.
4. Run `npm test`, then get an independent review of the diff: every removed lesson must have an approved row.
5. If 40 or more lessons remain, ask the user whether to raise the threshold.
6. Add the table and the result to this handover, and delete `docs/lessons-distill.md`.

**Done when** (C-09): every lesson has a row in the approved table, the approved rows are applied and committed, and `npm test` passes.
