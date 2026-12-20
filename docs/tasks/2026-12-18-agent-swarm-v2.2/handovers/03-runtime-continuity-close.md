# Handover: 2026-12-18-agent-swarm-v2.2 / 03-runtime-continuity (close)

> Written by Orchestrator at a plan boundary after `Status: CLOSED` (`docs/tasks/<task-id>/handovers/<plan-id>-close.md`).

## Summary

- **Task-Id:** `2026-12-18-agent-swarm-v2.2`
- **Plan-Id:** `03-runtime-continuity` (last plan of v2.2)
- **Branch / Commit:** `feat/v2.2-03-runtime-continuity` (worktree `tidy-ravine`) from `main` @ `4d00407`.
  - Base `4a622e5`: plan rev 3 and the C-11 Phase-0 `[pivot]`.
  - Work commit `cce7b06`.
  - Boundary commit: this handover, `TASK.md`, `docs/LESSONS.md` and `REFACTOR-NOTES.md`.
- **Status:** `CLOSED` on 2026-12-20 (human blanket approval). `check-close.mjs --json` → `ok: true`.
  - spec `PASS` (re-review after one fix round; Minor only).
  - quality `PASS` (12 Minor), `qualityRequired: true`, `uiRequired: false`.
  - `Reviewed-Diff: sha256:0a30befd631eac904b8e47294141c312ae597ead80c5c19a28ec94b63243e264`.
- **What landed:**
  - `scripts/archive-run.mjs` moves a CLOSED run's `ARCHIVE_ENTRIES` into `.swarm/runs/<task-id>/<plan-id>-<YYYYMMDD-HHmm>/` or `.swarm/runs/_adhoc/<slug>-<stamp>/`.
    - Full symlink pre-scan, destination containment and an atomic leaf with `-2`/`-3`.
    - Rollback on rename failure (exit 1); `--dry-run`; `--json`.
  - `scripts/resume.mjs` is a read-only Resume Brief.
    - 11 C-11 keys incl. `paused`; review FRESH/STALE/MISSING/INVALID.
    - 6 drift warnings and `nextAction` precedence.
  - `state.mjs`: `parseCheckpoint`, `isPaused` (regular file, `nlink 1`, realpath inside `.swarm`, `PLAN_ID_RE`, real `handovers/` dir) and `loadState().paused`.
  - `lanes.mjs`: `checkOrchestratorStateEdits`.
  - `policy-core.mjs`:
    - archive-run gate (Orchestrator-only while ACTIVE; runner token anywhere before `archive-run.mjs`).
    - `RESUME_CMD_RE` exemption: raw whole single-line command; bundle copy only; `--repo` pinned to the repo root.
    - Paused-run relaxation for the root Orchestrator only (skips dep, run-locked, allowlist and lane owns/mustNotTouch/readOnly; the outside-repo deny stays).
  - Prompts (`orchestrator.md` 59 lines, agent-swarm SKILL) use `resume.mjs` and `archive-run.mjs`.
  - Docs: SWARM_SPEC, TOOL_POLICY, README multi-window flow.
  - Version `2.2.0`; CHANGELOG `## [2.2.0] - 2026-12-20` (empty `[Unreleased]` kept).
- **Orchestration:** hybrid.
  - Orchestrator = Claude Code main session.
  - Builders = `agy -p` on `gemini-helium-high` (`SWARM_ROLE` Mode B, no shell, no MCP).
  - plan-audit, security and reviewers = Claude subagents.

## Completed (with proof)

- **Phase 0:** `[plan-audit]` went through three revisions.
  - Rev 1 FAIL: Critical, paused "root" check would unlock Mode B workers.
  - Rev 2 FAIL: Important, resume exemption + `NODE_OPTIONS`.
  - Rev 3 `PASS` (`Reviewed-Plan: sha256:80efc131…e026c`).
  - Human decision: keep the paused-run unlock, hardened.
- **Phase 1A `T-SPINE`:** state.mjs + lanes.mjs; `npm test` 244/244.
- **Phase 1B:** 7 parallel lanes (archive, resume, policy, prompts, docs, two test lanes).
  - `npm test` #1 failed 267/268: the TC-11 deny regex in my brief was too narrow.
  - `T-TEST-FIX-1` fixed it: 268/268.
- **Phase 2 `T-SEC`:** static only (hook blocks the security agent's `node`). The Orchestrator reproduced all findings in `.swarm/artifacts/sec-repro.mjs`.
  - Critical: resume `--repo <planted repo>` → git `core.fsmonitor` code execution for docs-agent.
  - Important: paused relaxation dropped the outside-repo edit deny.
  - Minor: archive gate bypass via `env`/`npx`/`nodejs`/`exec`/`nice`.
  - Fixed by `T-POLICY-FIX-1` (+ `handovers/` symlink hardening), `T-TEST-FIX-2` and `T-DOCS-FIX-1`: 273/273.
- **Phase 2.5:**
  - Spec #1 FAIL (Important): `NODE_OPTIONS=… sh -c "node resume.mjs"` was exempt because launcher unwrapping dropped the env prefix. Reproduced in `.swarm/artifacts/spec-repro.mjs`.
  - Fixed by `T-POLICY-FIX-2` (raw whole-command match), `T-TEST-FIX-3` (TC-11d) and `T-DOCS-FIX-2`: 274/274.
  - Spec re-review `PASS`; quality `PASS`.

## Decision Changes

- [pivot] TASK: 03-runtime-continuity | TRIGGER: phase-transition (Phase 0) | Supersedes: `contracts.md` C-11 `resume --json` keys += `paused` (11 keys); archive-run exit `1` = usage or rename failure (rolled back). Committed in Base `4a622e5`.
- [pivot] TASK: 03-runtime-continuity | TRIGGER: security-finding | Supersedes:
  - AC-5 resume exemption gains: `--repo` must realpath-resolve to the repo root; match the raw whole single-line command (no `expandShellSegments`), so pipes, lists, launchers and env-prefixed wrappers are never exempt.
  - AC-5 archive-run detection: a token with basename `archive-run.mjs` preceded anywhere by a runner token (`node`/`nodejs`/`bun`/`deno`, with or without `.exe`), or the first token.
  - AC-7: the paused relaxation keeps the Law #1 outside-repo edit deny.
  - AC-6: a symlinked `.swarm/handovers/` means not paused.
  - Plan file unchanged. Approval: human blanket approval (2026-12-20).
- Test Matrix clarification: TC-15 checks every legacy `docs/plans/*.md` with `Status: READY` (3 exist; the plan text said 4).

## Frozen Contracts & Invariants

- C-11 (amended) CLIs: `archive-run [--repo] [--json] [--dry-run]` exits 0/2/1; `resume [--repo] [--json]` exits 0/2/1; resume JSON keys `active, paused, runState, phase, taskId, planId, sourcePlan, baseCommit, reviews, driftWarnings, nextAction`.
- Contract 2 reason strings and Contract 3 `nextAction`/`driftWarnings` strings are byte-exact (see the plan).
- `RESUME_CMD_RE` is exported from `policy-core.mjs` (Contract 4 text, plus the `--repo` pin and whole-command rule above).
- `state.paused` counts as ACTIVE for Law #5 and every hard gate; `publishOptIn` is never honored while ACTIVE or paused.

## Known Gaps & Deferred

- **`review.mjs` git spawns** honor repo-local config (`core.fsmonitor`, `core.hooksPath`, `textconv`): run `check-close.mjs`/`resume.mjs` only on trusted repos. Documented in `spec/TOOL_POLICY.md` Residual Risks; hardening → `../REFACTOR-NOTES.md` G.1.
- `node -e "import(…archive-run.mjs)"` is not detected by the archive gate (accepted; the script itself refuses non-CLOSED runs).
- **Windows:** no Windows `npm test` evidence; Linux 274/274 is the gate.
- The 12 quality Minors and the remaining spec Minors are in `../REFACTOR-NOTES.md` section G.
- The installed bundles still run the Plan 04 version (`4d00407`). Self-updating them to v2.2.0 is pending human approval.

## Pitfalls & Lessons

- Allowlist exemptions must match the command as typed; helpers that strip env or unwrap `sh -c` silently widen them (spec FAIL #1).
- Any exemption that runs `git` on an agent-chosen directory is code execution via repo config. Pin the path.
- Relaxing an enforcement function can drop unrelated checks that live inside it (here, the outside-repo deny inside `checkLaneEdits`).
- When a brief pins a deny reason, an earlier guard may deny first; tests should accept a set of reasons.

## Next Exact Action

1. The human pushes `feat/v2.2-03-runtime-continuity` and opens the PR (base `main`).
2. After merge, run `node <bundle>/scripts/archive-run.mjs --repo .` on the worktree's `.swarm/`. It is CLOSED, so it is allowed; use `--dry-run` first. This is the first dogfood run of the new script.
3. The human approves the self-update of both installed bundles to v2.2.0. Back up first: `~/.agent-swarm-backups/`.
4. Set `TASK.md` Lifecycle `COMPLETED` (done in this boundary commit). Next: the post-v2.2 refactor, starting from `../REFACTOR-NOTES.md`.
