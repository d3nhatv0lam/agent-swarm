# Changelog

All notable changes to `agent-swarm` are documented in this file.

## [Unreleased]

### Added
- **1-Command `npx` Interactive Installer Wizard & Multi-Harness Setup (`package.json`, `scripts/install.mjs`):**
  - Configured `package.json` `"bin": { "agent-swarm": "./scripts/install.mjs" }`, `"files"` covering strictly the 9 canonical `BUNDLE_ITEMS` plus `README.md` and `CHANGELOG.md`, and `"repository"` pointing to `https://github.com/d3nhatv0lam/agent-swarm.git`, while keeping `"private": true` until human-approved npm publication (Law #5).
  - Added zero-dependency Interactive Terminal Setup Wizard (`runInteractiveWizard` with raw arrow/spacebar keys and line fallback) guiding `Scope` (`local` vs `global`), `Multi-Select Harnesses` (`agy`, `claude`, `codex`, plus `generic` in `local` mode) pre-checked by workspace/home marker auto-detection (`detectInstalledHarnesses`) with zero single-vendor bias, `Model Tier Profile` (`--profile balanced|quota-saver|max-frontier`), and `--clean-loose-skills` + summary confirm (`Esc` / `Ctrl+C` / decline exits `0` with zero writes).
  - Added scriptable CLI flags (`-g`/`--global`, `--local`, `--project`, `--source`, `--dest`, `--harness`, `--profile`, `--clean-loose-skills`, `--no-gitignore`, `--run-tests`, `--dry-run`, `--json`, `-y`/`--yes`, `-h`/`--help`) with exit codes `0` (success/help/cancel), `1` (flag error or 0 harnesses detected in non-interactive mode), and `2` (safety/operational gate failure).
  - Global (`-g` / `--global`) installs place the core bundle at `~/.gemini/config/plugins/agent-swarm` when `agy` is selected or at vendor-neutral `~/.agents/plugins/agent-swarm` (creating zero `~/.gemini/` folders) when only `claude` and/or `codex` are selected, exporting Global adapters with `preferAbsolute: true`.
  - Local (`--local` / default) installs refuse `projectRoot === homeDir`, validate symlink containment across `.agents/`, `.agents/plugins/`, `.gitignore`, `.agents/skills/`, and selected harness paths before writing, idempotently append `.swarm/` to `<projectRoot>/.gitignore` (preserving `\r\n` vs `\n` unless `--no-gitignore`), and safely clean only `{agent-swarm,plan-intake}` under `.agents/skills/` (unlinking symlinks without traversing external targets) before adapter export.
- **`npx skills` Loose-Skill Upgrade Bridge (`skills/agent-swarm/SKILL.md`, `skills/plan-intake/SKILL.md`):**
  - Added one-time loose-skill upgrade prompts guiding users arriving from `npx skills add d3nhatv0lam/agent-swarm` (`skills.sh`) to run `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y`.

### Changed
- **Global Absolute-Path Adapter Export (`scripts/sync-adapters.mjs`):** Added `{ preferAbsolute = false }` to `bundlePathFor`, `hookCommandFor`, `renderPlanIntakeSkill`, `rewriteBundleScriptRefs`, `renderGenericAgentsBlock`, and `exportAdapters` (plus `--prefer-absolute` CLI flag), preserving byte-identical repo-relative output by default while emitting cross-drive-safe absolute POSIX paths and shell-safe quoted script commands for Global (`-g`) exports.
- **Promoter `projectRoot` Support & Symlink-Safe Entrypoint (`scripts/self-update.mjs`):** Extended `resolveInstallDest` and `promoteBundle` with optional `projectRoot` boundary/active-lock validation while keeping existing `target = "global"` and `skipTests = false` defaults backward-compatible, updated `syncTreeInPlace` to unlink symlinks before copying, and resolved symlinked `process.argv[1]` entrypoints via `resolveRealPath`.
- **Active-Swarm Installer & Package-Runner Guards (`scripts/lib/policy-core.mjs`, `rules/AGENTS.md`, `agents/orchestrator.md`, `agents/code-agent.md`, `spec/TOOL_POLICY.md`):** Added `shellRunsInstaller` alongside `shellRunsSelfUpdate` to block active-swarm shell execution of `scripts/install.mjs`, `agent-swarm` bin, and package-runner commands (`npx`, `npm exec`/`x`, `pnpm dlx`/`exec`, `pnpx`, `yarn dlx`, `bunx`, `bun x`) targeting `agent-swarm` while `Status: ACTIVE`, while allowing `node --check`, `git diff`, and `node --test`.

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
