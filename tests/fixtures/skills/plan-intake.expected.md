---
name: plan-intake
description: Portable pre-plan intake skill for agent-swarm. Turns design.md or a clear request into contracts.md and check-plan-ready plans with Plan Size Guard and NFR/scale checks.
---

# Plan Intake (`plan-intake`)

Turn `docs/tasks/<task-id>/design.md` (from `brainstorm`) or an already-clear task request into validated, `check-plan`-ready plan(s) and frozen contracts before starting an `agent-swarm` run. Works on Antigravity, Claude Code, Codex CLI, and generic `AGENTS.md` setups.

> **Loose-Skill Upgrade Bridge (`npx skills`):** If this skill was invoked as a standalone loose copy from `.agents/skills/` without the full `agent-swarm` plugin bundle installed (hooks, agents, presets, scripts), prompt the user once to upgrade via `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y` (which installs the full bundle, safely clears stale loose copies while keeping sibling skills, and exports the harness integration).

## 1. Pre-Interview Codebase & Lessons Check
1. Inspect the repository first (`AGENTS.md`, project manifests, directory layout, `docs/tasks/`, `docs/plans/`, and files relevant to the request).
2. Read `docs/LESSONS.md` (if present) and carry relevant Prevention Rules into plan contracts, pitfalls, and test cases.
3. If `docs/tasks/<task-id>/design.md` exists, use it as the primary input and skip already-settled decisions. If the request is a vague Epic/MVP with no `design.md`, run `.agents/plugins/agent-swarm/skills/brainstorm/SKILL.md` first.
4. **Expansion Discovery Mode:** When asked to plan upgrades on an existing repo, inspect `README.md`, `CHANGELOG.md`, `docs/plans/`, `spec/`, and `tests/` first so plans ground in real architecture and invariants. Never ask questions the codebase already answers.

## 2. Targeted Gap Interview & Plan Size Guard
Only ask follow-up questions for unresolved gaps, walking **one question at a time**:
- Ask one focused question per turn with a **recommended answer** and brief trade-offs when relevant.
- **Mandatory NFR / Scale Question (Data Lists & UI):** Whenever the task touches data lists, tables, search/filter views, or UI interactions, explicitly establish `Expected Data Scale`, `Performance Budget`, and `Verification Layer` (C-04; fallback when undeclared: local UI `> 1000ms` = `BLOCKER`).
- **Plan Size Guard (Multi-Plan Splitting):** Split into a task folder (`docs/tasks/<YYYY-MM-DD>-<slug>/` with `TASK.md` from `.agents/plugins/agent-swarm/spec/TASK.template.md`, `contracts.md` from `.agents/plugins/agent-swarm/spec/CONTRACTS.template.md`, and sequential `plans/NN-<slug>.md`) whenever estimated scope exceeds **any** of:
  - `> 15` files, OR
  - `> 10` acceptance criteria, OR
  - `> 2` subsystems, OR
  - `> 1` context window.
  Label `Parallel-Group` in `## Plan Metadata` (C-03) **only** when dependencies (`Depends-On`) are done and `Scope / Lanes` are completely disjoint; parallel plan runs remain opt-in (never auto-spawned). Small 1-plan tasks may still use `docs/plans/YYYY-MM-DD-<slug>.md` without a task folder.
- Resolve every required section so zero ambiguities remain:
  1. **Objective** — what changes, why, and the user-visible outcome.
  2. **Acceptance Criteria** — verifiable markdown checkboxes (`- [ ] ...`) checkable by command, test, or diff.
  3. **Scope / Lanes** — exact repo-relative backticked paths/globs per role, keeping parallel lanes disjoint (**Spine-First** `Phase 1A -> Phase 1B` for shared wiring, or explicit `code-agent (lane: <id>, worktree)` when overlapping parallel worktrees are required).
  4. **Contracts** — frozen interfaces shared across lanes (signatures, DTOs, CLI flags, exit codes, file formats), or `None`.
  5. **Test Matrix** — concrete `TC-xx` seeds covering all 6 edge-case groups (`null/empty`, `inclusive/exclusive boundaries`, `concurrency / duplicate submit`, `scale / large dataset`, `malformed / untrusted input`, `I/O / error recovery`) plus Anti-False-Green NFR verification at the right layer.
  6. **Out of Scope** — explicit exclusions so agents do not drift.
  7. **Open Questions** — resolve every decision so this section is `None.`.

## 3. Fill `.agents/plugins/agent-swarm/spec/PLAN.template.md`
1. Save each plan to a repo-relative path (`docs/tasks/<task-id>/plans/NN-<slug>.md` for multi-plan tasks, or `docs/plans/YYYY-MM-DD-<slug>.md` for small 1-plan tasks). Never write outside the repo root.
2. Follow `.agents/plugins/agent-swarm/spec/PLAN.template.md` and replace every `<placeholder>` line with real content:
   - `## Plan Metadata` *(optional; required in task folders — `Task-Folder`, `Depends-On`, `Parallel-Group`, `Inherited-Invariants`)*
   - `## Objective`
   - `## Acceptance Criteria` (at least one `- [ ]` checkbox)
   - `## Scope / Lanes` (one backticked path/glob per bullet)
   - `## Contracts`
   - `## Test Matrix`
   - `## NFR & Performance Budget` *(optional; required for lists/UI/scale — `Expected Data Scale`, `Performance Budget`, `Verification Layer`)*
   - `## Out of Scope`
   - `## Open Questions` (`None.`)

## 4. Self-Review Against Codebase & Validate Until `READY`
1. **Semantic Pre-Flight Self-Review (before running `.agents/plugins/agent-swarm/scripts/check-plan.mjs`):**
   - Every path/glob in `## Scope / Lanes` maps to at least one item in `## Acceptance Criteria`, `## Contracts`, or `## Test Matrix` (zero orphan scope files), and every cited repo path or helper exists on disk.
   - Every lane respects canonical role boundaries (`owns` / `mustNotTouch` / `readOnly` in `agents/*.md`) with zero bidirectional overlaps; annotate `(roles.json owns)` when extending `docs-agent` to extra doc/spec paths, and include manifest + lockfile paths (or plan `config.dependencies.allowInstall: true`) if dependencies change.
   - Any new CLI script mutating `.swarm/*` state files is covered in `policy-core` / `lanes.mjs`.
2. Run **Stage 1 (Structural Gate)** against each saved plan:

```bash
node .agents/plugins/agent-swarm/scripts/check-plan.mjs --plan <repo-relative-plan-path> --json
```

Handle the exit code strictly:
- **Exit `0` (`READY`):** All required sections, bidirectional lane boundaries, and `openQuestions === 0` pass (`STRUCTURAL_GATE_PASSED` on human stdout for multi-agent plans).
- **Exit `2` (`PLAN_NOT_READY`):** Read `missing[]` (including `lane conflict:` diagnostics) and `openQuestions`. Fix mismatches directly or ask the user (one question at a time, with a recommended answer), update the plan, and re-run `.agents/plugins/agent-swarm/scripts/check-plan.mjs` until exit `0`.
- **Exit `1` (usage / unreadable file):** Fix the `--plan` path or CLI flags and re-run.

3. **Stage 2 — Default Phase-0 `[plan-audit]` (Semantic Cross-Tier Critique):** For multi-agent plans (`!suggestSingleAgent`), dispatch `spec-reviewer` (`TIER_2_REVIEWER`, read-only on repo) in Phase 0 to audit repo paths, contracts, the 6 edge-case groups, and Anti-False-Green NFR layers (never writing `.swarm/reviews/spec.md` in Phase 0). When `.swarm/swarm.config.json` sets `plan.requireAudit: true`, `spec-reviewer` writes `.swarm/reviews/plan.md` with `Verdict: PASS` and `Reviewed-Plan: sha256:<hex>` from `node .agents/plugins/agent-swarm/scripts/check-plan.mjs --plan <repo-relative-plan-path> --fingerprint` before `Status: ACTIVE`.

Never set `Status: ACTIVE` in `.swarm/SHARED_MEMORY.md` or spawn swarm workers while the plan is `PLAN_NOT_READY`.

## 5. Soft Size Gate & Hand-off
1. If `.agents/plugins/agent-swarm/scripts/check-plan.mjs` prints `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`, default `<= 2` scope files and `<= 3` acceptance criteria; configurable via `.swarm/swarm.config.json` -> `plan.singleAgent.{maxScopeFiles,maxCriteria}`), **ask the user** whether to run a single agent directly or proceed with a multi-agent swarm. Never auto-block on size.
2. Once `.agents/plugins/agent-swarm/scripts/check-plan.mjs` exits `0` (`READY`) and the user confirms, record the repo-relative plan path under `Source Plan:` in `.swarm/SHARED_MEMORY.md` (and set `TASK.md` `Lifecycle: READY` for task folders) before starting the swarm.
