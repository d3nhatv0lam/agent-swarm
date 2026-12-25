Outcome: closed
Run: 01-review-loop-and-ui-checks-20261225T074009Z
Base: a39ee7490bd8d3dbf6829e0284a0bac6e852f3ad

# Handover: 2026-12-25-live-run-fixes / 01-review-loop-and-ui-checks

## Summary

- **Spec-Id:** `2026-12-25-live-run-fixes`
- **Plan-Id:** `01-review-loop-and-ui-checks`
- **Branch:** `feat/live-run-fixes`
- **Status:** done. A fix for a wrong behavior goes back to review only with a failing test first, and the UI skill has 10 checks that `code-agent` reads too.

## Completed (with proof)

- C-01 in `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`; C-02 in `skills/d3n-ui-audit/SKILL.md`, `agents/code-agent.md` and `agents/ui-agent.md`; 23 tests in `tests/v3/review-loop.test.mjs`.
- `npm test`: 3132 pass, 0 fail, 1 skipped (Windows only). Reviews: `spec` PASS, `quality` PASS after one fix.
- Docs: `README.md`, `CHANGELOG.md`.

## Frozen Contracts & Invariants

- C-01 and C-02 of `contracts.md`, as amended during this run.

## Known Gaps & Deferred

- No agent was tried live with the new texts, so whether agents follow them is not proven.
- A stepper that saves each press can be read as a violation of check 2 (Minor).
- `plan amend` does not count a new task as risky, and it clears the review counters. So an orchestrator can pass a retry cap without a human. This was there before; it goes into the backlog.

## Pitfalls & Lessons

- The first contract let the orchestrator add a test task when the old one had used up its reopens. It contradicted the rule that a cap stops the run → the plan audit proposed the clause as a way out and nobody compared it with the stop rules → search the prompts for every rule about the same limit before a way out of it goes into a contract.

## Next Exact Action

Start `02-plan-packages`.
