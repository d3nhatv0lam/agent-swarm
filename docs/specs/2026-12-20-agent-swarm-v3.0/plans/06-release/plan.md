# Plan: v3.0 Plan 06 — Leftovers and v3.0.0 release

> Status: DRAFT rev 2 (2026-12-20, after the ADR-0017 cutover). Rev 1 was drafted at `fb9c86f` before the P2 code existed. Rev 2 re-pins P2 citations to `0e20435`, aligns the AC numbers with spec §P6 rev 3 (no mapping table), adds the cutover decisions (retire `evaluate()`, human-run config writer, safe self-update with rollback and run-compatibility check, human-command scripts, pilot scripts as docs only, wildcard builder globs), and folds in the P2 deferred findings for P6. Not yet [plan-audit]ed.
> Validate: `d3n-swarm plan check docs/specs/2026-12-20-agent-swarm-v3.0/plans/06-release` (P3).
>
> Read first:
> - `../../spec.md` §P6 (rev 3), `../../design.md` §Constitution, `../../rule-sweep.md`, `../../contracts/constitution.json`, `../../contracts/cli.md`
> - ADR-0009, ADR-0011, ADR-0012, ADR-0013 (amendment), ADR-0017, ADR-0018, ADR-0019
> - `docs/tasks/2026-12-18-agent-swarm-v2.2/REFACTOR-NOTES.md`
> - the P3, P4 and P5 plans and handovers; `../02-permissions-tasks/handover.md` (Deferred findings → §5)
> - `docs/LESSONS.md`
>
> **Intake re-pin (required before READY):** every file:line and deletion list in §5–§7 is re-grepped against the P5 close commit (or P4's, whichever is later). P3 deletes `check-*.mjs` and `tests/pilot-bootstrap.test.mjs`; P5 deletes `resume.mjs`, `archive-run.mjs` and several legacy tests and rewrites `shell.mjs`; P4 adds the verify gates this plan runs under.
>
> Moves are done by the orchestrator with plain `git mv` while `d-moves` is `running` (agy workers have no shell); the diff gate attributes both old and new paths to `d-moves`.
>
> Routing: ADR-0016.

> Intake also updates the idle sentence of R-010 in `contracts/constitution.json` and the `publish` description in `config.schema.json`, with their copies in `scripts/schemas/`, to ADR-0018 rev 2 (needs the user's approval).

## Plan Metadata
- Spec-Folder: `docs/specs/2026-12-20-agent-swarm-v3.0`
- Depends-On: `05b-state-seal`
- Inherited-Invariants: INV-01 … INV-07

## Objective
Finish v3.0:
- the constitution is exported once and cited everywhere; prompts carry R-ids instead of prose rules;
- the orchestrator hands human commands as one-line scripts;
- dead v2.2 machinery is removed: the `evaluate()` hook path, the orphan `lib/{plan,review,state,lanes}.mjs`, the fast-executor role and TIER_* keys, `run-locked.mjs`, `worktree.mjs`;
- legacy folders are archived (pilot scripts as docs only);
- `.swarm/config.json` gets a human-run writer;
- self-update becomes production-safe (kept previous bundle, `--rollback`, run-compatibility refusal);
- the REFACTOR-NOTES backlog and P2 deferred findings are closed; 3.0.0 is released.

## Acceptance Criteria
Plan AC-n = spec P6-ACn.

- [ ] **AC-1 — Constitution export.**
  - `scripts/lib/constitution.mjs` exports `loadConstitution(bundleRoot)` (reads `scripts/schemas/constitution.json`, 1 MB cap, requires a `rules` array) and `renderConstitution(c)` (heading `## agent-swarm constitution (generated from constitution.json; do not edit)`, then `| Rule | Class | Code | Rule |`, one row per rule in file order, `|` escaped, newlines → spaces).
  - `sync-adapters`: claude writes `<out>/CLAUDE.md`; codex and generic write `<out>/AGENTS.md`; all use `mergeMarkedBlock` with the existing `<!-- agent-swarm:start/end -->` markers. The block is `renderAgentsBlock({skills})`: a v3 CLI pointer (`d3n-swarm status`, `task brief`, `verify`), the roster, the exported skill paths (generic only), then the constitution. When codex and generic are installed together, generic is exported last (`LOCAL_HARNESSES` order), so its block wins.
  - `install.mjs` adds `validateContainedTarget(<proj>/CLAUDE.md)` next to the existing `AGENTS.md` check.
  - `rules/AGENTS.md` = `# agent-swarm rules\n\n` + `renderConstitution(...)`, byte for byte.
- [ ] **AC-2 — Prompt slimming and human-command scripts.**
  - Banned tokens (§3) are absent from the prompt set: `agents/*.md`, `rules/AGENTS.md`, `skills/*/SKILL.md`, `spec/SWARM_SPEC.md`, `spec/TOOL_POLICY.md`.
  - Each `agents/*.md` cites at least one R-id; every cited R-id exists; in non-reviewer prompts every line matching `/\b(MUST|NEVER|ALWAYS|SHALL)\b/` cites an R-id.
  - Reviewer prompts are `agents/{spec-reviewer,quality-reviewer,security-agent,ui-agent}.md` and `skills/{nfr-audit,ui-audit}/SKILL.md`. They hold the judgment checklists from rule-sweep rows 13, 14, 15, 17, 20, 21, 22 and 27 under a `## Checklist` heading. No other prompt has one.
  - `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md` describe the v3 flow: `start → task start/brief → verify --red → … → verify → task done → review start → draft handover → close`, plus the post-close self-update + install. They name no model.
  - **Human-command scripts (user decision):** `agents/orchestrator.md` tells the orchestrator to hand every human command (pause/resume/abort/takeover, commit, self-update, config writer) as a one-line script `<cmdDir>/<name>.sh` — `#!/bin/sh`, `set -eu`, one command — and to print only `sh .swarm/cmd/<name>.sh`, never a long command. `resolveRun` gains `cmdDir = <swarmDir>/cmd` (contracts.md C-04); `allowedWrite` (`perm.mjs:71`) lets the root orchestrator write `<cmdDir>/*.sh` while a run is ACTIVE (idle writes are already free). No other role may write there. The hook never executes these scripts; the human reads and runs them.
- [ ] **AC-3 — Folder moves.**
  - 8 files: `docs/plans/` → `docs/archive/plans/`.
  - 5 files: `pilot-task/` → `docs/archive/pilot/`, **as documentation only** (user decision): content byte-identical, no bundle-root fix, no test runs them (P3 deleted `tests/pilot-bootstrap.test.mjs`). `docs/archive/pilot/README.md` is not added; MIGRATION notes they are v2.x-only.
  - `plugin.json` `suggestedPrompts` and README stop referencing `docs/plans/` and `pilot-task/`; `self-update.test.mjs` and `agy-contract.test.mjs` paths follow (§7).
- [ ] **AC-4 — REFACTOR-NOTES and P2 deferred findings.** The fixes in §5. The handover carries the §5 disposition table.
- [ ] **AC-5 — fast-executor and TIER removal (ADR-0009).**
  - Delete `agents/fast-executor.md`, the `tier:` frontmatter and `(TIER_*)` description text from all `agents/*.md`, and `tiers`/`roleOverrides` from `models.json` (the P2 v3 keys stay).
  - In `sync-adapters`: delete `resolveRawHarnessModel`, `resolveHarnessModel`, `hasSpecialistConfig`, `describeReviewerSpecialistCollision`, `REVIEWER_TIER`, `SPECIALIST_TIER`, the `byok` target and `--cheap-model`. Claude exports carry no `model:` line and codex exports no `model`/`model_reasoning_effort` lines; the per-dispatch model comes from `task start` `dispatch` (`models.mjs:71` `dispatchFor`).
  - In `install.mjs`: delete `MODEL_PROFILES`, `PROFILE_LABELS`, `applyModelProfile`, the wizard's "Step 3/4 — model tier profile" (steps renumbered), `--profile` (falls into the existing "Unknown argument" path) and the `profile` key in `.installed-meta.json`.
  - A grep test: no `TIER_` and no `fast-executor` in `agents/`, `rules/`, `skills/`, `spec/`, `scripts/` (except the frozen `scripts/schemas/models.schema.json`), `models.json` or `README.md`.
- [ ] **AC-6 — Release.**
  - `package.json` and `plugin.json` at `3.0.0`; CHANGELOG `## [3.0.0] - YYYY-MM-DD` directly after `## [Unreleased]`.
  - `docs/MIGRATION-v3.md` has a row for each removed item: scripts `check-plan`, `check-task`, `check-close`, `archive-run`, `resume`, `run-locked`, `worktree`; files `SHARED_MEMORY.md`, `CHECKPOINT.md`, `roles.json`, `.hook-sessions.json`, `swarm.config.json`; other `--profile`, `byok`, `fast-executor`, TIER keys, `docs/plans/`, `pilot-task/`, the publish `ask` idea (never shipped). It states that v2.2 runs are not migrated (ADR-0001), lists the stale 2.x exports to delete (`.claude/agents/fast-executor.md`, `.codex/agents/fast_executor.toml`, `.agent-swarm/roles/fast-executor.md`), and documents `config.publish`, the config writer and `self-update --rollback`.
  - The README describes v3 (`d3n-swarm`, `run.json`, `config.json`) and names no deleted script.
  - The full test suite passes on Linux.
- [ ] **AC-7 — Legacy retirement (user decision).**
  - `decide()` in `scripts/lib/run-hook.mjs` (`:285`) returns the v3 guard verdict and no longer imports or calls `evaluate`/`loadState` (`run-hook.mjs:11-12`, `:319`). `evaluate` (`policy-core.mjs:1655`) and every helper only it used are deleted; the guards `guardV3` imports stay.
  - Orphans deleted: `scripts/lib/plan.mjs`, `scripts/lib/review.mjs`, `scripts/lib/state.mjs` (`loadRoleDefaults` moves into `perm.mjs`; `ACTIVE_LINE` dies with AC-10), `scripts/lib/lanes.mjs` (`HOOK_CONFIG_FILES`, `resolveRealPath` move to the new `scripts/lib/paths.mjs`).
  - `isPidAlive` and `LOCK_BUSY_EXIT` move verbatim (`scripts/run-locked.mjs:14-19`) into `scripts/lib/lock.mjs`; `run.mjs:4` and `lock.mjs:5` stop importing `run-locked.mjs`; `run-hook.mjs`'s private `isPidAlive` (`:49`) uses it too. `scripts/run-locked.mjs` and `scripts/worktree.mjs` are deleted (design rows 16 and 18).
  - A static import-graph test from the §6 entry points reaches every `scripts/**/*.mjs`.
  - `tests/doc-contracts.test.mjs` `activeContractRepo` (`:31-48`) creates a v3 ACTIVE run; the doc-sourced samples assert v3 verdicts.
  - `tests/v3/parity.test.mjs`, the P5 matcher tests and the P1/P2 perf tests pass unedited.
- [ ] **AC-8 — Human-run `config.json` writer (user decision).**
  - Each `presets/*.json` gains an optional `verify` key: `node` `{test: ["npm", "test"], testFile: ["node", "--test", "{file}"]}`; `python` `{test: ["pytest"], testFile: ["pytest", "{file}"]}`; `go` `{test: ["go", "test", "./..."]}`; `rust` `{test: ["cargo", "test"]}`; `dotnet` `{test: ["dotnet", "test"]}`; `jvm` none.
  - `detect-presets --write`: requires stdin/stdout TTY and the typed confirmation `write config` (`human.mjs` `confirmHuman`, else exit 2 `E_HUMAN_REQUIRED`, ADR-0004); refuses with exit 2 `E_RUN_EXISTS` when `resolveRun(cwd).currentDir` exists; otherwise builds `{schema: "d3n-swarm/config@1", verify, uiGlobs}` from the first selected preset defining each key, optionally `publish.mode` from `--publish pr-only|allow` (ADR-0018), deep-merges so existing keys win, validates against `config.schema.json`, and writes tmp + rename.
  - No `verify.test` source and no existing config → nothing written (`configWritten: false`). An existing `config.json` that is invalid JSON or a symlink is refused, never overwritten.
  - Agents cannot use it: they have no TTY, and the hook already denies agent writes to `config.json` (R-021).
- [ ] **AC-9 — Self-update keeps the previous bundle; `--rollback` (user decision).**
  - Today the `.prev` backup is removed after a successful swap (`self-update.mjs:437-535`). After this plan, a successful update leaves exactly one `<dest>.prev` (the replaced bundle, with its `.installed-meta.json`); an older `.prev` is removed first.
  - `self-update --rollback` swaps `<dest>.prev` and `<dest>` with the same atomic sibling-rename code (Windows in-place fallback kept), then re-runs the hook-config install step for the restored bundle. No `.prev` → exit 2 `E_NO_ROLLBACK`, nothing changed.
  - Refused for agents while a run is ACTIVE by the P5 hook rule (R-022).
- [ ] **AC-10 — Run-compatibility check on update (user decision).**
  - Before any swap, if `resolveRun(repo).currentDir` exists, `self-update` validates `run.json` against the **new** bundle's `scripts/schemas/run.schema.json` and the run's `plan.snapshot.json` plan against the new `plan.schema.json` (`schema` const values included). Any failure → exit 2 `E_RUN_INCOMPATIBLE` (`details.errors`), the old bundle untouched. The human then finishes or aborts the run with the old bundle.
  - The v2.2 `SHARED_MEMORY` `ACTIVE_LINE` check (`self-update.mjs:226`) is replaced by this v3 check.

## Scope / Lanes
- **Phase 0 (red-first):** `tests/v3/p6/**` — test-agent `t-tests-new`; existing-test edits (§7) — test-agent `t-tests-legacy`.
- **Phase 1A spine:** `scripts/lib/{constitution,glob,lock,run,perm,errors,paths}.mjs`, `scripts/run-locked.mjs` (deleted), `scripts/worktree.mjs` (deleted) — code-agent `c-core`.
- **Phase 1B:**
  - `scripts/lib/cmd/{common,owner,start,status}.mjs`, `scripts/lib/{git,models,shim}.mjs` — `c-cmd`
  - `scripts/lib/{run-hook,policy-core,review,plan,state,lanes,guard-v3}.mjs` — `c-hook`
  - `scripts/sync-adapters.mjs` — `c-sync`; `scripts/install.mjs` + `models.json` — `c-install`; `scripts/self-update.mjs` — `c-update`; `scripts/detect-presets.mjs` + `presets/*.json` — `c-config`
  - `agents/*.md` — `d-agents`; `skills/*/SKILL.md` + `rules/AGENTS.md` — `d-skills`; `spec/**` — `d-spec`; moves — `d-moves`
- **Last:** `README.md`, `CHANGELOG.md`, `docs/MIGRATION-v3.md`, `package.json`, `plugin.json` — `d-release`.

Builder globs may use wildcards (`agents/*.md`, `presets/*.json`, `spec/**`); none is test-shaped (softened R-004), and test paths are attributed only to the two test tasks.

## Contracts

### 1. Frozen inputs
- **P2 code (`0e20435`):** `models.mjs` `loadModels` (`:6`), `dispatchFor` (`:71`); `shim.mjs`; `perm.mjs` (`allowedWrite` `:71`); `cmd/common.mjs` `parseFlags` (`:81`); `tests/v3/parity.test.mjs`.
- **P3:** generated roster, deleted v2.2 checkers, `testGlobs`, R-009 and the draft-handover close.
- **P4:** `verify`, `task brief`, `config.verify.testFile`, the red-check scope.
- **P5 / P5b (ADR-0020):** `hook-rules.mjs`, publish option (ADR-0018), `evaluate()` disconnected, the run-state seal. **This draft still assumes the aborted `05-shell-matcher` in other places** (the Intake re-pin note, AC-7, AC-8, F.12, the P2 recorder row); re-check each at intake. P6 now also deletes `resume.mjs`, `archive-run.mjs` and the v2.2 hook modules.
- **Existing code:** `sync-adapters.mjs` `mergeMarkedBlock`, `GENERIC_MARKER_START/END`, `renderGenericAgentsBlock`; `self-update.mjs:18-28` `BUNDLE_ITEMS` (unchanged; `docs/` stays out of the bundle); `human.mjs` `confirmHuman`.

**Supersedes:**
- `--profile` and `byok` removed (breaking, listed in MIGRATION).
- C-04 gains `cmdDir`; C-05's `isPidAlive` source moves to `lock.mjs` (contracts.md notes both).
- Spec P6-AC3 `docs/pilot/` → `docs/archive/pilot/`, docs only (spec rev 3).

### 2. Spine
- **`constitution.mjs`** — as in AC-1.
- **`glob.mjs` (B.9):** `matchesGlob` (`glob.mjs:42`) uses a linear dynamic-programming matcher, O(|path|·|glob|), over the same tokens `globToRegExp` (`glob.mjs:15-40`) emits: `**/` at a segment start → zero or more directories; other `**` → any characters; `*` → any characters except `/`; `?` → one character other than `/`; case-insensitive as an option. `globToRegExp` stays exported for its remaining callers; P3's `globsIntersect` is unchanged.
- **`lock.mjs`:** `export const LOCK_BUSY_EXIT = 73` and `export function isPidAlive(pid)`, moved verbatim.
- **`errors.mjs`** (new, layering fix): `SwarmError`, `fail`, `MAX_FILE_BYTES` move here from `cmd/common.mjs`, which re-exports them; `lib/{git,lock,run,models,shim,guard-v3}.mjs` import from `errors.mjs`, not `cmd/common.mjs`.
- **`paths.mjs`** (new): `HOOK_CONFIG_FILES`, `resolveRealPath` (from `lanes.mjs`).
- **`run.mjs`:** `resolveRun` adds `cmdDir`.

### 3. Ban list (AC-2), by rule-sweep row
| Row | Banned tokens |
|---|---|
| 5 | `.hook-sessions.json` |
| 11 | `check-plan`, `Base Commit`, `Status: ACTIVE` |
| 16 | `run-locked` |
| 18 | `worktree.mjs`, `(worktree)` |
| 23 | `check-close`, `Reviewed-Diff` |
| 24 | `[pivot]` |
| 25 | `CHECKPOINT`, `SHARED_MEMORY`, `archive-run`, `resume.mjs` |
| 26 | `hardlink` |
| 28 | `SUGGEST_SINGLE_AGENT` |
| 30 | `swarm.config.json`, `roles.json` |
| 31 | `concise English` |
| 32 | `C-05` |
| 34 | `.swarm/artifacts` |

Rows 29, 33, 35 and 36 are covered by the R-id line rule: they may remain as procedure, but not as MUST/NEVER rules.

### 4. Prompt shape
Each worker prompt: purpose; input = `d3n-swarm task brief <id>`; output = the `exitRecord` path; the R-ids that bind the role; procedure. Reviewer prompts add `## Checklist`. The orchestrator prompt adds the human-command-script rule (AC-2) and the closing protocol (draft handover with `## Pitfalls & Lessons` before `close`; self-update + install after the human commit).

### 5. REFACTOR-NOTES and P2 deferred fixes
| Item | Fix / disposition |
|---|---|
| A.3 publish blocked while ACTIVE even on human request | **Won't fix.** R-010 and ADR-0015: no publish while a run exists; the human publishes after `close` from their own terminal. |
| B.9 no size caps; glob backtracking | **Fixed.** INV-06 caps on v3 reads (P1/P2); v2.2 readers removed (AC-7); linear `matchesGlob` (§2). |
| C.3 `rtk` rewrite noise | **Won't fix.** External user hook; noted in MIGRATION troubleshooting. |
| C.6 live test coupled to planning docs | **Fixed.** `check-task` TC-14 died with `check-task.mjs` (P3); the release test scans no planning docs (G.8 row). |
| C.8 worker-brief boilerplate | **Fixed** by P4 `task brief`; prompts point to it. |
| D.1 / D.4 | **Fixed by deletion** of `check-plan`/`check-task` (P3). |
| D.2 `uiGlobs` logic duplicated | **Fixed by deletion** of `lib/review.mjs` (AC-7); single source `config.uiGlobs` at close (P2). |
| D.3 message catalog | **Won't fix (superseded):** v3 pins codes only (INV-04). |
| D.5 INCONCLUSIVE asserted by prefix | **Superseded** by `E_REVIEW_INVALID` `NOT_PASS` code + reason (P2). |
| F.5 `--clean-loose-skills` | **Fixed** (`install.mjs`): frontmatter regex accepts an optional BOM and trailing spaces on `---`; `validateContainedTarget` runs before the "kept" line; `cleanLooseSkills` defaults to `stderr = null`; with codex selected, the kept line says `(the codex skills export will overwrite it)`. |
| F.6 empty "Exported skills" bullet | **Fixed:** `renderAgentsBlock` omits it for an empty list. |
| F.7 hook tests inherit `SWARM_ROLE` | **Fixed:** the env builders in `tests/v3/helpers.mjs` (`runSwarmCli` `:174`, `runHookClaude` `:197`, `makeCmdCtx` `:225`) and `tests/hooks.test.mjs` delete `SWARM_ROLE` and `AGENT_SWARM_ALLOW_PUBLISH` from the copied env unless the caller passes them. |
| F.12 TOOL_POLICY §4 heredoc rule | **Fixed:** `spec/TOOL_POLICY.md` describes the P5 matcher's data-only shapes and fail-closed rule, citing R-010, R-021, R-022. |
| G.6 `lanes.mjs` / `policy-core.mjs` duplication | **Fixed by deletion** (AC-7). |
| G.7 v2.2 test gaps | **Closed by deletion** of their subjects (AC-7); fsmonitor covered by `tests/v3/seams.test.mjs`. |
| G.8 plan text vs reality | **Fixed:** `tests/release.test.mjs` asserts `package.json.version === plugin.json.version ===` the first CHANGELOG release heading. |
| P2: P1 commands parse flags by hand; `parseFlags` rejects space-separated `-`-prefixed values (`cmd/owner.mjs:8`, `cmd/common.mjs:137`) | **Fixed:** `owner.mjs`, `start.mjs`, `status.mjs` use `parseFlags`; a value flag accepts a following `-`-prefixed word when it is not a known flag of the command. |
| P2: `shim.mjs` interpolates `bundleRoot` unescaped and reads an existing shim uncapped; `install.mjs` writes the shim after bundle promotion (`shim.mjs:22,38`, `install.mjs:1131`) | **Fixed:** POSIX single-quote escaping (`'` → `'\''`) and `cmd` `%`/`"` escaping; 1 MB capped read; the shim is validated (foreign check) before promotion and written after. |
| P2: `run-hook.mjs` duplicate recorder / fail-open header (`run-hook.mjs:3,155`) | **Fixed in P5** (verify only). |
| P2: `lib/` modules import from `cmd/common.mjs` (`git.mjs:5` etc.) | **Fixed** (`errors.mjs`, §2). |
| P2: `run.mjs` `run.lock` unlink-before-rename window (`run.mjs:339,361`); `lock.mjs` empty direct-write lock recovery (`lock.mjs:34`) | **Fixed:** `archiveRun` renames `current/` with the lock file inside and never unlinks it first; an empty or unparsable lock file older than 5 s on the same host is reclaimable like a dead-pid lock. |

### 6. Entry points (AC-7)
`scripts/swarm.mjs`, `hook-agy.mjs`, `hook-claude.mjs`, `hook-codex.mjs`, `install.mjs`, `self-update.mjs`, `sync-adapters.mjs`, `detect-presets.mjs`, `hook-probe.mjs`, `hook-selftest.mjs`. Reachability follows static `import … from "./…"` edges.

### 7. Allowed existing-test edits (re-pinned at intake)
- **`models.test.mjs`, `sync-adapters.test.mjs`, `install.test.mjs`, `presets.test.mjs`, `self-update.test.mjs`, `templates.test.mjs`, `fixtures/skills/plan-intake.expected.md`:** delete or rewrite assertions on `TIER_*`, `tiers`, `roleOverrides`, `fast-executor`, profiles, `byok` and `--cheap-model`; "installedModels deepEqual applyModelProfile" becomes deepEqual with the bundled `models.json`; `templates.test.mjs` TC-04 drops `fast-executor.md`, TC-03/TC-15 replace the C-08 fence and §3 anchors with the v3 verdict rule (ADR-0007) and `current/reviews/<kind>.md`; `presets.test.mjs` accepts the optional `verify` key.
- **`doc-contracts.test.mjs`:** TC-10 v2.2 README anchors → v3 anchors; `activeContractRepo` → v3 ACTIVE run (AC-7); `tests/fixtures/{claude,codex}/doc-sourced-contracts.json` verdicts follow.
- **`release.test.mjs`:** rewritten per §5 G.8.
- **`self-update.test.mjs:42-43,145`, `agy-contract.test.mjs:3`:** `pilot-task` → `docs/archive/pilot`, `docs/plans` → `docs/archive/plans`; `self-update.test.mjs` cases on the removed `.prev` cleanup follow AC-9.
- **`run-locked.test.mjs`, `worktree.test.mjs`, and v2.2-only suites whose module AC-7 deletes** (`hooks`, `guardrails-v22`, `review-v22`, `review`, `plan`, `state` as applicable): delete the files or the cases. The `isPidAlive` cases move to `tests/v3/p6/`.
- **`tests/v3/helpers.mjs`:** F.7 only.

Nothing else changes. Codes and exit codes pinned by P1–P5 are not weakened.

### 8. Closing protocol (ADR-0019)
The close requires a draft `plans/06-release/handover.md` with a non-empty `## Pitfalls & Lessons` section (R-009). After the human commit, Claude runs self-update + install (exercising AC-9/AC-10 for real).

## Test Matrix
- **TC-01 (null/empty):** missing `CLAUDE.md` → created containing only the block; constitution without `rules` → throws; empty glob `""` matches only `""`; no preset `verify` and no config → nothing written; empty skill list → no "Exported skills" bullet (F.6); `--rollback` with no `.prev` → `E_NO_ROLLBACK`.
- **TC-02 (boundaries):** markers at the very start or end of the file are replaced in place; `a/**` vs `a`, `**/x` vs `x`, `?` vs `/` → DP matches the old regex on a 500-case corpus; CHANGELOG heading exactly under `[Unreleased]`; a run whose `run.json` `schema` const differs from the new bundle's → `E_RUN_INCOMPATIBLE`.
- **TC-03 (concurrency / duplicate):** export twice → byte-identical; codex then generic → exactly one block; two marker pairs → existing refusal; `detect-presets --write` twice → idempotent; two updates in a row → one `.prev` (the latest replaced bundle).
- **TC-04 (scale):** glob `a*a*…*b` (30 stars) vs a 4,000-character path → ≤ 20 ms; reachability scan ≤ 1 s; hook p95 ≤ 150 ms still passes (expected lower without `evaluate`).
- **TC-05 (malformed / untrusted):** `CLAUDE.md` is a symlink → install refuses; a rule text with `|` or a newline is escaped; malformed markers → refused; `config.json` invalid JSON or a symlink → not overwritten; a BOM skill file is cleaned (F.5); `SWARM_ROLE=x` in the outer env does not change hook results (F.7); a bundle path with `'` or `$` → the shim quotes it; `detect-presets --write` without a TTY → `E_HUMAN_REQUIRED`; a subagent Write to `.swarm/cmd/x.sh` while ACTIVE → `[E_OUT_OF_SCOPE]`, the root orchestrator → pass.
- **TC-06 (I/O / recovery):** a `detect-presets` crash between tmp and rename leaves the old config; dead-pid and empty-file lock reclaim through `lock.mjs`; `detect-presets --write` while a run exists → exit 2, no write; an update interrupted after staging leaves the live bundle and `.prev` consistent; `--rollback` restores a byte-identical previous bundle.
- **TC-07:** AC-2 prompt lint (ban list, R-id lines, Checklist placement, the cmd-script rule in `orchestrator.md`).
- **TC-08:** AC-7 reachability, no `evaluate(` or `loadState(` in `run-hook.mjs`, parity suite green.
- **TC-09:** AC-6 metadata and MIGRATION rows.

## NFR & Performance Budget
- Hook ≤ 150 ms p95 over 50 spawned runs (Linux); `glob` linear in |path|·|glob|; `sync-adapters` export ≤ 1 s; self-update run-compatibility check ≤ 200 ms; bundle size goes down (deleted modules).
- Verification layer: integration via spawned hook, installer and self-update against temp dirs; unit tests for the renderer, the DP glob and reachability; timing on Linux only.

## Out of Scope
- Parallel plans and worktrees per plan (design seams only).
- Rewriting `spec/*.template.md` beyond the v3 references and the two deletions.
- New harness adapters; publishing to npm (human, after close; R-010).
- A `d3n-swarm config` subcommand (the writer stays in `detect-presets`).
- **Closing protocol:** the close requires a handover with Pitfalls & Lessons (Contracts §8; R-009 enforces it from P3 on).

## Open Questions
None.
