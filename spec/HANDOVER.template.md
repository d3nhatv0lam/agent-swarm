# Handover: <task-id> / <plan-id> (<pause | close>)

> Written by Orchestrator before a context-window pause (`.swarm/handovers/<plan-id>-pause.md`) or at a plan boundary after `Status: CLOSED` (`docs/tasks/<task-id>/handovers/<plan-id>-close.md`).

## Summary

- **Task-Id:** `<task-id>` | None
- **Plan-Id:** `<plan-id>` | None
- **Branch / Commit:** `<branch>` @ `<sha>`
- **Status:** <Concise summary of current state and outcome>

## Completed (with proof)

- <Lane / AC> — `<path:line>` | `<cmd>` -> exit `<code>`

## Frozen Contracts & Invariants

- <INV-xx / C-xx that must remain intact in subsequent lanes or plans>

## Known Gaps & Deferred

- <Known trade-offs, deferred items, or pending work> | None

## Pitfalls & Lessons

- <Symptom → Root Cause → Prevention Rule> | None

## Next Exact Action

<One concrete, immediately actionable step for the resuming or next-plan Orchestrator.>
