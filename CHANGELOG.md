# Changelog

All notable changes to `agent-swarm` are documented in this file.

## [Unreleased]

## [3.2.0] - 2026-12-21

### Added
- **Tier 1 Parallel Subagent Isolation (`sessionId -> taskId` + Shell Lane Guard):**
  - Hooks automatically extract `# Task Brief: <id>` on subagent spawn across Antigravity (`PostToolUse` `invoke_subagent`), Claude Code (`PostToolUse` `Agent|Task`, wired via `sync-adapters.mjs`), and Codex (`SWARM_TASK`), validating task-to-role ownership before persisting `taskId` into `sessions.json`.
  - `allowedWrite()` enforces strict per-task globs when pinned, and applies a **hybrid fail-closed** policy when `>= 2` same-role tasks run concurrently without `taskId` binding (falling back by role when only 1 task of that role is running).
  - Active worker shell commands now enforce lane isolation on resolved write targets (tracking `cd <subdir>`, allowing `mkdir` on glob ancestor directories and non-repo paths like `/tmp`, and blocking mutating `git worktree` subcommands while keeping `git worktree list` allowed).
- **Configurable Escalation Caps (`config.retries`):**
  - Added optional `retries: { maxAttempts, maxReopens, maxReviewStarts, maxQuotaRetries }` in `.swarm/config.json` (defaults `2, 2, 3, 6`) with independent per-task (`attempts`, `reopens`, `quotaRetries`) and per-review-kind (`reviews[kind].attempts`) counters that trigger `E_ATTEMPTS_EXHAUSTED` and reset on `plan amend`.
- **Tier 2 Parallel Spec Worktrees (`d3n-swarm spec worktree`):**
  - Added `d3n-swarm spec worktree open|list|verify-merge|clean` backed by linked git worktrees (default outside repo at `../.swarm-worktrees/<repo>/<specId>/<planId>`, configurable via `config.worktree.{dir,bootstrap,bootstrapTimeoutSec,copyFiles}`), with `readConfig()` linked-worktree fallback to primary `.swarm/config.json`.
  - Added optional `spec.json` `groups.<name>.merge` (`"manual"` default with human TTY confirmation, or `"auto"` for non-protected feature branches, read strictly from committed `spec.json` on the target branch to prevent agent spoofing) plus read-only `git merge-tree` conflict & cross-plan diff overlap checks and post-merge integration `verify.test` on `--apply`.
  - Upgraded `d3n-swarm spec status` to aggregate live `ACTIVE`/`PAUSED` runs across all linked worktrees.

## [3.1.0] - 2026-12-21

### Added
- **`d3n-swarm task reopen <id> [--reason <text>] --token <t>`:** Transitions a `done` task back to `pending`, unlocks `task.files`, and appends a `reopen` history event so review findings can be fixed cleanly without amending task ownership.
- **Unified `readConfig()` Deep Module (`scripts/lib/schema.mjs`):** Single symlink-safe, 1 MB-capped, schema-validated `.swarm/config.json` reader replacing 6 duplicated config readers across `start`, `verify`, `plancheck`, `close`, `amend`, and `publish`.
- **Automatic Context Engineering in `task brief`:** Injects `contractNotes` (verbatim `## Contracts` section from `plan.snapshot.json`) and `testFiles` (from completed `test-agent` tasks) directly into worker briefs.
- **Machine Gate for Unresolved Specs (`scripts/lib/plancheck.mjs`):** Rejects `plan.md` containing `[NEEDS CLARIFICATION]` or non-`None.` `## Open Questions` (`kind: "open-questions"`) across `plan check`, `spec check`, `start`, and `plan amend`.
- **Smart Harness Model Diversity & Expanded `models.json`:** Added `codex:gpt-5.4` (`high`/`medium`/`low`), `codex:o4-mini`, and `generic:default`. `review start` now enforces `E_TASKS_OPEN` (all tasks must be `done`), blocks `E_MODEL_DIVERSITY` when an unused `<ownerHarness>:*` reviewer model exists, and degrades to a non-blocking `warnings[]` entry when the same-harness pool is exhausted.
- **Windows `.cmd` Runner Resolution (`scripts/lib/proc.mjs`):** Automatically resolves `npm`, `npx`, `pnpm`, and `yarn` to `.cmd` on `win32` with `shell: false`.

### Changed
- **Simplified Runtime Spine & Schemas:** Removed brittle `/tmp` worktree `verify --red`, `E_RED_REQUIRED`, `E_VACUOUS_TEST`, `E_AC_UNTESTED`, and dead config fields (`verify.build`, `verify.testFile`, `memoryDirs`); simplified `run.verify` to a single green evidence object (or `null`/optional) and made `config.verify` / `config.verify.test` optional.
- **Multi-Wave `deps` & Lower Friction:** `task start` and `task done` no longer block on red/green verify, preserving `HEAD === base`, `diffGate`, and `task.files` locking; safe `plan amend` preserves `run.verify`; `start` and `amend` enforce `plan.snapshot.json <= 1 MB`; `lessonsFailure` accepts `-`, `--`, `–`, `—`, and `:` separators.
- **Upgraded Prompts, Skills & Templates:** Embedded Independent Oracle TDD (`test-agent`), Source-Grounded APIs & 4-Step Root-Cause Repair (`code-agent`), 5-Point Test Audit, Deep Modules & Anti-Rationalization (`quality-reviewer`), Delta Specs (`[ADDED]`/`[MODIFIED]`/`[REMOVED]` in `spec-reviewer`, `plan-intake`, `PLAN.template.md`), and fixed v2.2 leftovers in `brainstorm`, `PLAN.template.md`, `README.md`, and `docs/LESSONS.md`.

### Removed
- Deleted dead v2.2 templates (`spec/SHARED_MEMORY.template.md`, `spec/CHECKPOINT.template.md`, `spec/TASK.template.md`), broken v2.1 `pilot-task/` scripts, and unused `V3_HISTORY_RE` export from `scripts/lib/guard-v3.mjs`.

## [3.0.0] - 2026-12-20

### Breaking Changes
- Replaced v2.2 markdown/regex runtime state (`SHARED_MEMORY.md`, `CHECKPOINT.md`, `roles.json`, `.hook-sessions.json`, `swarm.config.json`) with CLI-managed JSON state (`.swarm/current/run.json`, `.swarm/config.json`) driven by `d3n-swarm` (`scripts/swarm.mjs`).
- Removed legacy v2.2 scripts and modules (`policy-core.mjs`, `shell.mjs`, `review.mjs`, `plan.mjs`, `lanes.mjs`, `state.mjs`, `archive-run.mjs`, `resume.mjs`, `run-locked.mjs`, `worktree.mjs`, `detect-presets.mjs`, `presets/`).
- Removed `fast-executor`, legacy `TIER_*` / `roleOverrides` model routing, installer `--profile`, and experimental `byok` adapter export. Per-task models are dispatched via `models.json` (`weights`, `reviewer`, `orchestrator`).
- See [docs/MIGRATION-v3.md](docs/MIGRATION-v3.md) for upgrade steps and stale 2.x files to clean up.

### Added
- `d3n-swarm` CLI (`scripts/swarm.mjs`): `start`, `status`, `pause`, `resume`, `abort`, `takeover`, `close`, `task start|brief|done|fail`, `verify [--red]`, `review start`, `plan check|amend`, `spec check|status`.
- Thin one-pass PreToolUse hook (`scripts/lib/guard-v3.mjs`, `hook-rules.mjs`, `publish.mjs`) with Law #5 human confirmation (`force_ask` / `ask`) on idle protected pushes and fail-closed enforcement during active runs.
- `self-update.mjs` now refuses promotion whenever `.swarm/current` exists.

### Fixed
- Eliminated catastrophic glob backtracking by evaluating `matchesGlob` on the linear NFA in `scripts/lib/glob.mjs` (and updated `perm.mjs` `attribute()`).
- Escaped special shell characters and added a 1 MB read cap in `scripts/lib/shim.mjs`.
- Reclaimed stale empty/corrupt `run.lock` files older than 5 seconds in `scripts/lib/lock.mjs`.
- Removed the unlock-before-rename race window in `scripts/lib/run.mjs` `archiveRun`.
- Scrubbed inherited `SWARM_ROLE` and `AGENT_SWARM_ALLOW_PUBLISH` from test helpers.

## [2.2.0] - 2026-12-20

### Added
- **Run Archiver (`scripts/archive-run.mjs`):**
  - Added `node <bundle>/scripts/archive-run.mjs [--repo <dir>] [--json] [--dry-run]` (`0` archived/dry-run, `2` refused, `1` usage/rename failure with rollback) moving present `ARCHIVE_ENTRIES` (`SHARED_MEMORY.md`, `roles.json`, `inbox.md`, `CHECKPOINT.md`, `lessons.draft.md`, `.hook-sessions.json`, `reviews`, `artifacts`, `handovers`) from a `CLOSED` run into `.swarm/runs/<task-id>/<plan-id>-<YYYYMMDD-HHmm>/` (or `.swarm/runs/_adhoc/<slug>-<YYYYMMDD-HHmm>/` / `run-<YYYYMMDD-HHmm>/`), preserving `swarm.config.json`, `runs/`, `worktrees/`, `.runner.lock`, and `briefs/`.
  - Enforces full `lstatSync` symlink/junction pre-scan, `.swarm/runs/` realpath containment, non-recursive leaf claim with `-2`/`-3` collision suffixes, and reverse-order rollback on partial rename failure.
- **Read-Only Resume Reconciler (`scripts/resume.mjs`):**
  - Added read-only `node <bundle>/scripts/resume.mjs [--repo <dir>] [--json]` (`0` brief printed, `2` missing `.swarm/SHARED_MEMORY.md`, `1` usage error) emitting the 11-key JSON contract (`active`, `paused`, `runState`, `phase`, `taskId`, `planId`, `sourcePlan`, `baseCommit`, `reviews`, `driftWarnings`, `nextAction`), `FRESH | STALE | MISSING | INVALID` review statuses, ordered drift warnings, and deterministic `nextAction` precedence.
- **Checkpoint & Paused-Run Helpers (`scripts/lib/{state,lanes}.mjs`):**
  - Added `parseCheckpoint(text)`, `isPaused(swarmDir, memoryText)`, and `loadState().paused` (verifying `ACTIVE`, `PAUSED_HANDOFF`, valid `PLAN_ID_RE`, and regular non-symlink `nlink === 1` files inside `swarmDir` for both `.swarm/CHECKPOINT.md` and `.swarm/handovers/<plan-id>-pause.md`).
  - Exported `checkOrchestratorStateEdits(editPaths, state, roleEntry)` from `scripts/lib/lanes.mjs` (reused by `checkLaneEdits` and the paused relaxation path).
- **Runtime Continuity Policy Gates (`scripts/lib/policy-core.mjs`, `spec/{SWARM_SPEC,TOOL_POLICY}.md`, `README.md`):**
  - Added the `ACTIVE`-only `archive-run.mjs` gate denying non-`orchestrator` roles (including `null`/unresolved) across `expandShellSegments` with `[Law #2] archive-run.mjs is Orchestrator-only while a swarm run is ACTIVE.` (script also refuses non-`CLOSED` runs; `node -e "import(...)"` gap documented).
  - Added the bundle-only `resume.mjs` allowlist exemption (`RESUME_CMD_RE`) evaluated before `commandAllowlist: []` on raw trimmed segments with realpath check against `<bundleRoot>/scripts/resume.mjs` (no env prefix, redirects, pipes, substitutions, or quoted bundle paths).
  - Added paused-run relaxation scoped strictly to the Orchestrator root session (`state.paused && !ctx.isSubagent && state.envRole === null && roleEntry?.role === "orchestrator"`), skipping only dependency-mutation, `run-locked` heavy checks, role command allowlist, and lane checks while keeping Law #5, review, hook-session registry, governance/bundle, state-file shell writes, roles/`SHARED_MEMORY` gates, and self-update/installer blocks active (ADR-14 residual risk documented).
- **Human `AGENT_SWARM_ALLOW_PUBLISH=1` Opt-In & Agent Set-Variable Deny (`scripts/lib/{state,policy-core}.mjs`, `spec/TOOL_POLICY.md`, `README.md`):**
  - `loadState` adds `publishOptIn: env.AGENT_SWARM_ALLOW_PUBLISH === "1"`; outside `Status: ACTIVE` runs (never while `ACTIVE`, including paused runs) Law #5 denials are skipped when set by the human at harness launch. Every Law #5 deny message appends ` (human: launch the harness with AGENT_SWARM_ALLOW_PUBLISH=1 outside an ACTIVE run to allow)`.
  - Added `PUBLISH_OPT_IN_ENV` / `PUBLISH_OPT_IN_SET_RE` best-effort deny blocking agents from setting `AGENT_SWARM_ALLOW_PUBLISH` regardless of state or opt-in (known gaps and residual risks documented in `spec/TOOL_POLICY.md`).
- **Evidence & `INCONCLUSIVE` Verdict Contract (`scripts/lib/review.mjs`, `spec/SWARM_SPEC.md`, `agents/*.md`, `skills/{ui-audit,nfr-audit}/SKILL.md`):**
  - `parseVerdict` now parses `Evidence:` (required with >= 1 non-placeholder item when `Verdict: PASS`) and accepts `Verdict: INCONCLUSIVE` (requires `Reason:`, always blocks close like `FAIL`). `plan.md` audit format is unchanged.
- **UI Verdict & Hard UI Gate (`scripts/lib/review.mjs`, `scripts/check-close.mjs`, `README.md`, `spec/SWARM_SPEC.md`):**
  - Added `# Review: ui` (`.swarm/reviews/ui.md`) and `checkClose` Hard UI Gate: `uiRequired` is `auto` by default (required when changed non-`.swarm` paths match `uiGlobs`, opted out only by `review.requireUiReview: false`, fail-closed when `git diff` is unavailable and `uiGlobs` is non-empty).
- **Plan Metadata Validation (`scripts/lib/plan.mjs`, `scripts/check-plan.mjs`):**
  - Added `parsePlanMetadata` validation for optional `## Plan Metadata` (`Task-Folder`, `Depends-On`, `Parallel-Group`, `Inherited-Invariants`), reporting errors inside `missing[]` prefixed `plan metadata: ` while keeping `check-plan.mjs --json` at the exact 7 keys.
- **Task-Folder Validator (`scripts/check-task.mjs`):**
  - Added read-only `node <bundle>/scripts/check-task.mjs --task docs/tasks/<id> [--repo <dir>] [--json]` validating task folders, `TASK.md`, plan metadata/readiness, dependency cycles, and parallel-group lane overlaps, emitting `{ task, lifecycle, ready, missing, plans, nextRunnable }` with exit codes `0` (OK), `2` (`TASK_NOT_READY`), and `1` (usage/path-escape/missing folder).
- **Task-Folder, Handover, Checkpoint & Lessons Templates (`spec/{TASK,DESIGN,CONTRACTS,HANDOVER,CHECKPOINT,LESSONS}.template.md`, `spec/PLAN.template.md`):**
  - Added 6 new templates supporting Google-style multi-plan task folders (`docs/tasks/<YYYY-MM-DD>-<slug>/`), mid-run pause / plan-boundary handovers, `.swarm/CHECKPOINT.md`, and repo-level `docs/LESSONS.md`.
  - Extended `spec/PLAN.template.md` with optional `## Plan Metadata` (`Task-Folder`, `Depends-On`, `Parallel-Group`, `Inherited-Invariants`), optional `## NFR & Performance Budget` (`Expected Data Scale`, `Performance Budget`, `Verification Layer`), and all 6 edge-case groups in `## Test Matrix`.
- **Input Handover Brief, Output Exit Record, `[pivot]` & Continuity Protocols (`spec/SWARM_SPEC.md`, `agents/*.md`, `rules/AGENTS.md`):**
  - Upgraded `spec/SWARM_SPEC.md` §3 with `### Input Handover Brief`, `### Output Exit Record` (`GAPS:`, `LESSONS:`, `DOWNSTREAM:` preserving v2.1 `[done]` first 3 lines), `### Decision-Change Entry ([pivot])` across the 4 pivot points, `### Checkpoint, Pause & Boundary Protocol`, and `### Lessons Loop` (`docs/LESSONS.md` ≤ 80 lines, ≤ 8 bullets per tag).
  - Updated all 9 role prompts (`agents/*.md`, each ≤ 90 lines): added Phase 3 Systematic Debugging & Receiving Code Review in `code-agent`, C-04 Verification Layer enforcement in `test-agent`, 6-group edge-case + Anti-False-Green Phase-0 `[plan-audit]` checks in `spec-reviewer`, NFR & Scale Static Audit in `quality-reviewer`, runtime latency `BLOCKER` + `ui-audit` activation in `ui-agent`, and checkpoint/pause/boundary/lessons orchestration in `orchestrator`.
- **5 Composable Core Skills (`skills/{brainstorm,nfr-audit,ui-audit,plan-intake,agent-swarm}/SKILL.md`):**
  - Added `brainstorm` (≤ 80 lines: decision-tree interview, 2–3 option trade-offs, 6 review dimensions, short ADRs → `design.md` + `TASK.md`), `nfr-audit` (≤ 120 lines: Anti-False-Green, pagination/virtualization, full-reload avoidance, latency budget, reference metric menu), and `ui-audit` (≤ 120 lines: runtime latency `BLOCKER`, large-list UX, UI edge cases, `0 console errors`).
  - Upgraded `plan-intake` (removed `/grill-me` delegation, added `Expected Data Scale` / `Performance Budget` questions, `docs/LESSONS.md` reading, and Plan Size Guard) and `agent-swarm` (3-way routing for plan path / task folder / raw goal, Resume protocol, Boundary protocol, and Lessons loop).
- **Generic Multi-Skill Adapter Export & Installer Cleanup (`scripts/sync-adapters.mjs`, `scripts/install.mjs`):**
  - Exported frozen `EXPORTED_SKILLS = ["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]`, `renderSkill` (retaining `renderPlanIntakeSkill` alias and byte-identical `plan-intake` output), and `exportSkills` returning `skillFiles` across Claude Code (`.claude/skills/<name>/SKILL.md`), Codex CLI (`.agents/skills/<name>/SKILL.md`), and Generic `AGENTS.md` (`.agent-swarm/<name>.md`).
  - Extended `LOOSE_SKILL_NAMES` in `scripts/install.mjs` to all 5 bundled skills (`agent-swarm`, `plan-intake`, `brainstorm`, `nfr-audit`, `ui-audit`) with loop-based `validateContainedTarget` containment checks across selected harnesses.
- **Companion Skills & Task-Folder Documentation (`README.md`):**
  - Documented the `docs/tasks/<YYYY-MM-DD>-<slug>/` workflow, 5 composable core skills, Handover / Exit Record / `[pivot]` / Resume / `docs/LESSONS.md` lifecycle, and an **Optional Recommended Companion Skills** table (not bundled) mapped by phase and subagent.
- **Claude Code Live Hook Fixture (`tests/fixtures/claude/live-probe-2026-12-19.jsonl`, `tests/claude-contract.test.mjs`):**
  - Captured sanitized live hook payloads on Claude Code CLI 2.1.353 via `hook-selftest.mjs`, confirming env inheritance (`Q-A5`), subagent identity via `agent_id`/`agent_type` with root `session_id` (`Q-A6`), and live `PreToolUse` denials (Law #5 `git push` in the root session, Law #2 review forgery inside a subagent). Claude Code hooks are no longer labelled `UNVERIFIED`; the full Claude swarm pilot remains pending.
- **Claude adapter emits `Agent` instead of legacy `Task` (`scripts/sync-adapters.mjs`):** Claude Code reports the subagent spawn tool as `Agent`; `invoke_subagent` now maps to `Agent` in exported `.claude/agents/*.md` `tools:` and bodies (`Task` is only a host alias).
- **Quote-Aware Shell Write Detection (`#5`, `scripts/lib/shell.mjs`):**
  - Added `stripQuotedStrings`, `extractCommandSubstitutions`, `UNQUOTED_SHELL_WRITE_OP`, `INLINE_CODE_WRITE_OP`, and `PWSH_ENCODED_FLAG_RE` so quoted `>` / file verbs (`rg "a => b"`, `git log --grep="->"`, `rg "copy sc"`) and safe fd-duplications (`2>&1`, `1>&2`) pass for `readOnly` roles while real redirections, `pwsh -EncodedCommand`/`-ec`/`-en` UTF-16LE base64 payloads, and inline runtime write APIs (`writeFileSync`, `WriteAllText`, Python `open(..., 'w')`, etc.) remain blocked.
- **Dependency & Lockfile Mutation Guard (`#6`, `scripts/lib/policy-core.mjs`):**
  - Added `findDependencyMutation` and `checkDependencyMutation` blocking dependency/lockfile-mutating package commands across Node (`npm`/`pnpm`/`yarn`/`bun`), .NET (`dotnet`), Rust (`cargo`), Python (`pip`/`python -m pip`/`uv`/`poetry`), and Go (`go`) during `Status: ACTIVE` runs (including wrapped `run-locked.mjs` and nested shells).
  - Exempts frozen/non-mutating installs (`npm ci`, `--frozen-lockfile`, `--immutable`, `--dry-run`, `--no-save --package-lock=false`, `dotnet restore --locked-mode`, `cargo fetch`/`--locked`, `uv sync --frozen`, `poetry install --no-update`) and unlocks mutating installs for non-`readOnly` roles only when `.swarm/swarm.config.json` sets `dependencies.allowInstall: true` or `roleEntry.owns` explicitly names non-catch-all manifest + lockfile globs without hitting `mustNotTouch`.
- **Unified Cross-Harness Subagent Identity (`#4`, `hooks.json`, `scripts/lib/{normalize,state,run-hook,lanes,policy-core}.mjs`, `scripts/hook-selftest.mjs`):**
  - Added Antigravity `PostToolUse(invoke_subagent)` hook auto-binding `<childConversationId> -> { role: TypeName, parentId, ts }` atomically into hook-managed read-only `.swarm/.hook-sessions.json` (`HOOK_MANAGED_STATE_FILES`, read-only for all agents 24/7) plus `isSubagent` (`conversationId !== rootConversationId`) detection locking unmapped subagents (`research`, `self`, `browser`) to `readOnly` while `ACTIVE`.
  - Extended Claude Code / Codex `normalize` with `agentId` (`agent_id` / `subagent_id` / `subagents/agent-*.jsonl` transcript ID), `agentType` (`agent_type` / `subagent_type`), `isSubagent`, and `${rootSessionId}#role:${agentType}` synthetic session IDs when `agent_id` is absent; added 7-step `resolveRole` precedence (`hookSessions` -> host-locked `agentType` -> `roles.sessions` -> unmapped `isSubagent` `readOnly` lock -> `SWARM_ROLE` -> root-only `roles.defaultMainRole` -> `null`) and preserved `agent_type`/`subagent_type` + sanitized `subagents/agent-<ID>.jsonl` markers in `hook-selftest.mjs`.
- **Spine-First Shared-File Workflow, Glob-Overlap Validation & Optional Worktree Escape Hatch (`#1`, `scripts/lib/{plan,state}.mjs`, `scripts/worktree.mjs`, `rules/AGENTS.md`, `agents/{orchestrator,code-agent}.md`):**
  - Added `globsOverlap` bidirectional glob/path overlap detection and parallel sub-lane parsing (`code-agent#id`, `code-agent (lane: id)`) to `validateScopeLanes`, permitting overlapping `code-agent` sub-lanes only with explicit `(worktree)` / `(isolated worktree)` / `(workspace: branch)` annotations.
  - Added zero-dependency `scripts/worktree.mjs` (`create`, `list`, `cleanup` managing `<mainRepoRoot>/.swarm/worktrees/<lane>` on branch `swarm/<lane>`) and pure-`fs` linked-worktree `.swarm` resolution (`resolveMainRepoRoot`, `resolveSwarmDir`), alongside documented **Spine-First** (`Phase 1A (Sequential Spine) -> Phase 1B (Disjoint Leaves)` + `[escalate] NEED_SPINE_EDIT`) workflow.
- **Two-Stage Plan Gate & Optional `.swarm/reviews/plan.md` Hook Gate (`#2`, `scripts/check-plan.mjs`, `scripts/lib/{plan,review,lanes,policy-core}.mjs`, `agents/spec-reviewer.md`):**
  - Added `computePlanFingerprint` (LF-normalized `sha256:<64-hex>`) and `check-plan.mjs --fingerprint` (mutually exclusive with exact 7-key `--json`), plus `STRUCTURAL_GATE_PASSED` human stdout guidance on multi-agent plans.
  - Promoted Phase-0 semantic `[plan-audit]` via `spec-reviewer` to default for multi-agent plans (`!suggestSingleAgent`), added `.swarm/reviews/plan.md` to `REVIEW_ROLE_OWNERS` (`spec-reviewer`-only 24/7), and added optional mechanical hook gating (`config.plan.requireAudit: true` -> `[PLAN_AUDIT_REQUIRED]` until `.swarm/reviews/plan.md` records `Verdict: PASS` and matching `Reviewed-Plan: sha256:<hex>`).
- **Multi-Harness `models.json` & `.swarm/swarm.config.json` Documentation (`#3`, `README.md`, `spec/{SWARM_SPEC,TOOL_POLICY,HARNESS_MATRIX}.md`):**
  - Documented per-harness `models.json` key routing (`agy`, `claude`, `codex`, `byok`), `.swarm/swarm.config.json` overrides (`models.tiers`, `models.roleOverrides`, `dependencies.allowInstall`, `plan.requireAudit`), Spine-First vs `(worktree)`, and the Two-Stage Plan Gate.
- **1-Command `npx` Interactive Installer Wizard & Multi-Harness Setup (`package.json`, `scripts/install.mjs`):**
  - Configured `package.json` `"bin": { "agent-swarm": "./scripts/install.mjs" }`, `"files"` covering strictly the 9 canonical `BUNDLE_ITEMS` plus `README.md` and `CHANGELOG.md`, and `"repository"` pointing to `https://github.com/d3nhatv0lam/agent-swarm.git`, while keeping `"private": true` until human-approved npm publication (Law #5).
  - Added zero-dependency Interactive Terminal Setup Wizard (`runInteractiveWizard` with raw arrow/spacebar keys and line fallback) guiding `Scope` (`local` vs `global`), `Multi-Select Harnesses` (`agy`, `claude`, `codex`, plus `generic` in `local` mode) pre-checked by workspace/home marker auto-detection (`detectInstalledHarnesses`) with zero single-vendor bias, `Model Tier Profile` (`--profile balanced|quota-saver|max-frontier`), and `--clean-loose-skills` + summary confirm (`Esc` / `Ctrl+C` / decline exits `0` with zero writes).
  - Added scriptable CLI flags (`-g`/`--global`, `--local`, `--project`, `--source`, `--dest`, `--harness`, `--profile`, `--clean-loose-skills`, `--no-gitignore`, `--run-tests`, `--dry-run`, `--json`, `-y`/`--yes`, `-h`/`--help`) with exit codes `0` (success/help/cancel), `1` (flag error or 0 harnesses detected in non-interactive mode), and `2` (safety/operational gate failure).
  - Global (`-g` / `--global`) installs place the core bundle at `~/.gemini/config/plugins/agent-swarm` when `agy` is selected or at vendor-neutral `~/.agents/plugins/agent-swarm` (creating zero `~/.gemini/` folders) when only `claude` and/or `codex` are selected, exporting Global adapters with `preferAbsolute: true`.
  - Local (`--local` / default) installs refuse `projectRoot === homeDir`, validate symlink containment across `.agents/`, `.agents/plugins/`, `.gitignore`, `.agents/skills/`, and selected harness paths before writing, idempotently append `.swarm/` to `<projectRoot>/.gitignore` (preserving `\r\n` vs `\n` unless `--no-gitignore`), and safely clean only `{agent-swarm,plan-intake}` under `.agents/skills/` (unlinking symlinks without traversing external targets) before adapter export.
- **`npx skills` Loose-Skill Upgrade Bridge (`skills/agent-swarm/SKILL.md`, `skills/plan-intake/SKILL.md`):**
  - Added one-time loose-skill upgrade prompts guiding users arriving from `npx skills add d3nhatv0lam/agent-swarm` (`skills.sh`) to run `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y`.

### Security
- **Shell Quote, Substitution & Boundary Hardening (`C1`–`C3`, `I1`, `I4` — `scripts/lib/{shell,policy-core}.mjs`):**
  - Preserved double-quoted `$(...)` and `` `...` `` command substitutions inside `stripQuotedStrings` and extracted substitution bodies in `splitShellSegments` (`C1`).
  - Anchored `SAFE_DEVNULL` and `SAFE_FD_DUP` to end-of-token boundaries (`(?=$|[\s;|&)])`) so `$null.swarm/...`, `>&1.txt`, and `nul.txt` cannot strip redirections (`C2`).
  - Added dual POSIX (`backslashEscape: true`) and PowerShell/cmd (`backslashEscape: false`) quote lexing across `splitRawSegments`, `splitShellSegments`, `allShellSegments`, `stripQuotedStrings`, and `hasShellWrite` when `\"` or `` `" `` appears (`C3`).
  - Shared `PWSH_ENCODED_FLAG_RE` (all `-e`/`-ec`/`-en...`/`/...` prefixes + `:value` colon form) with leading `KEY=VAL` env stripping (`I1`) and expanded `INLINE_CODE_WRITE_OP` to cover async/FD Node writes (`writeFile`, `writeSync`, `cpSync`, `linkSync`, `truncateSync`, `openSync`, `unlink`, `rm`, `rename`, `copyFile`) and Python `open(..., 'w'|'a'|'x'|'+')` (`I4`).
- **Linked-Worktree 24/7 `.swarm` Enforcement & Cross-Harness Anti-Spoofing (`C4`–`C5`, `I2`–`I3` — `scripts/lib/{lanes,state,run-hook,policy-core}.mjs`, `scripts/worktree.mjs`):**
  - Added `effectiveSwarmRels(absPath, state)` and propagated `swarmDir: state.swarmDir` through `inspectShellSwarmWrites`, `checkHookManagedEdits`, `checkReviewEdits`, `checkRolesGate`, and `checkSharedMemoryGate` so linked worktrees cannot bypass 24/7 `.swarm` gates via native writes or relative `cd` shell commands (`C4`).
  - Role-locked host-supplied `agentType` in `resolveRole` before `roles.sessions` and rejected mismatched `#role:<tag>` entries in `validateRolesObject` to prevent Claude/Codex `E15` reviewer spoofing (`C5`).
  - Hardened `isCatchAllGlob` with repeated `./` stripping and `CATCH_ALL_SENTINELS`, added recursive nested wrapper unwrapping and global value-flag skipping (`yarn --cwd`, `cargo -C`, `pip --cache-dir`, `python -m pip`/`-mpip`, `go -C`) in `detectSegmentDependencyMutation` (`I2`).
  - Added `lstatSync` symlink/regular-file + `nlink === 1` hardlink + `realpathSync.native` containment checks on `.hook-sessions.json` reads/writes, prototype-key (`__proto__`/`constructor`/`prototype`) and self-binding rejection in `recordAgySubagentSession`, `!isSubagent` + non-reviewer guards on `defaultMainRole` (`I3`), plus `--end-of-options`, 40–64 hex SHA validation, and symlink checks in `scripts/worktree.mjs` and `resolveMainRepoRoot`/`resolveSwarmDir`.

### Changed
- **Executed-Text Matching for Law #5 & Installer Guards (`scripts/lib/{shell,policy-core}.mjs`, `spec/TOOL_POLICY.md`):**
  - Added `executedText(command)` (`{ text, parsed }`) and matched only Law #5 and the installer / self-update / package-runner block against it (`parsed ? text : command`). Quoted literals are ignored only in AC-1 data-only positions (`git commit`/`tag` `-m`/`--message`, `echo`/`printf`/`grep`/`egrep`/`fgrep`/`rg` args, quoted-delimiter heredocs into `cat`/`tee`, and the exact Claude Code `"$(cat <<'DELIM' … DELIM)"` commit/PR form); substitutions inside double quotes, pipes/redirects/wrappers/interpreters, function/alias definitions, and parse failures stay raw (fail-closed).
- **Generic Adapter Export Cleanup (`scripts/sync-adapters.mjs`):**
  - Added `{ flat }` to `exportSkills` (reused by the generic export instead of a duplicated loop) and `{ skills }` to `renderGenericAgentsBlock` so the generic `AGENTS.md` block lists only the skills actually written.
- **`--clean-loose-skills` Ownership Rule (`scripts/install.mjs`, `README.md`):**
  - Non-symlink `.agents/skills/<name>` directories are removed only when `<name>/SKILL.md` is a regular file whose frontmatter `name:` matches `<name>` and either `description:` contains `agent-swarm` or the body contains `npx github:d3nhatv0lam/agent-swarm`. Kept entries print `[agent-swarm] kept user skill .agents/skills/<name> (not an agent-swarm skill)` to stderr, are re-checked with `validateContainedTarget`, and are reported in `install --json` as `keptLooseSkills`. Symlink entries continue to be unlinked without following targets, and regular files at `.agents/skills/<name>` continue to be removed.
- **`nfr-audit` Severity Wording (`skills/nfr-audit/SKILL.md`):**
  - Static audit findings now use the reviewer vocabulary (`[Important]` → `Verdict: FAIL`), reserving `BLOCKER` for measured runtime overruns reported by `ui-agent`.
- **`ui-agent` Ownership & Runtime File Protection (`scripts/lib/{lanes,state,policy-core,plan}.mjs`, `scripts/sync-adapters.mjs`, `agents/ui-agent.md`, `rules/AGENTS.md`, `spec/{SWARM_SPEC,TOOL_POLICY,HARNESS_MATRIX}.md`):**
  - Assigned `.swarm/reviews/ui.md` exclusively to `ui-agent` via native file tools only (locked in `REVIEW_ROLE_OWNERS`, `LOCKED_REVIEWER_ROLES`, and `EXPECTED_REVIEWER_OWNS`; shell writes and other roles blocked 24/7).
  - Protected `.swarm/CHECKPOINT.md`, `.swarm/lessons.draft.md`, and `.swarm/handovers/**` (`ORCHESTRATOR_STATE_FILES` / `ORCHESTRATOR_STATE_DIRS`) as Orchestrator-only runtime files while `ACTIVE`.
  - Updated `check-close.mjs` human output to include `ui` and `uiRequired` (`CLOSE_OK` / `CLOSE_BLOCKED`, printing `ui: NOT_REQUIRED` when not required and absent).
- **Global Absolute-Path Adapter Export (`scripts/sync-adapters.mjs`):** Added `{ preferAbsolute = false }` to `bundlePathFor`, `hookCommandFor`, `renderPlanIntakeSkill`, `rewriteBundleScriptRefs`, `renderGenericAgentsBlock`, and `exportAdapters` (plus `--prefer-absolute` CLI flag), preserving byte-identical repo-relative output by default while emitting cross-drive-safe absolute POSIX paths and shell-safe quoted script commands for Global (`-g`) exports.
- **Promoter `projectRoot` Support & Symlink-Safe Entrypoint (`scripts/self-update.mjs`):** Extended `resolveInstallDest` and `promoteBundle` with optional `projectRoot` boundary/active-lock validation while keeping existing `target = "global"` and `skipTests = false` defaults backward-compatible, updated `syncTreeInPlace` to unlink symlinks before copying, and resolved symlinked `process.argv[1]` entrypoints via `resolveRealPath`.
- **Active-Swarm Installer & Package-Runner Guards (`scripts/lib/policy-core.mjs`, `rules/AGENTS.md`, `agents/orchestrator.md`, `agents/code-agent.md`, `spec/TOOL_POLICY.md`):** Added `shellRunsInstaller` alongside `shellRunsSelfUpdate` to block active-swarm shell execution of `scripts/install.mjs`, `agent-swarm` bin, and package-runner commands (`npx`, `npm exec`/`x`, `pnpm dlx`/`exec`, `pnpx`, `yarn dlx`, `bunx`, `bun x`) targeting `agent-swarm` while `Status: ACTIVE`, while allowing `node --check`, `git diff`, and `node --test`.

### Fixed
- **Cross-Platform Payload Path Resolution (`scripts/lib/normalize.mjs`):**
  - Added `resolvePayloadPath(base, p)` using `path.win32.resolve` when `process.platform === "win32"` or `base` is drive-absolute / UNC (otherwise `path.resolve`), fixing the agy `write_file` normalization test on POSIX while keeping POSIX bases anchored against drive-prefixed payloads.
- **`<bundle>` Reference Rewrites in Exported Skills & Agents (`scripts/sync-adapters.mjs`, `skills/{plan-intake,brainstorm}/SKILL.md`, `agents/{quality-reviewer,ui-agent,spec-reviewer}.md`):**
  - Rewrote `<bundle>/skills/<name>/SKILL.md` and `<bundle>/spec/<file>` tokens in `rewriteBundleScriptRefs` and `renderSkill` (and called `rewriteBundleScriptRefs` in claude/codex agent exports) so exported files no longer contain dead bundle-relative paths.

## [2.1.1] - 2026-12-13

### Added
- **Controlled Bundle Promoter & Portable Bootstrap (`scripts/self-update.mjs`):**
  - Added `node scripts/self-update.mjs [--repo <dir>] [--target <global|local>] [--dest <dir>] [--dry-run] [--skip-tests] [--json]` (`0` ok, `1` CLI usage error, `2` gate/test failure) for 1-command new-machine restore, post-`CLOSED` upgrade promotion, and `git checkout <ref>` rollback.
  - Enforces realpath destination isolation, `!ACTIVE` lock check, 9-item `BUNDLE_ITEMS` + symlink-escape + JSON manifest validation, and `node --test` gate (unless `--dry-run` or `--skip-tests`), then promotes atomically via sibling `.stage.*` / `.prev.*` swap with `.installed-meta.json` provenance metadata (`name`, `version`, `gitCommit`, `gitDirty`, `sourceRepo`, `target`, `installedAt`).
- **Semantic Lane Validation & Plan Containment (`scripts/lib/plan.mjs`, `scripts/check-plan.mjs`, `scripts/lib/review.mjs`):**
  - Added `validateScopeLanes(lines, roles)` inside `analyzePlan` (used by both `check-plan.mjs` and `validatePlanFile`) while preserving the exact 7-key `check-plan.mjs --json` schema: rejects unknown canonical roles (`-agent`/`-reviewer`/`orchestrator`), duplicate lane owners, non-Orchestrator claims on Orchestrator state files, mismatched `.swarm/reviews/*` claims, `readOnly` ownership outside `owns`, `mustNotTouch` collisions, and outside-default-`owns` assignments without `(roles.json owns)` / `owns override`.
  - Added strict CLI flag parsing (`exit 1` on unknown flags or missing `--plan`/`--repo` values) and `realpathSync.native` repo-containment checks in `check-plan.mjs` and `validatePlanFile`.
- **Self-Expansion Intake & Optional Phase-0 `[plan-audit]` (`skills/plan-intake/SKILL.md`, `agents/spec-reviewer.md`):**
  - Added Expansion Discovery Mode (inspecting `README.md`, `CHANGELOG.md`, `docs/plans/`, `spec/`, and `tests/` before proposing repo upgrades) and optional Phase-0 read-only `spec-reviewer` `[plan-audit]` critique (never writes `.swarm/reviews/spec.md` in Phase 0).
- **Self-Host Isolation & Active `self-update.mjs` Guards (`scripts/lib/policy-core.mjs`, `.gitignore`, `rules/AGENTS.md`, `agents/*.md`):**
  - Added `[SELF_HOST_ISOLATION_REQUIRED]` activation guard denying `Status: ACTIVE` when `state.bundleRoot` equals or contains `state.repoRoot`, while permitting isolated `.agents/plugins/agent-swarm` and external global plugin bundles.
  - Added `[Law #2]` active execution block (`shellRunsSelfUpdate`) denying `self-update.mjs` invocation (direct, `run-locked.mjs`-wrapped, or shell/Node-wrapped) while `Status: ACTIVE`, while permitting `node --check`, read-only `git diff`, and `node --test tests/self-update.test.mjs`.
  - Ignored `.swarm/` and `.agents/plugins/agent-swarm/` in `.gitignore` and clarified across rules/agents that `bundleRoot` stays read-only while `repoRoot` files remain editable within assigned `owns` lanes.

## [2.1.0] - 2026-12-13

### Added
- **Portable Plan Intake & Readiness Gate (`spec/PLAN.template.md`, `skills/plan-intake/SKILL.md`, `scripts/check-plan.mjs`, `scripts/lib/plan.mjs`):**
  - Pre-plan `plan-intake` skill interviews one question at a time with a recommended answer (delegating to `/grill-me` on Antigravity when available), fills `spec/PLAN.template.md`, and loops with `check-plan.mjs` until `READY`.
  - `check-plan.mjs --plan <path> [--json]` validates required sections (`Objective`, `Acceptance Criteria` checkboxes, `Scope / Lanes`, `Contracts`, `Test Matrix`, `Out of Scope`, and empty/`None` `Open Questions`), returning exit `0` (`READY`), `2` (`PLAN_NOT_READY`), or `1` (usage error), and emits soft advisory `SUGGEST_SINGLE_AGENT` when `<= 2` scope files and `<= 3` acceptance criteria (configurable in `.swarm/swarm.config.json`).
  - `policy-core.mjs` blocks writing `Status: ACTIVE` in `.swarm/SHARED_MEMORY.md` when `Source Plan` is missing, escapes the repository, or fails `check-plan`.
- **Independent Two-Stage Review & Diff Fingerprint Binding (`agents/spec-reviewer.md`, `agents/quality-reviewer.md`, `scripts/lib/review.mjs`, `scripts/check-close.mjs`):**
  - `spec-reviewer` (always runs in Phase 2.5 Stage 1) checks implementation against Acceptance Criteria, Contracts, Scope/Lanes, Out-of-Scope, and `[done]` claims (`file:line` + `PROOF`).
  - `quality-reviewer` (Phase 2.5 Stage 2 after `spec = PASS`) checks edge cases, error handling, maintainability, and test strength, or writes `Verdict: SKIPPED` with `Reason:` when non-test/non-doc changes since `Base Commit` are `< 30` lines and `<= 2` files (`review.qualityMinLines`, `review.qualityMinFiles`).
  - Added `TIER_2_REVIEWER` in `models.json` distinct from `TIER_2_SPECIALIST` across all harnesses (with non-blocking collision warning on custom overrides and `roleOverrides` support).
  - `.swarm/reviews/spec.md` and `.swarm/reviews/quality.md` are writable only by their matching reviewer role; `policy-core.mjs` blocks Orchestrator/worker writes, shell writes, symlinks/hardlinks, and self-promotion to reviewer roles in `.swarm/roles.json`.
  - `Base Commit` is required on `Status: ACTIVE` and immutable throughout the run; `check-close.mjs --fingerprint` computes `sha256:<hex>` over `git diff --binary <base>` plus untracked non-`.swarm` files, and `check-close.mjs` / `policy-core.mjs` deny `Status: CLOSED` until `Source Plan`, verdicts, thresholds, and `Reviewed-Diff` fingerprints all match.
- **Multi-Harness Export, Tier 2 Generic Target & Hook Selftest (`scripts/sync-adapters.mjs`, `scripts/hook-selftest.mjs`):**
  - `sync-adapters.mjs --target claude` exports all 9 agents (including reviewers) and `.claude/skills/plan-intake/SKILL.md` with rewritten bundle paths; `--target codex` exports read-only TOML reviewers and `.agents/skills/plan-intake/SKILL.md`.
  - `sync-adapters.mjs --target generic` merges an idempotent `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` block into repo `AGENTS.md` (preserving user text outside markers) and writes `.agent-swarm/roles/*.md` + `.agent-swarm/plan-intake.md`.
  - `scripts/hook-selftest.mjs --harness claude|codex` enables `hook-probe.mjs`, guides a 4-step tool capture, redacts paths/secrets into `tests/fixtures/<harness>/`, and restores hook config; doc-sourced contract tests added in `tests/doc-contracts.test.mjs` (Claude Code and Codex CLI remain labelled `UNVERIFIED` pending live host capture).

### Changed
- **Phase Ordering (`SWARM_SPEC` v2.1):** Conditional `docs-agent` now runs in Phase 2 **before** Phase 2.5 reviews so `Reviewed-Diff` fingerprints cover documentation updates; `Critical`/`Important` review findings route back to Phase 3 (counting toward `N = 2`) and require re-review on the updated fingerprint.
- **Pilot Scenarios:** Updated `pilot-task/` bootstrap scripts and scorecard for plan-intake, review close gate, and verdict anti-forgery verification.

### Migration (v2.0 → v2.1)
- **Existing v2.0 Plans (`R4`):** Older v2.0 plans that omit any of the 7 required `spec/PLAN.template.md` headings, lack markdown checkboxes in `## Acceptance Criteria`, or have unresolved `## Open Questions` are now rejected at Phase 0 and by the `Status: ACTIVE` hook with `PLAN_NOT_READY`. Before running a v2.0 plan under v2.1, update it to match `spec/PLAN.template.md` (or normalize it with `plan-intake`), verify with `node <bundle>/scripts/check-plan.mjs --plan <path> --json`, and ensure `.swarm/SHARED_MEMORY.md` records both `- **Source Plan:** \`<repo-relative-plan>\`` and `- **Base Commit:** \`<sha>\`` on activation.

## [2.0.0] - 2026-12-07

### Added
- **Multi-Harness Policy Core (`scripts/lib/`):** Unified zero-dependency policy engine (`policy-core.mjs`, `normalize.mjs`, `state.mjs`, `glob.mjs`, `shell.mjs`, `lanes.mjs`, `agents.mjs`, `run-hook.mjs`) driving thin `PreToolUse` adapters for Antigravity (`hook-agy.mjs`), Claude Code (`hook-claude.mjs`), and OpenAI Codex CLI (`hook-codex.mjs`), plus opt-in payload probing (`hook-probe.mjs`).
- **PID-Based Single-Flight Lock (`scripts/run-locked.mjs`):** Atomic `wx` `.swarm/.runner.lock` wrapper with cross-platform `process.kill(pid, 0)` dead-PID recovery, race-safe stale reclamation, `--wait <sec>` queueing, signal forwarding, and exact exit-code passthrough.
- **Ecosystem Presets (`presets/*.json` & `scripts/detect-presets.mjs`):** Built-in detection and polyglot merging for `dotnet`, `node`, `python`, `rust`, `go`, and `jvm`, configurable via `.swarm/swarm.config.json`.
- **Role Allowlists & Lane Ownership:** Canonical `readOnly`, `commandAllowlist`, `owns`, and `mustNotTouch` role defaults in `agents/*.md` merged with `.swarm/roles.json` (`sessionId` or `SWARM_ROLE`), `.swarm/artifacts/**` and `.swarm/inbox.md` shared worker exceptions, and Orchestrator-exclusive state file protection.
- **Centralized Model Registry (`models.json`) & Hook Exporters:** Tier × harness model mapping (`TIER_1_FRONTIER`, `TIER_2_SPECIALIST`, `TIER_3_FAST_CHEAP`) with zero hardcoded model names in `agents/*.md` or `spec/*.md`; `sync-adapters.mjs` now non-destructively merges `.claude/settings.json` (`invoke_subagent → Task`) and `.codex/hooks.json` (`sandbox_mode = "read-only"`).
- **Honest Enforcement Matrix (`spec/HARNESS_MATRIX.md`):** Documented real host probe results (including Antigravity `{}` = deny and `/swarm` worker unhooked behavior) alongside Mode A and Mode B cross-harness protocols.

### Changed
- **Minimum Runtime:** Raised Node.js requirement from `>= 18` to **`>= 22`**; migrated embedded self-tests to `node --test`.
- **Pass-Through & Activation Lifecycle:** Hooks never emit `"allow"` (empty stdout pass-through); swarm rules apply only while `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`, while Law #5 (`git push` / publish / deploy block) remains active at all times.
- **Dynamic Roster:** Conditional spawning for `security-agent`, `ui-agent` (via preset `uiGlobs`), and `docs-agent` with mandatory rationale in `SHARED_MEMORY.md`; gated `--target byok` behind `--experimental`.

### Removed
- Deleted legacy `scripts/enforce-tool-policy.mjs` (180s TTL passive lock and auto-approve output) and removed unsupported `model:` frontmatter from `agents/*.md`.
