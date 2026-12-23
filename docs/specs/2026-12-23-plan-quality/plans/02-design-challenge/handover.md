Outcome: closed
Run: 02-design-challenge-20261223T091119Z
Base: e4d04ef616ce1649056fd5b3d779594f1b2c966f

# Handover: 2026-12-23-plan-quality / 02-design-challenge

## Summary

- **Spec-Id:** `2026-12-23-plan-quality`
- **Plan-Id:** `02-design-challenge`
- **Branch:** `feat/plan-quality`
- **Result:** `d3n-brainstorm` asks for the business context first, then has a subagent with an empty context try to disprove `design.md` before the user approves it. The short variant ships, as the pilot decided. Plan 03 was removed from `spec.json` before the start.

## Completed (with proof)

- AC-1: `spec/CHALLENGE.md` is byte-identical to `benchmarks/design/baseline.md`.
- AC-2 to AC-6: `skills/d3n-brainstorm/SKILL.md` sections 1, 2, 7 and 8; `spec/DESIGN.template.md` has `## Business Context`.
- AC-7: one new bullet in `skills/d3n-plan-intake/SKILL.md`. AC-8: item 7 of `agents/spec-reviewer.md` has S2, not S1.
- AC-9 and docs: see the `Docs:` line.
- Tests: `tests/plan-quality.test.mjs`. `d3n-swarm verify`: 2126 pass, 0 fail, 0 skipped. Every clause was deleted once in a temporary copy, and each deletion turned a test red (TC-08; the list is in the exit record of `tests`).
- Reviews: `spec` and `quality`. The first `quality` review failed: a restart lost the decisions that had to be settled again. They are now marked `to settle again` in `design.md`.
- Docs: `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md`. `docs/BACKLOG.md` is updated in plan 04.

**Live check** on Claude Code with Sonnet, in a scratch repo, with this branch bound over the installed bundle. $0.70 in total; $4.08 of the $20 limit is spent (`quota.md`).

- First session: the first question was about budget and provider, before any technical one. The subagent got only the two paths. Round 1 found one `Critical` and nine other problems, the design was changed, and a new subagent ran round 2. The approval request named the rounds, the open points, and that nothing was rejected. The design stayed `DRAFT`. The answer nobody knew was marked `assumption`.
- Second session, after the fix: a new session on that design, with one ADR marked by hand, asked about that ADR first and said that the challenge comes next.
- Different from the expected flow: the approval request summarized the findings by topic instead of listing each one, and said that the fixes after round 2 were not reviewed again.

## Frozen Contracts & Invariants

- C-01 to C-04 are unchanged. TC-05 in `plan.md` says that `spec-reviewer` also points to `spec/CHALLENGE.md`. That is true only for the full variant; the code and tests follow C-03.
- The limit of 3 rounds counts per session. A new session starts the challenge again, because the old findings are not saved.

## Known Gaps & Deferred

- `skills/d3n-plan-intake/SKILL.md` section 1 uses any existing `design.md`, also one that is still `DRAFT`, so starting there skips the challenge and the approval. This plan allowed only one new bullet in that file.
- `README.md` and `CHANGELOG.md` say that the challenge runs again only when `Critical` findings change the design. A change by the user at the approval, or the answer to a finding written as a question, also starts it again. Plan 04 owns both files; fix the sentence there.
- Not tried live: a harness without subagents, a challenge that does not finish, 3 rounds, a user who changes something at the approval, Antigravity and Codex CLI.
- The two scratch sessions left transcripts in the Claude Code history of this machine.

## Pitfalls & Lessons

- A step that changes a file and then asks questions loses the open questions when the session dies. The changed file looks finished to the next session. Added to the `[Plan]` lesson about resumable flows in `docs/LESSONS.md`.
- Run the live check before the reviews: a prompt that must change after a review costs another review start.
- The hook refuses every `git commit` during a run, also in a scratch repo. A scratch repo for a live check has to work without commits.

## Next Exact Action

1. The user approves the commit of this plan.
2. Start `plans/04-lessons-distill`. Its `docs` task also marks benchmark level 2 and the challenge as done in `docs/BACKLOG.md`, because plan 03 was skipped. In the same task, fix the README and CHANGELOG sentence named above, and add the `DRAFT` gap to the backlog if the user agrees.
