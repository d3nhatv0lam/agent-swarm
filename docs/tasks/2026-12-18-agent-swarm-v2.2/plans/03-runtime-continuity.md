# Plan: v2.2 Plan 03 — Runtime Continuity: `archive-run.mjs`, `resume.mjs` & v2.2.0 Release Prep

> Status: READY. Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-18-agent-swarm-v2.2/plans/03-runtime-continuity.md --json` and `node <bundle>/scripts/check-task.mjs --task docs/tasks/2026-12-18-agent-swarm-v2.2`.
> Read first: `../design.md` §6 (ADR-02, ADR-03, ADR-08, ADR-12, ADR-14), `../contracts.md` (C-10, C-11), `../handovers/02-code-gates-close.md`, `../handovers/04-guardrail-ergonomics-close.md`. Supersedes `docs/plans/2026-12-13-state-resume-archive.md` (ADR-02). Runs last (after Plan 04) because it bumps the release version.

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-18-agent-swarm-v2.2`
- Depends-On: `02-code-gates`, `04-guardrail-ergonomics`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

Make multi-context-window work mechanical and keep `.swarm/` clean between plans: (1) `scripts/archive-run.mjs` moves a `CLOSED` run into `.swarm/runs/<task-id>/<plan-id>-<YYYYMMDD-HHmm>/` (or `.swarm/runs/_adhoc/<plan-slug>-<YYYYMMDD-HHmm>/`), preserving `swarm.config.json` and refusing when `ACTIVE` or when symlinks are present; (2) `scripts/resume.mjs` is a read-only reconciler that reads `.swarm/SHARED_MEMORY.md` + `.swarm/CHECKPOINT.md`, compares them with live git state and review freshness, and prints a deterministic Resume Brief with `driftWarnings[]` and `nextAction`; (3) policy blocks non-Orchestrator roles from running `archive-run.mjs`; (4) prompts/docs adopt both scripts; (5) bump to `2.2.0` and finalize the CHANGELOG release section (no tag, no publish).

## Acceptance Criteria

- [ ] `scripts/archive-run.mjs` implements C-11: exits `2` with a reason when `.swarm/SHARED_MEMORY.md` is missing, matches `ACTIVE_LINE`, or does not match `CLOSED_LINE`; derives the destination from `Source Plan` (`docs/tasks/<task-id>/plans/<plan-id>.md` → `.swarm/runs/<task-id>/<plan-id>-<stamp>/`; anything else → `.swarm/runs/_adhoc/<basename-without-.md>-<stamp>/`; missing Source Plan → `_adhoc/run-<stamp>`), `<stamp>` = local `YYYYMMDD-HHmm`, collisions get `-2`, `-3`, …; moves exactly the entries present among `SHARED_MEMORY.md`, `roles.json`, `inbox.md`, `CHECKPOINT.md`, `lessons.draft.md`, `.hook-sessions.json`, `reviews/`, `artifacts/`, `handovers/`; never touches `swarm.config.json`, `runs/`, `worktrees/`, `.runner.lock`, or any other entry; before moving anything, refuses (exit `2`, nothing moved) if any listed entry or any path inside listed directories is a symlink/junction, or if the destination resolves outside `.swarm/runs/`; `--dry-run` prints the plan without moving; `--json` prints `{ ok, destination, moved, skipped, reason }`.
- [ ] `scripts/resume.mjs` implements C-11 and exports `buildResume(repoRoot, { now = new Date() } = {})` returning the exact C-11 key set; it never writes any file (verified by test hashing `.swarm/` before/after).
- [ ] `resume` states: (a) no `SHARED_MEMORY.md` → exit `2`, `active: false`, `nextAction` = `"No run state. For a task folder run: node <bundle>/scripts/check-task.mjs --task <folder>"`; (b) `CLOSED` and not archived → exit `0`, `nextAction` starts with `"Run is CLOSED: write boundary handover + TASK.md, then node <bundle>/scripts/archive-run.mjs"`; (c) `ACTIVE` → exit `0`, fields filled from `SHARED_MEMORY.md` and C-10 `CHECKPOINT.md`, `reviews.{spec,quality,ui}` ∈ `FRESH | STALE | MISSING | INVALID` (FRESH = valid file whose `Reviewed-Diff` equals the current `computeReviewFingerprint`), and `nextAction` = checkpoint `Next Exact Action` unless a drift rule overrides it.
- [ ] `resume` drift rules (each adds one `driftWarnings` string): `CHECKPOINT.md` missing while ACTIVE (`nextAction` → "Reconstruct .swarm/CHECKPOINT.md from inbox.md and git diff before continuing"); `Base Commit` unresolvable; checkpoint `Plan-Id` ≠ Source Plan basename; `Current Phase` ∈ {`4`} but any required review not FRESH (`nextAction` → "Re-run Phase 2.5 reviews: fingerprint changed"); `Run-State: PAUSED_HANDOFF` without `.swarm/handovers/<plan-id>-pause.md`; working tree has changes outside every lane in `.swarm/roles.json` `roles.*.owns` (list up to 5 paths).
- [ ] `scripts/lib/policy-core.mjs` denies `archive-run.mjs` invocations (direct, via `node`, nested shell, or `run-locked.mjs -- …`) for any resolved role other than `orchestrator` while `Status: ACTIVE` with a `[Law #2]` message; `resume.mjs` is allowed for every role (read-only) and is added to the read-only roles' effective allowlist only if a role's existing `commandAllowlist` would otherwise block `node scripts/resume.mjs` (document the choice in `spec/TOOL_POLICY.md`).
- [ ] `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md` replace the manual Resume step with `node <bundle>/scripts/resume.mjs --repo . --json` and add `archive-run.mjs` as the last Phase 4 boundary step (after handover + `TASK.md` + boundary commit, before the next plan's Phase 0); `spec/SWARM_SPEC.md` documents both scripts; `README.md` documents the multi-window flow (pause → new session → `resume.mjs` → continue; close → handover → `archive-run.mjs` → `check-task.mjs` → next plan).
- [ ] Paused runs (ADR-14, CR-01): `scripts/lib/state.mjs` exposes `paused: boolean` = `Status: ACTIVE` ∧ C-10 `CHECKPOINT.md` `Run-State: PAUSED_HANDOFF` ∧ a regular (non-symlink) file `.swarm/handovers/<Plan-Id>-pause.md` exists. When `paused`, `evaluate()` applies idle-level rules to the **root session only** (`isSubagent === false`): lane `owns`/`mustNotTouch`, `readOnly`, `commandAllowlist`, dependency-mutation and `run-locked` gates are skipped; still enforced: Law #5 (no `AGENT_SWARM_ALLOW_PUBLISH` relaxation), reviewer verdict files, `roles.json`/`.hook-sessions.json`, Orchestrator-only runtime files (C-10) and the `Status:` transition gates. Subagent sessions keep full ACTIVE enforcement. `resume.mjs` output adds `paused: boolean` (additive key; document it next to C-11), and its "changes outside every lane" drift rule surfaces ad-hoc edits made while paused. `agents/orchestrator.md`, `skills/agent-swarm/SKILL.md`, `spec/SWARM_SPEC.md` and `README.md` document pause (write pause handover + set `Run-State: PAUSED_HANDOFF`) and resume (set `Run-State: RUNNING` + run `resume.mjs`).
- [ ] `package.json` and `plugin.json` version = `2.2.0`; `CHANGELOG.md` turns `[Unreleased]` into `## [2.2.0] - <date>` covering Plans 01–04; `docs/plans/2026-12-13-state-resume-archive.md` keeps its `SUPERSEDED` status line (already set; it is not executed and is excluded from READY checks).
- [ ] `npm test` passes 100% with new tests TC-01..TC-13; `check-task.mjs --task docs/tasks/2026-12-18-agent-swarm-v2.2` exits `0`.

## Scope / Lanes

- `scripts/archive-run.mjs` — code-agent
- `scripts/resume.mjs` — code-agent
- `scripts/lib/policy-core.mjs` — code-agent
- `scripts/lib/state.mjs` — code-agent
- `agents/orchestrator.md` — code-agent
- `skills/agent-swarm/SKILL.md` — code-agent
- `package.json` — code-agent
- `plugin.json` — code-agent
- `tests/archive-run.test.mjs` — test-agent
- `tests/resume.test.mjs` — test-agent
- `tests/policy-core.test.mjs` — test-agent
- `spec/SWARM_SPEC.md` — docs-agent (roles.json owns)
- `spec/TOOL_POLICY.md` — docs-agent (roles.json owns)
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent

## Contracts

1. **Formats:** `../contracts.md` C-10, C-11 byte-exact; reuse `ACTIVE_LINE`, `CLOSED_LINE`, `extractSourcePlan`, `extractBaseCommit`, `resolveSwarmDir` from `scripts/lib/state.mjs` and `computeReviewFingerprint`, `readReviewFile`, `listChangedPaths`, `isUiReviewRequired`, `resolveBaseCommit` from `scripts/lib/review.mjs` (no re-implementation).
2. **`scripts/archive-run.mjs`:**
   - `export const ARCHIVE_ENTRIES = Object.freeze(["SHARED_MEMORY.md", "roles.json", "inbox.md", "CHECKPOINT.md", "lessons.draft.md", ".hook-sessions.json", "reviews", "artifacts", "handovers"]);`
   - `export function planArchive(repoRoot, { now = new Date() } = {})` → `{ ok, destination, entries, reason }` (pure planning, no writes).
   - `export function archiveRun(repoRoot, { now = new Date(), dryRun = false } = {})` → `{ ok, destination, moved, skipped, reason }`; uses `fs.renameSync` per entry after a full symlink pre-scan; creates parent dirs with `fs.mkdirSync(..., { recursive: true })`.
   - `export function runCli(argv, { stdout, stderr })`.
3. **`scripts/resume.mjs`:** `export function buildResume(repoRoot, { now })`, `export function runCli(argv, { stdout, stderr })`; human output = 8–14 line Resume Brief with labelled lines `Run:`, `Phase:`, `Plan:`, `Base:`, `Reviews:`, `Drift:`, `Next:`.
4. **Checkpoint parsing:** header keys from C-10 via the C-02 header regex; `## Next Exact Action` = first non-empty line after the heading.
5. **Policy hook:** detection by basename `archive-run.mjs` in any expanded shell segment (reuse `expandShellSegments`); no new files under `scripts/lib/`.

## Test Matrix

- TC-01: Archive happy path → CLOSED run with Source Plan `docs/tasks/2026-12-18-x/plans/01-a.md` moves all present entries into `.swarm/runs/2026-12-18-x/01-a-20261219-1805/`; `swarm.config.json`, `worktrees/`, `.runner.lock` untouched.
- TC-02: Archive adhoc & missing Source Plan → `docs/plans/2026-12-14-foo.md` → `_adhoc/2026-12-14-foo-<stamp>/`; no Source Plan → `_adhoc/run-<stamp>/`.
- TC-03: Archive collision (duplicate) → existing destination → `-2`; existing `-2` → `-3`.
- TC-04: Archive refusals (null/empty, boundary) → missing `SHARED_MEMORY.md` → exit 2; `Status: ACTIVE` → exit 2; no Status line → exit 2; nothing moved in each case.
- TC-05: Archive symlink (untrusted input) → `reviews` symlinked outside `.swarm` or a symlink inside `artifacts/` → exit 2, zero entries moved (atomic refusal); `--dry-run` never moves.
- TC-06: Resume no run / closed → state (a) exit 2 + message; state (b) exit 0 + archive hint.
- TC-07: Resume active fresh → valid CHECKPOINT + fresh spec/quality → `reviews.spec === "FRESH"`, `nextAction` = checkpoint line, `driftWarnings: []`; JSON keys exactly C-11.
- TC-08: Resume drift (I/O / error recovery) → missing CHECKPOINT, unresolvable Base Commit, Plan-Id mismatch, phase 4 with stale review, PAUSED_HANDOFF without pause file, out-of-lane change — each yields its warning and the specified `nextAction` override.
- TC-09: Resume read-only → sha256 of every file under `.swarm/` identical before/after `buildResume` and CLI run.
- TC-10: Policy (concurrency of roles) → while ACTIVE, `code-agent`/`test-agent`/`spec-reviewer` running `node scripts/archive-run.mjs`, `node scripts/run-locked.mjs -- node scripts/archive-run.mjs`, `sh -c "node scripts/archive-run.mjs"` are denied; `orchestrator` allowed; every role may run `node scripts/resume.mjs --json`.
- TC-11: Release prep → `package.json` and `plugin.json` version `2.2.0`; CHANGELOG contains `## [2.2.0]`; the 4 legacy READY plans listed in Plan 01's last AC and all 4 task plans pass `check-plan`; `check-task` on the v2.2 folder exits 0.
- TC-12: Paused root session (boundary) → ACTIVE + `PAUSED_HANDOFF` + pause handover → root-session edit outside all lanes passes and an unallowlisted command passes; handover missing, handover a symlink, or `Run-State: RUNNING` → denied (fail-closed); subagent `code-agent` out-of-lane edit while paused → denied.
- TC-13: Paused keeps hard gates → while paused: `git push` denied even with `AGENT_SWARM_ALLOW_PUBLISH=1`; root write to `.swarm/reviews/spec.md` denied; `code-agent` write to `.swarm/CHECKPOINT.md` denied; `Status: CLOSED` without fresh verdicts denied; `resume.mjs --json` shows `paused: true`.

## Out of Scope

- `.swarm/state.json` and `swarm-state.mjs` (dropped by ADR-02).
- Moving active run state into `.swarm/runs/` or an `ACTIVE` pointer file (INV-04, ADR-08).
- Auto-archiving inside `check-close.mjs` or hooks.
- Auto-spawning parallel conversations for `Parallel-Group` plans (opt-in, manual).
- Git tag, `npm publish`, GitHub release, `git push` (Law #5); running `self-update.mjs` (human-gated after `CLOSED`).

## Open Questions

None.
