---
name: agent-swarm
description: Execute an enforced multi-agent swarm (/agent-swarm) from a READY plan directory using the d3n-swarm CLI, lane isolation, green verification, and independent reviews.
---

# Agent Swarm (`agent-swarm`)

Unified entrypoint for running `agent-swarm` via `d3n-swarm` with `PreToolUse` hooks active (generic installs have no hooks). You act as the `orchestrator`. If `d3n-swarm` is not on `PATH`, run `node <bundle>/scripts/swarm.mjs` in its place.

> **Loose-Skill Upgrade Bridge:** If invoked as a standalone loose copy under `.agents/skills/` without an installed plugin bundle, suggest installing via `npx @d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y`.

## 1. Check Status & Validate Plan
1. Run `d3n-swarm status --json`. If a run already exists (`ACTIVE` or `PAUSED`), resume from its current state without re-running completed tasks.
2. For a spec directory (`docs/specs/<spec-id>/`), run `d3n-swarm spec status <specDir>` and `d3n-swarm spec check <specDir>` to pick the next ready plan. For parallel `group`s, open isolated linked worktrees with `d3n-swarm spec worktree open <specDir> --group <group>`, track them with `spec status` / `spec worktree list`, verify merges with `spec worktree verify-merge`, and clean up with `spec worktree clean`.
3. For a plan directory, run `d3n-swarm plan check <planDir>` (exit `0` ok, `2` refused — including unresolved `[NEEDS CLARIFICATION]` or `## Open Questions`). If no plan exists yet, run `<bundle>/skills/d3n-brainstorm/SKILL.md` (for large/ambiguous work) and/or `<bundle>/skills/d3n-plan-intake/SKILL.md`.
4. Confirm a clean working tree on a non-`main`/`master` branch, read `docs/LESSONS.md` (if present) and `.swarm/config.json` (if present).

## 2. Start & Execute Tasks
1. Start the run: `d3n-swarm start <planDir> --as <harness> --json`. Keep the returned `--token` in memory.
2. Dispatch tasks in dependency waves:
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - **Choosing `<m>`:** take the first available entry of the list for the task's weight, or `reviewer` for a review: `models` in `plan.json`, else in `.swarm/config.json`, else in the bundle's `models.json`. `*` in an entry stands for a version; pass the real name and keep the harness prefix. On Antigravity, run `agy models` first to see what this account has, then pass `agy:<name>` without the effort suffix (`-high`). If it fails, try the entries in order. For a review, prefer an entry that no builder used.
   - `d3n-swarm task brief <id>` (includes `# Task Brief: <id>`, `contractNotes`, and `testFiles`) → pass verbatim as the prompt of a `<role>` subagent (Antigravity `invoke_subagent(TypeName="<role>")`, Claude Code `Agent(subagent_type="<role>")`, Codex the `<role>` agent with `-` written as `_` and `SWARM_TASK=<id>` set) so hooks pin `sessionId -> taskId` for parallel same-role tasks.
   - Finish each task with `d3n-swarm task done <id> --token <t>` (locks `task.files`, unlocks downstream `deps`), or record failures via `d3n-swarm task fail <id> ...`.
3. Run `d3n-swarm verify --token <t>` once implementation and tests are complete to record fresh green suite evidence.
   - **Docs sync, before `verify`:** list the changed files and search the docs for what changed. If docs are stale, reopen the task that owns them; if no task owns them, use `d3n-swarm plan amend`. Record `Docs: <updated files>` or `Docs: none — <reason>` in the handover. Editing docs after `verify` makes its evidence stale.
4. Escalation caps (`config.retries`, defaults `maxAttempts=2`, `maxReopens=2`, `maxReviewStarts=3`, `maxQuotaRetries=6`): when any task or review kind hits `E_ATTEMPTS_EXHAUSTED`, stop and escalate to the human.
5. Mid-run changes: use `d3n-swarm plan amend` (human TTY required for risky changes). Pause/resume/abort/takeover are human-run commands (`d3n-swarm pause|resume|abort|takeover`).

## 3. Reviews, Handover & Close
1. After **all** tasks are `done` (`review start` enforces `E_TASKS_OPEN`), run required reviews (`spec` first, then `quality` after `spec = PASS`; `security` and `ui` when required):
   - Bind the diff fingerprint: `d3n-swarm review start <kind> --model <m> --token <t>` (distinct model from builders when available in harness pool).
   - Dispatch the matching reviewer with the model and effort in the returned `dispatch` payload, to write `.swarm/current/reviews/<kind>.md`. `close` refuses a `PASS` without a real `Evidence:` bullet.
   - Pass the returned `scope` to the reviewer unchanged. A repeated review covers only what changed since that reviewer's last verdict. Add `--full` when the fix touches a shared contract or a widely used helper.
   - On `FAIL`: run `d3n-swarm task reopen <id> --reason "<finding>" --token <t>`, re-dispatch the owning worker to fix the root cause, mark `task done`, re-run `d3n-swarm verify --token <t>`, and re-run affected reviews.
   - On `INCONCLUSIVE`: there is no defect to fix, so do not reopen a task. Run `review start` again if the reviewer can finish now. If it lacks something you cannot give it, such as a browser, stop and ask the human.
2. Write `<planDir>/handover.md` (including a non-empty `## Pitfalls & Lessons` section) and distil reusable rules into `docs/LESSONS.md` (or record `Lessons: none — <reason>`).
3. Close the run: `d3n-swarm close --token <t>` (archives `.swarm/current/` into `.swarm/archive/`).
4. **Law #5 (Human Gate):** Never run `git commit` during a run, and never run `git push`, `gh pr merge`, release creation, or deploy. Hand off to the human for commit, optional `self-update`/`install`, and push.
