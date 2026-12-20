---
name: agent-swarm
description: Execute an enforced 3-layer multi-agent swarm (/agent-swarm) from a READY plan file or turn a raw feature goal into a validated plan via plan-intake and execute Phases 0–4 with Spec-First TDD, run-locked single-flight builds, and independent two-stage sha256 reviews.
---

# Enforced 3-Layer Agent Swarm (`agent-swarm`)

Unified entrypoint for running `agent-swarm` in **Enforced Mode** (`invoke_subagent` with `PreToolUse` hooks active, distinct from Antigravity's built-in unhooked `/swarm` UI board).

> **Loose-Skill Upgrade Bridge (`npx skills`):** If this skill was invoked as a standalone loose copy from `.agents/skills/` without an installed `agent-swarm` plugin bundle (hooks, agents, presets, scripts), prompt the user once to upgrade via `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y` (which installs the full bundle, safely clears stale loose copies while keeping sibling skills, and configures the active harness).

## 1. Route Input: Plan Path, Task Folder, Raw Goal, or Resume
1. **Resume Check (New Context Window or Post-`/compact`):** If `.swarm/CHECKPOINT.md` exists (especially with `Run-State: PAUSED_HANDOFF` or `RUNNING`) or the user asks to resume a task folder, run `node <bundle>/scripts/resume.mjs --repo . --json` (read-only; every role may run it), act on its `driftWarnings` first, then continue from `nextAction` (still reading the latest handover in `.swarm/handovers/` or `docs/tasks/<task-id>/handovers/` that it points to) without re-running completed lanes.
2. **Existing plan path** (e.g. `docs/plans/<task>.md` or `docs/tasks/<task-id>/plans/NN-<slug>.md`):
   - Run **Stage 1 (Structural Gate)** via `node <bundle>/scripts/check-plan.mjs --plan <repo-relative-plan> --json`. If exit `2` (`PLAN_NOT_READY`), fix gaps via `plan-intake` until exit `0` (`READY`).
   - Run **Stage 2 (Semantic `[plan-audit]`)** via `spec-reviewer` (`TIER_2_REVIEWER`) for multi-agent plans (`!suggestSingleAgent`), auditing the 6 edge-case groups and Anti-False-Green NFR verification layers. When `plan.requireAudit: true`, `spec-reviewer` writes `.swarm/reviews/plan.md` (`Verdict: PASS`, `Reviewed-Plan: sha256:<hex>` from `check-plan.mjs --plan <path> --fingerprint`) before `Status: ACTIVE` (**never** writing `.swarm/reviews/spec.md` in Phase 0).
3. **Task folder path** (`docs/tasks/<task-id>/`):
   - Run `node <bundle>/scripts/check-task.mjs --task <repo-relative-task-folder> --json` (exit `0` OK, `2` `TASK_NOT_READY`, `1` usage/unreadable).
   - Read `TASK.md` and `contracts.md` (if present), pick the next `READY` plan in `## Plans` whose `Depends-On` plans are all `CLOSED` (`nextRunnable`), and run the Two-Stage Plan Gate above on that plan.
4. **Raw feature request or goal (no plan yet):**
   - For Epic/MVP or ambiguous architectural work, run `skills/brainstorm/SKILL.md` first (`design.md` + `TASK.md` `DRAFT`), obtain user approval, then run `skills/plan-intake/SKILL.md` (`contracts.md` + `plans/NN-*.md`).
   - For smaller, clear goals, run `skills/plan-intake/SKILL.md` directly to produce a `READY` plan and present it for approval before Phase 0.
5. **Soft Size Gate:** If `check-plan.mjs` reports `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`), ask the user whether to complete the task directly as a single agent or proceed with a multi-agent swarm.

## 2. Phase 0 — Branch, Presets, State, Lessons & Spec-First Test Matrix
Follow `agents/orchestrator.md` and `spec/SWARM_SPEC.md` strictly as Layer-1 Orchestrator (`TIER_1_FRONTIER` — never edit production, test, doc, or review verdict files directly):
1. Check `git status --short`, ensure a non-`main`/`master` working branch, and capture the 40-hex `Base Commit` (`git rev-parse HEAD`).
2. Read `docs/LESSONS.md` (if present) and run `node <bundle>/scripts/detect-presets.mjs --repo . --write` to populate `.swarm/swarm.config.json`.
3. Write `.swarm/SHARED_MEMORY.md` (`- **Status:** \`ACTIVE\``, `- **Source Plan:** \`<repo-relative-plan>\``, `- **Base Commit:** \`<sha>\``, **Dynamic Roster Rationale**, frozen **Shared Contracts**, **Spec-First Test Matrix**), `.swarm/CHECKPOINT.md` (C-10), `.swarm/lessons.draft.md`, `.swarm/inbox.md`, and `.swarm/roles.json` (prefer `roles.<role>.owns` + optional `"defaultMainRole": "orchestrator"`).

## 3. Phases 1–3 — Handover Briefs, Checkpoints, Pivots & Two-Stage Review
1. **Spawning & C-05 Input Handover Briefs:** Invoke every worker via `invoke_subagent(TypeName="<role>")` (using tier mappings from `models.json`). On Antigravity, `PostToolUse(invoke_subagent)` binds `<childConversationId> -> { role }` in read-only `.swarm/.hook-sessions.json`; also record per-session `owns` overrides in `.swarm/roles.json`. Send every worker a **C-05 Input Handover Brief** (embedding relevant `docs/LESSONS.md` rules under `PITFALLS` and relaying prior C-06 `DOWNSTREAM:` notes).
2. **Phase 1 (Spine-First Writes or Optional Worktrees):** Default to **Spine-First** (`Phase 1A` shared wiring -> `Phase 1B` parallel disjoint `code-agent` + `test-agent` writes; serialize `[escalate] NEED_SPINE_EDIT`). Use `node <bundle>/scripts/worktree.mjs` only for `(worktree)`-annotated overlapping `code-agent` sub-lanes and merge back before Phase 2. Dependency/lockfile-mutating installs stay blocked while `ACTIVE` unless frozen or explicitly authorized. Hold heavy builds/tests until Phase-1 writes finish.
3. **Checkpoint, Exit Records & Mid-Run Pause:** Update `.swarm/CHECKPOINT.md` at every phase transition and collect C-06 `LESSONS:` into `.swarm/lessons.draft.md`. Before `/compact` or at ~150k tokens, **pause** by writing `.swarm/handovers/<plan-id>-pause.md` and setting `Run-State: PAUSED_HANDOFF` in `.swarm/CHECKPOINT.md` (while paused, only the Orchestrator root session — not a `SWARM_ROLE` worker or subagent — has lane/allowlist/dependency/run-locked checks relaxed; Law #5, review files, governance, and state-file guards stay enforced). **Resume** by setting `Run-State: RUNNING` in `.swarm/CHECKPOINT.md`, then running `node <bundle>/scripts/resume.mjs --repo . --json`.
4. **Phase 2 (Single-Flight, Composable Audits & Pre-Review Docs):** Wrap heavy commands (`fast-executor`, `test-agent`) in `node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>`, run parallel read-only `security-agent` / `ui-agent` audits (`ui-agent` activates `skills/ui-audit/SKILL.md` on `uiGlobs`), and run conditional `docs-agent` **before** Phase 2.5 reviews.
5. **Phase 2.5 (Independent Two-Stage Review) & Phase 3 (`[pivot]`):**
   - Run `spec-reviewer` (`TIER_2_REVIEWER`) first to write `.swarm/reviews/spec.md` (`PASS`, `FAIL`, or `INCONCLUSIVE`, with `Evidence:` for `PASS` and `Reviewed-Diff: sha256:<hex>` from `node <bundle>/scripts/check-close.mjs --repo . --fingerprint`).
   - Once `spec = PASS`, run `quality-reviewer` (`TIER_2_REVIEWER`, activating `skills/nfr-audit/SKILL.md` on hot paths / C-04) to write `.swarm/reviews/quality.md` (`PASS`, `FAIL`, `INCONCLUSIVE`, or threshold-verified `SKIPPED`).
   - When UI review is required (C-09), `ui-agent` writes `.swarm/reviews/ui.md` (`PASS`, `FAIL`, `INCONCLUSIVE`, or `SKIPPED` only when not required) with `Evidence:` (artifacts, measured latencies).
   - Route `Critical`/`Important` failures or `INCONCLUSIVE` to Phase 3 (`N = 2`, Systematic Debugging + Receiving Code Review); apply **C-07 `[pivot]`** at the 4 pivot points (`escalate-N2`, `NEED_SPINE_EDIT`, `change-request`, `phase-transition`), refreshing docs and review fingerprints afterward.

## 4. Phase 4 — Final Audit, Close Gate, Boundary Protocol, Lessons Loop & Law #5
1. Audit `git status --short` and `git diff <baseCommit>` for lane boundaries and **0 deleted/weakened test assertions**, and re-run the proof test command via `run-locked.mjs`.
2. Run `node <bundle>/scripts/check-close.mjs --repo . --json` and confirm exit `0` (`CLOSE_OK`).
3. Record verified outputs in `Evidence Ledger` and flip `.swarm/SHARED_MEMORY.md` to `- **Status:** \`CLOSED\`` while keeping `Deployment: LOCKED — PENDING_USER_APPROVAL`.
4. **Boundary Protocol & Lessons Loop (Post-`CLOSED`, after hooks deactivate):**
   - For task folders, update `docs/tasks/<task-id>/TASK.md` (`Status: CLOSED`, `Closed Commit`, `Checklist`, `Handovers`, and `Lifecycle` at task boundaries) and write `docs/tasks/<task-id>/handovers/<plan-id>-close.md`.
   - Distil reusable Prevention Rules from `.swarm/lessons.draft.md` into `docs/LESSONS.md` (`<= 80` lines total, `<= 8` per tag `[UI]`/`[NFR]`/`[Infra]`/`[Test]`/`[Plan]`, merge duplicates).
   - Create the **boundary commit** before capturing `Base Commit` for the next plan.
   - Finally (before the next plan's Phase 0), run `node <bundle>/scripts/archive-run.mjs --repo .` (moves the `CLOSED` run into `.swarm/runs/<task-id>/<plan-id>-<YYYYMMDD-HHmm>/`; refuses unless `Status: CLOSED`; Orchestrator-only while `ACTIVE`; use `--dry-run` to preview), then run `node <bundle>/scripts/check-task.mjs --task docs/tasks/<task-id>` to pick the next plan.
5. **Law #5:** Never run `git push`, `gh pr merge`, release creation, or deploy commands, and when self-hosting on `agent-swarm`, wait for human confirmation before running `node scripts/self-update.mjs`, `node scripts/install.mjs`, or `npx github:d3nhatv0lam/agent-swarm` after `Status: CLOSED`.
