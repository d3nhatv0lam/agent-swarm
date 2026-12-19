# Plan: Checkpoint/Resume (`.swarm/state.json`), Post-Close Auto-Archive (`archive-run.mjs`) & Phase 3 Root-Cause Guard

> Status: SUPERSEDED (never implemented) by `docs/tasks/2026-12-18-agent-swarm-v2.2/plans/03-runtime-continuity.md` (ADR-02: no `.swarm/state.json`; archive + read-only resume kept; Root-Cause-First moved to Plan 01). Do not execute this plan.

## Objective

Add three focused reliability improvements to `agent-swarm` (v2.2) while preserving 100% backward compatibility with v2.1 `SHARED_MEMORY.md` lifecycle hooks and zero runtime dependencies (`Node.js >= 22`):
1. **Machine-readable checkpoint & live-reconciled resume (`scripts/swarm-state.mjs` + `.swarm/state.json`):** Orchestrator updates structured phase/task state via CLI, and a new session can run `resume` to reconcile `.swarm/state.json` against live git diff vs `Base Commit` and `.swarm/reviews/{spec,quality}.md` freshness, outputting a deterministic Resume Brief and next action.
2. **Post-close run archiving (`scripts/archive-run.mjs`):** After Phase 4 flips `Status: CLOSED`, moves per-run artifacts (`SHARED_MEMORY.md`, `roles.json`, `state.json`, `inbox.md`, `reviews/`, `artifacts/`) into `.swarm/history/<YYYY-MM-DD-HHmm>-<slug>/` while preserving `.swarm/swarm.config.json` and refusing to run while `Status: ACTIVE` or if any symlink escapes `.swarm/`.
3. **Phase 3 Root-Cause First rule:** Require workers in Phase 3 (Bounded Repair) to state the verified root cause and minimal fix hypothesis before a second retry attempt (`2/2`), reducing blind trial-and-error escalations without adding a separate skill or adapter complexity.

## Acceptance Criteria

- [ ] `node scripts/swarm-state.mjs init --repo <dir>` initializes `.swarm/state.json` from `.swarm/SHARED_MEMORY.md` (`sourcePlan`, `baseCommit`, `branch`, `phase: "0"`, `tasks: {}`, `updatedAt`) and exits `0` (exits `2` if `SHARED_MEMORY.md` is missing or invalid).
- [ ] `node scripts/swarm-state.mjs update --repo <dir> --phase <0|1|2|2.5|3|4> [--task <id> --status <PENDING|IN_PROGRESS|DONE|ESCALATED> --retries <n>]` atomically updates `.swarm/state.json` and rejects invalid phases/statuses with exit `1`.
- [ ] `node scripts/swarm-state.mjs resume --repo <dir> [--json]` reads `.swarm/state.json` (read-only; never mutates `state.json`), reconciles live `git status`/`git diff <baseCommit>`, `checkClose` fingerprint, and `.swarm/reviews/{spec,quality}.md` freshness, and prints a concise Resume Brief with `nextAction` and `driftWarnings[]` (exit `0` when resumable, exit `2` when no active run exists).
- [ ] `node scripts/archive-run.mjs --repo <dir> [--json]` verifies `.swarm/SHARED_MEMORY.md` has `Status: CLOSED` (and not `ACTIVE`), moves `SHARED_MEMORY.md`, `roles.json`, `state.json`, `inbox.md`, `reviews/`, and `artifacts/` into `.swarm/history/<YYYY-MM-DD-HHmm>-<slug>/` (handling timestamp collisions with `-2`, `-3`), preserves `.swarm/swarm.config.json`, rejects symlinks escaping `.swarm/`, and exits `0` (exits `2` if `ACTIVE` or missing `SHARED_MEMORY.md`).
- [ ] `scripts/lib/lanes.mjs` protects `.swarm/state.json` as an Orchestrator-only state file (denied to non-Orchestrator workers while `Status: ACTIVE`), and `scripts/lib/policy-core.mjs` continues enforcing all v2.1 `SHARED_MEMORY.md`, `roles.json`, and 24/7 `.swarm/reviews/*` anti-forgery invariants unchanged.
- [ ] `spec/SWARM_SPEC.md`, `spec/TOOL_POLICY.md`, `spec/HARNESS_MATRIX.md`, `agents/orchestrator.md`, `agents/code-agent.md`, `agents/test-agent.md`, `README.md`, and `CHANGELOG.md` document `swarm-state.mjs`, `archive-run.mjs`, and the Phase 3 root-cause-first requirement.
- [ ] `npm test` passes with 100% of existing tests green plus new tests covering `TC-01` through `TC-09`.

## Scope / Lanes

- `scripts/swarm-state.mjs` — code-agent
- `scripts/archive-run.mjs` — code-agent
- `scripts/lib/lanes.mjs` — code-agent
- `scripts/lib/state.mjs` — code-agent
- `scripts/sync-adapters.mjs` — code-agent
- `tests/swarm-state.test.mjs` — test-agent
- `tests/archive-run.test.mjs` — test-agent
- `tests/policy-core.test.mjs` — test-agent
- `spec/SWARM_SPEC.md` — docs-agent
- `spec/TOOL_POLICY.md` — docs-agent
- `spec/HARNESS_MATRIX.md` — docs-agent
- `agents/orchestrator.md` — docs-agent
- `agents/code-agent.md` — docs-agent
- `agents/test-agent.md` — docs-agent
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent

## Contracts

- **`.swarm/state.json` schema (v1):**
  ```json
  {
    "version": 1,
    "runId": "2026-12-13-1945-state-resume-archive",
    "sourcePlan": "docs/plans/2026-12-13-state-resume-archive.md",
    "baseCommit": "<40-hex-sha>",
    "branch": "<git-branch>",
    "phase": "0",
    "tasks": {
      "T-CODE": { "role": "code-agent", "status": "PENDING", "retries": 0, "updatedAt": "<ISO-8601>" }
    },
    "createdAt": "<ISO-8601>",
    "updatedAt": "<ISO-8601>"
  }
  ```
- **CLI `scripts/swarm-state.mjs`:**
  - `node scripts/swarm-state.mjs init [--repo <dir>] [--json]` → exit `0` (created/updated) | `2` (missing/invalid `SHARED_MEMORY.md` or `Base Commit`) | `1` (usage error).
  - `node scripts/swarm-state.mjs update [--repo <dir>] [--phase <0|1|2|2.5|3|4>] [--task <id> --status <PENDING|IN_PROGRESS|DONE|ESCALATED> [--role <role>] [--retries <0..2>]] [--json]` → exit `0` | `2` (missing `state.json`) | `1` (invalid args/enum).
  - `node scripts/swarm-state.mjs resume [--repo <dir>] [--json]` → read-only; returns `{ ok, active, phase, sourcePlan, baseCommit, branch, tasks, workspace: { changedFiles, fingerprint }, reviews: { spec, quality, specFresh, qualityFresh }, driftWarnings, nextAction }`; exit `0` | `2` (no active/resumable run) | `1` (usage error).
- **CLI `scripts/archive-run.mjs`:**
  - `node scripts/archive-run.mjs [--repo <dir>] [--json]` → verifies `Status: CLOSED` and `!ACTIVE` in `.swarm/SHARED_MEMORY.md`; moves only `SHARED_MEMORY.md`, `roles.json`, `state.json`, `inbox.md`, `reviews`, `artifacts` (skipping absent optional entries) into `.swarm/history/<YYYY-MM-DD-HHmm>-<slug>/`; preserves `.swarm/swarm.config.json` and `.swarm/locks/`; returns `{ ok, archiveDir, moved: [...], preserved: [...] }`; exit `0` | `2` (still `ACTIVE`, missing `SHARED_MEMORY.md`, or symlink escape) | `1` (usage error).
- **`scripts/lib/lanes.mjs`:**
  - `ORCHESTRATOR_STATE_FILES` includes `".swarm/state.json"` (lowercase normalized) so non-Orchestrator workers are denied edits to `.swarm/state.json` while `Status: ACTIVE`.

## Test Matrix

- TC-01: `swarm-state init` on a valid `ACTIVE` `.swarm/SHARED_MEMORY.md` writes valid `.swarm/state.json` (version 1, matching `sourcePlan` and `baseCommit`) and exits `0`.
- TC-02: `swarm-state init` with missing `SHARED_MEMORY.md` or missing `Base Commit` exits `2` without writing `.swarm/state.json`.
- TC-03: `swarm-state update` updates phase, task status, and retry count atomically; rejects invalid phase (`"9"`), invalid status (`"UNKNOWN"`), or negative/out-of-range retries with exit `1`.
- TC-04: `swarm-state resume` in a fresh context with `state.json` at Phase `2.5` where `reviews/spec.md` has a stale `Reviewed-Diff` (after an uncommitted edit) reports `specFresh: false`, populates `driftWarnings`, recommends re-running `spec-reviewer`, and does NOT modify `state.json` on disk.
- TC-05: `swarm-state resume` when no `.swarm/SHARED_MEMORY.md` or `Status: CLOSED` exits `2` with a clear non-active message.
- TC-06: `archive-run` when `Status: ACTIVE` refuses with exit `2` and leaves all `.swarm/` files untouched.
- TC-07: `archive-run` when `Status: CLOSED` moves `SHARED_MEMORY.md`, `roles.json`, `state.json`, `inbox.md`, `reviews/`, and `artifacts/` into `.swarm/history/<YYYY-MM-DD-HHmm>-<slug>/`, preserves `.swarm/swarm.config.json`, and appends `-2` on same-minute archive name collision.
- TC-08: `archive-run` rejects a symlink inside `.swarm/artifacts/` or `.swarm/reviews/` pointing outside `.swarm/` with exit `2` and performs no partial destructive move.
- TC-09: `policy-core` denies a `code-agent` or `spec-reviewer` attempt to edit/write `.swarm/state.json` while `Status: ACTIVE`, while allowing Orchestrator writes.

## Out of Scope

- Phase 5 Ship Prep (`ship-prep` skill, `git push`, PR creation, CI watch) — Law #5 remains unchanged.
- Multi-skill `sync-adapters.mjs` expansion or standalone `systematic-debugging` skill file.
- Telemetry / `.swarm/metrics.jsonl` or dynamic model escalation overrides.
- Changing `SHARED_MEMORY.md` as the primary hook lifecycle authority (`ACTIVE`/`CLOSED`).

## Open Questions

None.
