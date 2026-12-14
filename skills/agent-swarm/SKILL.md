---
name: agent-swarm
description: Execute an enforced 3-layer multi-agent swarm (/agent-swarm) from a READY plan file or turn a raw feature goal into a validated plan via plan-intake and execute Phases 0–4 with Spec-First TDD, run-locked single-flight builds, and independent two-stage sha256 reviews.
---

# Enforced 3-Layer Agent Swarm (`agent-swarm`)

Unified entrypoint for running `agent-swarm` in **Enforced Mode** (`invoke_subagent` with `PreToolUse` hooks active, distinct from Antigravity's built-in unhooked `/swarm` UI board).

> **Loose-Skill Upgrade Bridge (`npx skills`):** If this skill was invoked as a standalone loose copy from `.agents/skills/` without an installed `agent-swarm` plugin bundle (hooks, agents, presets, scripts), prompt the user once to upgrade via `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y` (which installs the full bundle, safely clears stale loose copies while keeping sibling skills, and configures the active harness).

## 1. Route Input: Existing Plan vs New Goal
1. **If the user passed an existing plan path** (e.g. `docs/plans/<task>.md`):
   - Run **Stage 1 (Structural Gate)** via `node <bundle>/scripts/check-plan.mjs --plan <repo-relative-plan> --json`.
   - If exit `2` (`PLAN_NOT_READY`), inspect `missing[]`, fix lane/section gaps (or ask the user one question at a time via `plan-intake`), and re-run `check-plan.mjs` until exit `0` (`READY`).
   - Run **Stage 2 (Semantic `[plan-audit]`)** via `spec-reviewer` (`TIER_2_REVIEWER`) by default for multi-agent plans (`!suggestSingleAgent`). If `.swarm/swarm.config.json` sets `plan.requireAudit: true`, `spec-reviewer` writes `.swarm/reviews/plan.md` with `Verdict: PASS` and `Reviewed-Plan: sha256:<hex>` from `check-plan.mjs --plan <path> --fingerprint` before `Status: ACTIVE` (**never** writing `.swarm/reviews/spec.md` in Phase 0).
2. **If the user passed a raw feature request or expansion goal without a plan file**:
   - Follow `skills/plan-intake/SKILL.md` first to inspect the codebase, interview unresolved decisions (delegating to `/grill-me` when available), write `docs/plans/YYYY-MM-DD-<slug>.md`, and validate via Two-Stage Plan Gate (`check-plan.mjs` + Phase-0 `[plan-audit]`).
   - Present the `READY` plan path to the user for quick approval before activating Phase 0.
3. **Soft Size Gate:** If `check-plan.mjs` reports `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`), ask the user whether to complete the task directly as a single agent or proceed with a multi-agent swarm.

## 2. Phase 0 — Branch, Presets, State & Spec-First Test Matrix
Follow `agents/orchestrator.md` and `spec/SWARM_SPEC.md` strictly as Layer-1 Orchestrator (`TIER_1_FRONTIER` — never edit production, test, doc, or review verdict files directly):
1. Check `git status --short`, ensure a non-`main`/`master` working branch, and capture the 40-hex `Base Commit` (`git rev-parse HEAD`).
2. Run `node <bundle>/scripts/detect-presets.mjs --repo . --write` to populate `.swarm/swarm.config.json`.
3. Write `.swarm/SHARED_MEMORY.md` (full `write_file`) with `- **Status:** \`ACTIVE\``, `- **Source Plan:** \`<repo-relative-plan>\``, `- **Base Commit:** \`<sha>\``, **Dynamic Roster Rationale**, frozen **Shared Contracts**, and the **Spec-First Test Matrix**, plus `.swarm/inbox.md` and `.swarm/roles.json` (prefer `roles.<role>.owns` + optional `"defaultMainRole": "orchestrator"`).

## 3. Phases 1–2.5 — Spine-First / Worktree Lanes, Locked Verification & Two-Stage Review
1. **Spawning & Cross-Harness Identity:** Invoke every worker via `invoke_subagent(TypeName="<role>")` (using tier mappings from `models.json`, or substituting an available distinct tier with a note if a tier hits quota). On Antigravity, `PostToolUse(invoke_subagent)` automatically binds `<childConversationId> -> { role }` in read-only `.swarm/.hook-sessions.json`; also record any per-session `owns` overrides in `.swarm/roles.json` via full `write_file`.
2. **Phase 1 (Spine-First Writes or Optional Worktrees):** Default to **Spine-First** (`Phase 1A` sequential shared wiring -> `Phase 1B` parallel disjoint `code-agent` + `test-agent` writes; workers send `[escalate] NEED_SPINE_EDIT` for shared-file changes). For genuinely overlapping parallel `code-agent` sub-lanes annotated `(worktree)`, use `node <bundle>/scripts/worktree.mjs create/list/cleanup` and merge back before Phase 2. Dependency/lockfile-mutating installs stay blocked while `ACTIVE` unless frozen (`npm ci` / `--frozen-lockfile` / `--immutable`) or explicitly authorized (`dependencies.allowInstall: true` or manifest+lockfile `owns`). Hold heavy builds/tests until Phase-1 writes finish.
3. **Phase 2 (Single-Flight & Pre-Review Docs):** Run `fast-executor` syntax/build checks and `test-agent` test suites wrapped in `node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>`, parallel read-only `security-agent` / `ui-agent` audits when applicable, and conditional `docs-agent` **before** Phase 2.5 reviews.
4. **Phase 2.5 (Independent Two-Stage Review):**
   - Run `spec-reviewer` (`TIER_2_REVIEWER`) first to audit changes since `Base Commit`, capture `node <bundle>/scripts/check-close.mjs --repo . --fingerprint`, and write `.swarm/reviews/spec.md` (`PASS` or `FAIL`).
   - Once `spec = PASS`, run `quality-reviewer` (`TIER_2_REVIEWER`) to write `.swarm/reviews/quality.md` (`PASS`, `FAIL`, or threshold-verified `SKIPPED`) with matching `Reviewed-Diff: sha256:<hex>`.
   - Route any `Critical` or `Important` failures (`Verdict: FAIL`) to Phase 3 repair (`N = 2` retry cap), refreshing docs and review fingerprints afterward.

## 4. Phase 4 — Final Audit, Close Gate & Law #5 Human Gate
1. Audit `git status --short` and `git diff <baseCommit>` for lane boundaries and **0 deleted/weakened test assertions**, and re-run the proof test command via `run-locked.mjs`.
2. Run `node <bundle>/scripts/check-close.mjs --repo . --json` and confirm exit `0` (`CLOSE_OK`).
3. Record verified outputs in `Evidence Ledger` and flip `.swarm/SHARED_MEMORY.md` to `- **Status:** \`CLOSED\`` while keeping `Deployment: LOCKED — PENDING_USER_APPROVAL`.
4. **Law #5:** Never run `git push`, `gh pr merge`, release creation, or deploy commands, and when self-hosting on `agent-swarm`, wait for human confirmation before running `node scripts/self-update.mjs`, `node scripts/install.mjs`, or `npx github:d3nhatv0lam/agent-swarm` after `Status: CLOSED`.
