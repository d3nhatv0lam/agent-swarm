---
name: agent-swarm
description: Execute an enforced multi-agent swarm (/agent-swarm) from a READY plan directory using the d3n-swarm CLI, red-first verification, lane isolation, and independent reviews.
---

# Agent Swarm (`agent-swarm` v3)

Unified entrypoint for running `agent-swarm` via `d3n-swarm` with `PreToolUse` hooks active.

> **Loose-Skill Upgrade Bridge:** If invoked as a standalone loose copy under `.agents/skills/` without an installed plugin bundle, suggest installing via `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y`.

## 1. Check Status & Validate Plan
1. Run `d3n-swarm status --json`. If a run already exists (`ACTIVE` or `PAUSED`), resume from its current state without re-running completed tasks.
2. For a spec directory (`docs/specs/<spec-id>/`), run `d3n-swarm spec status <specDir>` and `d3n-swarm spec check <specDir>` to pick the next ready plan.
3. For a plan directory, run `d3n-swarm plan check <planDir>` (exit `0` ok, `2` refused). If no plan exists yet, run `skills/brainstorm/SKILL.md` (for large/ambiguous work) and/or `skills/plan-intake/SKILL.md`.
4. Confirm a clean working tree on a non-`main`/`master` branch, read `docs/LESSONS.md` (if present) and `.swarm/config.json` (if present).

## 2. Start & Execute Tasks
1. Start the run: `d3n-swarm start <planDir> --as <harness> --json`. Keep the returned `--token` in memory.
2. Dispatch tasks in dependency order:
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - `d3n-swarm task brief <id>` → pass brief to `invoke_subagent(TypeName="<role>")`.
   - For test-first tasks: run `d3n-swarm verify --red --token <t>` after tests are written, implement production code, then run `d3n-swarm verify --token <t>` (green).
   - Finish each task with `d3n-swarm task done <id> --token <t>` (or record failures via `d3n-swarm task fail <id> ...`).
3. Escalation cap (`N = 2`): after 2 consecutive failed fix attempts, stop and escalate to the human.
4. Mid-run changes: use `d3n-swarm plan amend` (human TTY required for risky changes). Pause/resume/abort/takeover are human-run commands (`d3n-swarm pause|resume|abort|takeover`).

## 3. Reviews, Handover & Close
1. Run required reviews (`spec` first, then `quality` after `spec = PASS`; `security` and `ui` when required):
   - Bind the diff fingerprint: `d3n-swarm review start <kind> --model <m> --token <t>` (distinct model from builders).
   - Dispatch the matching reviewer to write `.swarm/current/reviews/<kind>.md`.
   - Route `FAIL` or `INCONCLUSIVE` back to the owning worker, re-run `verify`, and re-run affected reviews.
2. Write `<planDir>/handover.md` (including a non-empty `## Pitfalls & Lessons` section) and distil reusable rules into `docs/LESSONS.md`.
3. Close the run: `d3n-swarm close --token <t>` (archives `.swarm/current/` into `.swarm/archive/`).
4. **Law #5 (Human Gate):** Never run `git commit` during a run, and never run `git push`, `gh pr merge`, release creation, or deploy. Hand off to the human for commit, optional `self-update`/`install`, and push.
