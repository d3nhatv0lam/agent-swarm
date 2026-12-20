# Plan: v2.2 Plan 03 — Runtime Continuity: `archive-run.mjs`, `resume.mjs` & v2.2.0 Release Prep

> Status: READY (rev 3, after Phase-0 `[plan-audit]` rev 1–2 FAIL). Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-18-agent-swarm-v2.2/plans/03-runtime-continuity.md --json` and `node <bundle>/scripts/check-task.mjs --task docs/tasks/2026-12-18-agent-swarm-v2.2`.
> Read first: `../design.md` §6 (ADR-02, ADR-03, ADR-08, ADR-12, ADR-14), `../contracts.md` (C-01, C-10, C-11), `../handovers/02-code-gates-close.md`, `../handovers/04-guardrail-ergonomics-close.md`, `docs/LESSONS.md`. Supersedes `docs/plans/2026-12-13-state-resume-archive.md` (ADR-02). Runs last (after Plan 04) because it bumps the release version.
> Rev 2 note: human decision 2026-12-20 — keep the paused-run unlock (AC-7) but hardened: only the Orchestrator root session is relaxed, and only the lane/allowlist/dependency/run-locked checks are skipped. Phase-0 `[pivot]` (C-07): `contracts.md` C-11 `resume --json` gains the `paused` key (11 keys) and `archive-run` exit `1` also covers a rolled-back rename failure; committed with this plan revision before `ACTIVE`.

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-18-agent-swarm-v2.2`
- Depends-On: `02-code-gates`, `04-guardrail-ergonomics`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

Make multi-context-window work mechanical and keep `.swarm/` clean between plans: (1) `scripts/archive-run.mjs` moves a `CLOSED` run into `.swarm/runs/<task-id>/<plan-id>-<YYYYMMDD-HHmm>/` (or `.swarm/runs/_adhoc/<slug>-<YYYYMMDD-HHmm>/`), preserving `swarm.config.json`, refusing when not `CLOSED` or when symlinks are present, and rolling back on a partial failure; (2) `scripts/resume.mjs` is a read-only reconciler that prints a deterministic Resume Brief with `driftWarnings[]` and `nextAction`; (3) policy restricts `archive-run.mjs` to the Orchestrator while ACTIVE and lets every role run the bundle's `resume.mjs`; (4) a paused run relaxes only the Orchestrator root session's lane-level checks; (5) prompts/docs adopt both scripts; (6) bump to `2.2.0` and finalize the CHANGELOG release section (no tag, no publish).

## Acceptance Criteria

- [ ] AC-1 — `scripts/archive-run.mjs` implements C-11 and Contract 2: refuses (exit `2`, nothing moved) when `.swarm/SHARED_MEMORY.md` is missing, matches `ACTIVE_LINE`, or does not match `CLOSED_LINE`; when `.swarm` or `.swarm/runs` is a symlink/junction; when any present `ARCHIVE_ENTRIES` entry or any path inside a listed directory is a symlink/junction (full pre-scan before any move); or when the destination's resolved path is outside `.swarm/runs/`. Destination: Source Plan `docs/tasks/<task-id>/plans/<plan-id>.md` with both ids matching their C-01 regexes → `.swarm/runs/<task-id>/<plan-id>-<stamp>/`; any other Source Plan → `.swarm/runs/_adhoc/<slug>-<stamp>/` (slug per Contract 2); missing Source Plan → `.swarm/runs/_adhoc/run-<stamp>/`. `<stamp>` = local-time `YYYYMMDD-HHmm`; the leaf directory is claimed with a non-recursive `fs.mkdirSync` (parents recursive) and `EEXIST` moves to `-2`, `-3`, …. Moves exactly the present entries among `ARCHIVE_ENTRIES`; never touches `swarm.config.json`, `runs/`, `worktrees/`, `.runner.lock` or any other entry. If a rename fails mid-way, already-moved entries are renamed back in reverse order and the CLI exits `1`. `--dry-run` moves nothing; `--json` prints `{ ok, destination, moved, skipped, reason }`.
- [ ] AC-2 — `scripts/resume.mjs` implements C-11 (as amended: 11 keys incl. `paused`) and Contract 3; `buildResume(repoRoot, { now = new Date() } = {})` returns exactly that key set; it never writes any file (test hashes every file under `.swarm/` before/after `buildResume` and the CLI).
- [ ] AC-3 — `resume` states (exit codes, `nextAction` strings byte-exact per Contract 3): (a) no `SHARED_MEMORY.md` → exit `2`; (b) `CLOSED` → exit `0`; (c) neither `ACTIVE` nor `CLOSED` → exit `0`; (d) `ACTIVE` → exit `0`, fields from `SHARED_MEMORY.md` and the C-10 `CHECKPOINT.md` (parsed with `parseCheckpoint`), `reviews.{spec,quality,ui}` ∈ `FRESH | STALE | MISSING | INVALID` (FRESH = valid verdict file whose `Reviewed-Diff` equals the current `computeReviewFingerprint`, whatever its verdict; fingerprint not computable → a valid file is `STALE`), `nextAction` = checkpoint `Next Exact Action` unless a drift override applies.
- [ ] AC-4 — `resume` drift rules (ACTIVE only), each adding its Contract 3 `driftWarnings` string in the listed order: CHECKPOINT missing; `Base Commit` unresolvable; checkpoint `Plan-Id` ≠ Source Plan basename; `Current Phase` = `4` and a required review (spec always; quality iff `measureReviewDiff(...).qualityRequired`; ui iff `isUiReviewRequired(listChangedPaths(...), config)`) is not `FRESH`; `Run-State: PAUSED_HANDOFF` without a valid pause file; working-tree changes outside every `roles.*.owns` (first 5 repo-relative paths, sorted). `nextAction` override precedence: CHECKPOINT missing > stale required review > checkpoint line.
- [ ] AC-5 — `scripts/lib/policy-core.mjs`: while `Status: ACTIVE`, any shell segment (via `expandShellSegments`, so direct, `node`, nested shell and `run-locked.mjs -- …` forms) whose command runs a file with basename `archive-run.mjs` is denied with `[Law #2] archive-run.mjs is Orchestrator-only while a swarm run is ACTIVE.` unless the resolved role is `orchestrator` (a null/unresolved role is denied). `checkRoleCommands(commands, roleEntry, state)` (signature gains `state`; existing callers updated) treats a segment as allowlisted for every role — evaluated before the `commandAllowlist: []` early deny, so docs-agent is covered — only when the **raw** segment (no `stripLeadingEnv`; any leading `VAR=…` assignment means not exempt) matches `RESUME_CMD_RE` (Contract 4) and its script path resolves (realpath, relative to the repo root) to `<state.bundleRoot>/scripts/resume.mjs`; a command is exempt only if every segment is; segments with substitutions, redirects or pipes are never exempt. The repo copy `scripts/resume.mjs` is not exempt unless it is the bundle.
- [ ] AC-6 — `scripts/lib/state.mjs` exports `parseCheckpoint(text)` and `isPaused(swarmDir, memoryText)` (Contract 5) and `loadState` adds `paused: boolean`. `paused` is true only if: `ACTIVE_LINE` matches; `.swarm/CHECKPOINT.md` and `.swarm/handovers/<Plan-Id>-pause.md` are both regular files (lstat), `nlink === 1`, with realpath inside the realpath of `swarmDir`; checkpoint `Run-State` is `PAUSED_HANDOFF`; and `Plan-Id` matches `PLAN_ID_RE`. Anything else (incl. `Plan-Id: None`, unreadable files) → `false`. `scripts/lib/lanes.mjs` exports `checkOrchestratorStateEdits(editPaths, state, roleEntry)` (the C-10 part of `checkLaneEdits`, same message); `checkLaneEdits` calls it (behavior unchanged).
- [ ] AC-7 — Paused relaxation in `evaluate()`: when `state.paused && !ctx.isSubagent && state.envRole === null && roleEntry?.role === "orchestrator"` (role resolved by `resolveRole`, so a root session mapped to another role in `roles.json` sessions or `.hook-sessions.json` is not relaxed), exactly these ACTIVE checks are skipped: `checkDependencyMutation`, `findUnwrappedHeavy`, `checkRoleCommands`, and the lane part of `checkLaneEdits` (outside-repo, `readOnly`, `mustNotTouch`, `owns`) — replaced by `checkHookManagedEdits` + `checkReviewEdits` + `checkOrchestratorStateEdits`. Every other check runs unchanged and `state.active` stays `true`: set-variable deny, Law #5 (no `publishOptIn` relaxation), hook-session and reviewer-file guards, `SWARM_RULES`, self-update/installer block, `isProtectedPath`/`shellWritesProtected`, `shellWritesStateFiles`, `checkRolesGate`, `checkSharedMemoryGate`. Any other session while paused gets full ACTIVE enforcement.
- [ ] AC-8 — Docs/prompts: `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md` replace the manual Resume step with `node <bundle>/scripts/resume.mjs --repo . --json`, add `archive-run.mjs` as the last Phase 4 boundary step (after handover + `TASK.md` + boundary commit, before the next plan's Phase 0), and document pause (write `.swarm/handovers/<plan-id>-pause.md`, set `Run-State: PAUSED_HANDOFF`) and resume (set `Run-State: RUNNING`, run `resume.mjs`); `agents/orchestrator.md` stays ≤ 90 lines. `spec/SWARM_SPEC.md` documents both scripts and pause/resume (keeps the existing Checkpoint/Pause/Boundary heading). `spec/TOOL_POLICY.md` documents the archive-run gate (defense-in-depth: the script itself refuses non-CLOSED runs; `node -e "import(...)"` forms are not detected), the resume allowlist exemption (bundle copy only, raw segment, no env prefix), the paused relaxation (a root launched with any `SWARM_ROLE`, even `orchestrator`, is never relaxed) and its residual risk (the Orchestrator can pause itself to waive lane checks; ADR-14). `README.md` documents the multi-window flow (pause → new session → `resume.mjs` → continue; close → handover → `archive-run.mjs` → `check-task.mjs` → next plan).
- [ ] AC-9 — `package.json` and `plugin.json` version = `2.2.0`; `CHANGELOG.md` moves every `[Unreleased]` entry under a new `## [2.2.0] - 2026-12-20` heading covering Plans 01–04 (format as the existing `## [x.y.z] - YYYY-MM-DD` headings) and keeps an empty `## [Unreleased]` heading above it; `docs/plans/2026-12-13-state-resume-archive.md` keeps its `SUPERSEDED` status line.
- [ ] AC-10 — `npm test` passes 100% on Linux with new tests TC-01..TC-15 (symlink TCs `t.skip` on `EPERM`); existing tests are append-only (no existing assertion edited); `check-task.mjs --task docs/tasks/2026-12-18-agent-swarm-v2.2` exits `0`.

## Scope / Lanes

- `scripts/lib/state.mjs` — code-agent (lane: state, Phase 1A spine)
- `scripts/lib/lanes.mjs` — code-agent (lane: state, Phase 1A spine)
- `scripts/archive-run.mjs` — code-agent (lane: archive)
- `scripts/resume.mjs` — code-agent (lane: resume)
- `scripts/lib/policy-core.mjs` — code-agent (lane: policy)
- `agents/orchestrator.md` — code-agent (lane: prompts)
- `skills/agent-swarm/SKILL.md` — code-agent (lane: prompts)
- `package.json` — code-agent (lane: prompts)
- `plugin.json` — code-agent (lane: prompts)
- `tests/archive-run.test.mjs` — test-agent
- `tests/resume.test.mjs` — test-agent
- `tests/state.test.mjs` — test-agent
- `tests/release.test.mjs` — test-agent
- `tests/policy-core.test.mjs` — test-agent
- `spec/SWARM_SPEC.md` — docs-agent (roles.json owns)
- `spec/TOOL_POLICY.md` — docs-agent (roles.json owns)
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent

## Contracts

1. **Reuse (no re-implementation):** `ACTIVE_LINE`, `CLOSED_LINE`, `extractSourcePlan`, `extractBaseCommit`, `resolveSwarmDir` (state.mjs); `computeReviewFingerprint`, `readReviewFile`, `listChangedPaths`, `isUiReviewRequired`, `measureReviewDiff`, `resolveBaseCommit` (review.mjs); `expandShellSegments` (shell.mjs); `TASK_ID_RE`, `PLAN_ID_RE` (plan.mjs, C-01). `contracts.md` C-10 and C-11 (amended) byte-exact. No new files under `scripts/lib/`.
2. **`scripts/archive-run.mjs`:**
   - `export const ARCHIVE_ENTRIES = Object.freeze(["SHARED_MEMORY.md", "roles.json", "inbox.md", "CHECKPOINT.md", "lessons.draft.md", ".hook-sessions.json", "reviews", "artifacts", "handovers"]);`
   - `export function planArchive(repoRoot, { now = new Date() } = {})` → `{ ok, destination, entries, reason }` (no writes; `destination` = first free candidate at planning time).
   - `export function archiveRun(repoRoot, { now = new Date(), dryRun = false, renameSync = fs.renameSync } = {})` → `{ ok, destination, moved, skipped, reason }`: `destination` repo-relative POSIX (null on refusal), `moved` = entries moved (in `ARCHIVE_ENTRIES` order), `skipped` = `ARCHIVE_ENTRIES` not present, `reason` = `null` on success.
   - `export function runCli(argv, { stdout, stderr })`.
   - Reason strings (byte-exact): `missing .swarm/SHARED_MEMORY.md` · `run is ACTIVE` · `run is not CLOSED` · `symlink or junction: <repo-rel path>` · `destination outside .swarm/runs` · `rename failed: <entry> (<code>)` (append `; rollback incomplete` if a reverse rename also fails).
   - Human output: success `archived <n> entries to <destination>` (stdout); dry-run `would archive <n> entries to <destination>` then one `- <entry>` line per entry; refusal/failure `archive-run: <reason>` (stderr).
   - `_adhoc` slug: Source Plan basename without `.md`, lowercased, every char outside `[a-z0-9.-]` → `-`, repeated `-` collapsed, trimmed of `-`/`.`, cut to 64 chars; empty → `run`.
3. **`scripts/resume.mjs`:** `export function buildResume(repoRoot, { now })`, `export function runCli(argv, { stdout, stderr })`.
   - Keys (C-11 amended, exact): `active`, `paused`, `runState`, `phase`, `taskId`, `planId`, `sourcePlan`, `baseCommit`, `reviews`, `driftWarnings`, `nextAction`. Not ACTIVE → `active: false`, `paused: false`, `runState`/`phase`/`taskId`/`planId` = `null`, `driftWarnings: []`; `sourcePlan`/`baseCommit` = values from SHARED_MEMORY or `null`; `reviews` always computed. ACTIVE with CHECKPOINT missing → checkpoint fields `null`.
   - `nextAction` (byte-exact, literal `<bundle>`): (a) `No run state. For a task folder run: node <bundle>/scripts/check-task.mjs --task <folder>`; (b) `Run is CLOSED: write boundary handover + TASK.md, then node <bundle>/scripts/archive-run.mjs`; (c) `Run is not ACTIVE: finish Phase 0, then set Status: ACTIVE after human approval`; overrides `Reconstruct .swarm/CHECKPOINT.md from inbox.md and git diff before continuing` and `Re-run Phase 2.5 reviews: fingerprint changed`.
   - `driftWarnings` strings (byte-exact): `CHECKPOINT.md missing while ACTIVE` · `Base Commit unresolvable: <value>` · `Plan-Id mismatch: checkpoint <planId> vs Source Plan <basename>` · `Phase 4 with non-FRESH required review: <kind>=<status>[, <kind>=<status>]` · `PAUSED_HANDOFF without valid .swarm/handovers/<planId>-pause.md` · `Changes outside every lane: <p1>, <p2>, … (+<k> more)` (the `(+<k> more)` suffix only when more than 5).
   - Human output: 8–14 lines, labelled lines `Run:`, `Phase:`, `Plan:`, `Base:`, `Reviews:`, `Drift:`, `Next:` in that order.
4. **Policy:** archive-run detection by basename `archive-run.mjs` in any `expandShellSegments` segment. `export const RESUME_CMD_RE = /^node(?:\.exe)?\s+([^\s<>|;&$\x60'"]*resume\.mjs)(?:\s+(?:--json|--repo\s+[^\s<>|;&$\x60'"]+))*\s*$/;` matched against the raw, trimmed segment — exemption only when capture group 1 resolves (realpath, relative to the repo root) to `<state.bundleRoot>/scripts/resume.mjs`.
5. **`scripts/lib/state.mjs`:** `export function parseCheckpoint(text)` → `{ runState, phase, taskId, planId, nextAction }` (header keys via the C-02 header-line regex style; backticks stripped; `None` → `null`; `nextAction` = first non-empty line after `## Next Exact Action`; missing → `null`). `export function isPaused(swarmDir, memoryText)` → boolean per AC-6. `resume.mjs` uses both (no second parser).
6. **Spine order:** Phase 1A lane `state` (state.mjs + lanes.mjs) lands first; Phase 1B lanes `archive`, `resume`, `policy`, `prompts`, tests and docs run in parallel and import only the Phase 1A exports.

## Test Matrix

- TC-01: Archive happy path → CLOSED run with Source Plan `docs/tasks/2026-12-18-x/plans/01-a.md`, `now = new Date(2026, 11, 19, 18, 5)` → all present entries in `.swarm/runs/2026-12-18-x/01-a-20261219-1805/`; `swarm.config.json`, `worktrees/`, `.runner.lock` untouched; JSON `reason: null`, `skipped` lists absent entries.
- TC-02: Archive adhoc & missing Source Plan → `docs/plans/2026-12-14-foo.md` → `_adhoc/2026-12-14-foo-<stamp>/`; `docs/tasks/../plans/x.md` or invalid ids → `_adhoc/<sanitized>-<stamp>/`; no Source Plan → `_adhoc/run-<stamp>/`.
- TC-03: Archive collision (duplicate) → existing destination → `-2`; existing `-2` → `-3`.
- TC-04: Archive refusals (null/empty, boundary) → missing `SHARED_MEMORY.md`, `Status: ACTIVE`, no Status line, `Status: DRAFT` → exit 2 with the Contract 2 reason; nothing moved.
- TC-05: Archive symlink (untrusted input) → `reviews` symlinked outside `.swarm`, a symlink inside `artifacts/`, `.swarm/runs` a symlink → exit 2, zero entries moved; `--dry-run` never moves; injected `renameSync` failing on the 3rd entry → exit 1, reason `rename failed: …`, first two entries restored to `.swarm/`.
- TC-06: Resume no run / closed / draft → states (a), (b), (c) exit codes and exact `nextAction`.
- TC-07: Resume active fresh → valid CHECKPOINT + fresh spec/quality → `reviews.spec === "FRESH"`, `nextAction` = checkpoint line, `driftWarnings: []`, `paused: false`; JSON keys exactly the 11 amended C-11 keys.
- TC-08: Resume drift (I/O / error recovery) → each Contract 3 drift string for: missing CHECKPOINT, unresolvable Base Commit, Plan-Id mismatch, phase 4 with stale spec, PAUSED_HANDOFF without pause file, 7 out-of-lane paths (5 listed + `(+2 more)`); precedence when CHECKPOINT missing and reviews stale.
- TC-09: Resume read-only → sha256 of every file under `.swarm/` identical before/after `buildResume` and the CLI.
- TC-10: Policy archive-run gate → while ACTIVE, `code-agent`/`test-agent`/`spec-reviewer`/unresolved role running `node scripts/archive-run.mjs`, `node scripts/run-locked.mjs -- node scripts/archive-run.mjs`, `sh -c "node scripts/archive-run.mjs"` → denied with the AC-5 message; `orchestrator` allowed.
- TC-11: Resume allowlist → `spec-reviewer`, `docs-agent` (`commandAllowlist: []`) running `node <bundleRoot>/scripts/resume.mjs --json` pass; `node tests/resume.mjs --json` (not the bundle file), `node <bundleRoot>/scripts/resume.mjs > out.txt`, `node <bundleRoot>/scripts/resume.mjs | sh`, `NODE_OPTIONS=--require ./x.js node <bundleRoot>/scripts/resume.mjs --json`, `node <bundleRoot>/scripts/resume.mjs --repo x>out` → denied by the role allowlist.
- TC-12: `parseCheckpoint` / `isPaused` (boundary, untrusted input) → valid paused → true; `Plan-Id: None`, `Plan-Id: ../x`, pause file a symlink, pause file hardlinked (`nlink` 2), CHECKPOINT a symlink, `Run-State: RUNNING`, Status not ACTIVE → false.
- TC-13: Paused root relaxation → paused + root orchestrator session: out-of-lane edit passes, unallowlisted command passes, heavy command without run-locked passes; same session with `SWARM_ROLE=code-agent` (envRole), a root session mapped to `code-agent` in roles.json sessions, and a subagent `code-agent` → out-of-lane edit denied.
- TC-14: Paused keeps hard gates → while paused (root orchestrator): `git push` denied even with `publishOptIn: true`; write to `.swarm/reviews/spec.md` denied; `node scripts/self-update.mjs` denied; edit of `.claude/settings.json` (hook config) denied; `git commit --no-verify` denied; `Status: CLOSED` without fresh verdicts denied; subagent `code-agent` write to `.swarm/CHECKPOINT.md` denied; `resume.mjs --json` shows `paused: true`.
- TC-15: Release prep → `package.json` and `plugin.json` version `2.2.0`; CHANGELOG contains `## [2.2.0] - 2026-12-20` and `## [Unreleased]` is followed directly by `## [2.2.0]` (no entries between); the 4 legacy READY plans and all 4 task plans pass `check-plan`; `check-task` on the v2.2 folder exits 0.

## Out of Scope

- `.swarm/state.json` and `swarm-state.mjs` (dropped by ADR-02).
- Moving active run state into `.swarm/runs/` or an `ACTIVE` pointer file (INV-04, ADR-08); per-plan run dirs and leases (post-v2.2 refactor, `REFACTOR-NOTES.md` §E).
- Auto-archiving inside `check-close.mjs` or hooks.
- Auto-spawning parallel conversations for `Parallel-Group` plans (opt-in, manual).
- Git tag, `npm publish`, GitHub release, `git push` (Law #5); running `self-update.mjs` (human-gated after `CLOSED`).

## Open Questions

None.
