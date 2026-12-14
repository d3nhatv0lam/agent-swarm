# Plan: 1-Command `npx` Interactive Wizard, Multi-Harness Global/Local Installer & `npx skills` Bridge

> Status: READY. Validated via `node <bundle>/scripts/check-plan.mjs --plan docs/plans/2026-12-14-npx-installer-skills-bridge.md --json`.

## Objective

Turn `agent-swarm` (`github:d3nhatv0lam/agent-swarm`, npm-publish-ready) into a zero-dependency 1-command `npx` installer (`scripts/install.mjs` wired to `package.json` `"bin"`) featuring an **Interactive Terminal Setup Wizard** (`Scope` → `Multi-Select Harnesses` with auto-detection → `Model Tier Profile` → `Loose-Skills Cleanup & Summary Confirm`) alongside scriptable `-y` / `--yes` flags without hardcoded single-vendor bias. Support **both Local (`<project>`) and Global (`-g` / `--global`) installation across Antigravity, Claude Code, and OpenAI Codex CLI** (plus Local `generic` `AGENTS.md`), storing the global runtime bundle at `~/.gemini/config/plugins/agent-swarm` when Antigravity is selected or vendor-neutral `~/.agents/plugins/agent-swarm` when only Claude/Codex are selected, exporting Global adapters with absolute bundle paths (`preferAbsolute: true` in `scripts/sync-adapters.mjs`), blocking active-swarm execution in `policy-core.mjs`, and providing a 1-prompt upgrade bridge inside `skills/{agent-swarm,plan-intake}/SKILL.md` for users arriving from `npx skills add d3nhatv0lam/agent-swarm` (`skills.sh`).

## Acceptance Criteria

- [ ] `package.json` defines `"bin": { "agent-swarm": "./scripts/install.mjs" }`, `"files"` covering strictly the 9 canonical `BUNDLE_ITEMS` plus `README.md` and `CHANGELOG.md`, and `"repository"` pointing to `https://github.com/d3nhatv0lam/agent-swarm.git` while keeping `"private": true` until human-approved npm publication (Law #5).
- [ ] `scripts/self-update.mjs` preserves 100% backward compatibility with existing `tests/self-update.test.mjs` defaults (`target = "global"`, `testsRan = true` unless `--skip-tests`), adds optional `projectRoot` support to `resolveInstallDest` and `promoteBundle` (checking active-swarm lock on both `repoRoot` and `projectRoot`), and resolves symlinked `process.argv[1]` bin entrypoints via `resolveRealPath`.
- [ ] `scripts/sync-adapters.mjs` adds optional `{ preferAbsolute = false }` to `bundlePathFor`, `hookCommandFor`, `renderPlanIntakeSkill`, `renderGenericAgentsBlock`, and `exportAdapters`, preserving byte-identical repo-relative output by default while emitting cross-drive-safe absolute POSIX paths for Global (`-g`) Claude Code (`~/.claude/`) and Codex CLI (`~/.codex/` + `~/.agents/skills/`) exports.
- [ ] `scripts/install.mjs` launches a zero-dependency **Interactive Terminal Wizard** when invoked in an interactive TTY (`stdin.isTTY && stdout.isTTY`) without `-y` / `--yes` or `--json` whenever required choices (`scope` or `--harness`) were not explicitly supplied: Step 1 selects `local` vs `global` (preselecting `global` if `cwd === homeDir`), Step 2 multi-selects harnesses (`agy`, `claude`, `codex`, plus `generic` in `local` mode) pre-checking detected harnesses without hardcoding Antigravity, Step 3 selects `--profile <balanced|quota-saver|max-frontier>`, and Step 4 offers `--clean-loose-skills` (when loose `.agents/skills/{agent-swarm,plan-intake}` exist) plus final confirmation (`Esc` / `Ctrl+C` / decline aborts cleanly with zero writes).
- [ ] In non-interactive mode (`-y` / `--yes`, `--json`, or non-TTY), `scripts/install.mjs` never silently defaults to Antigravity-only: if `--harness` is omitted, it uses `detectInstalledHarnesses({ projectRoot, homeDir, target })` when `>= 1` harness is detected and exits `1` with an actionable `--harness` prompt when `0` harnesses are detected.
- [ ] Global (`-g` / `--global`) installs place the core bundle at `<homeDir>/.gemini/config/plugins/agent-swarm` when `agy` is among selected harnesses, or at vendor-neutral `<homeDir>/.agents/plugins/agent-swarm` (creating zero `~/.gemini/` folders) when only `claude` and/or `codex` are selected, then export selected Global adapters (`~/.claude/`, `~/.codex/`) with `preferAbsolute: true`; `--harness generic` in `-g` mode is rejected with exit `1` (`generic` is per-repository).
- [ ] Model Tier Profiles (`--profile balanced|quota-saver|max-frontier`, default `balanced`) rewrite `<destBundleRoot>/models.json` (and record `profile` in `<destBundleRoot>/.installed-meta.json`) **before** `exportAdapters` runs so `.claude/agents/*.md` and `.codex/agents/*.toml` inherit the chosen profile while keeping source `repoRoot/models.json` untouched and maintaining reviewer/specialist diversity (`0` collision warnings on `agy`).
- [ ] Local installs refuse `projectRoot === homeDir` (`exit 2`), refuse escaping `.gitignore` symlinks (`exit 2`), idempotently ensure `.swarm/` in `<projectRoot>/.gitignore` unless `--no-gitignore` or `--dry-run`, safely clean only `agent-swarm` and `plan-intake` under `<scopeRoot>/.agents/skills/` (unlinking symlinks without traversing external targets) **before** `exportAdapters`, block active-swarm `install.mjs` / `npx ... agent-swarm` execution in `scripts/lib/policy-core.mjs`, and document the full flow + `npx skills` bridge across skills, rules, agents, `spec/TOOL_POLICY.md`, `README.md`, and `CHANGELOG.md` with `npm test` 100% green.

## Scope / Lanes

- `package.json` — code-agent
- `scripts/install.mjs` — code-agent
- `scripts/self-update.mjs` — code-agent
- `scripts/sync-adapters.mjs` — code-agent
- `scripts/lib/policy-core.mjs` — code-agent
- `skills/agent-swarm/SKILL.md` — code-agent
- `skills/plan-intake/SKILL.md` — code-agent
- `rules/AGENTS.md` — code-agent
- `agents/orchestrator.md` — code-agent
- `agents/code-agent.md` — code-agent
- `tests/install.test.mjs` — test-agent
- `tests/sync-adapters.test.mjs` — test-agent
- `tests/policy-core.test.mjs` — test-agent
- `tests/plan.test.mjs` — test-agent
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent
- `spec/TOOL_POLICY.md` — docs-agent (roles.json owns)

## Contracts

1. **`scripts/self-update.mjs` Backward-Compatible Extensions:**
   - `resolveInstallDest({ repoRoot, projectRoot = null, target = "global", dest = null, homeDir = os.homedir() })`:
     - `target === "local"` resolves `path.join(path.resolve(projectRoot ?? repoRoot ?? process.cwd()), ".agents", "plugins", "agent-swarm")` (`{ target: "local", dest }`).
     - Existing callers omitting `projectRoot` keep identical behavior.
   - `promoteBundle({ repoRoot = process.cwd(), projectRoot = null, target = "global", dest = null, dryRun = false, skipTests = false, homeDir = os.homedir(), runTests = defaultRunTests })`:
     - Gate 1 validates `destReal` against `repoReal` and (when `projectRoot` is provided) against `projectReal`: `destReal` cannot equal or contain either root, and if nested inside `repoReal` or `projectReal`, relative path must equal `".agents/plugins/agent-swarm"`.
     - Gate 2 runs `checkNotActive(repoReal)` and, when `projectRoot` is provided and `projectReal !== repoReal`, also `checkNotActive(projectReal)`.
   - Entry guard resolves symlinks: `resolveRealPath(process.argv[1]).toLowerCase() === resolveRealPath(fileURLToPath(import.meta.url)).toLowerCase()`.

2. **`scripts/sync-adapters.mjs` Global Absolute-Path Extension:**
   - `bundlePathFor(outDir, relBundlePath, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {})`: when `preferAbsolute === true`, returns `toPosix(path.join(bundleRoot, ...relBundlePath.split("/")))`; otherwise keeps existing `relativeTo` logic.
   - `hookCommandFor(outDir, scriptName, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {})` and `renderPlanIntakeSkill(raw, outDir, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {})` thread `preferAbsolute`.
   - `exportAdapters({ target, outDir, bundleRoot = BUNDLE_ROOT, cheapModel = null, experimental = false, preferAbsolute = false, onWarn = null })` threads `{ preferAbsolute }` into `hookCommandFor`, `exportPlanIntakeSkill`, `rewriteBundleScriptRefs`, and `renderGenericAgentsBlock`.

3. **`scripts/install.mjs` Exports, Wizard & CLI Contract:**
   - Constants:
     - `BUNDLE_SOURCE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)))`
     - `LOCAL_HARNESSES = Object.freeze(["agy", "claude", "codex", "generic"])`
     - `GLOBAL_HARNESSES = Object.freeze(["agy", "claude", "codex"])`
     - `MODEL_PROFILES = Object.freeze(["balanced", "quota-saver", "max-frontier"])`
     - `LOOSE_SKILL_NAMES = Object.freeze(["agent-swarm", "plan-intake"])`
   - `export function parseHarnessList(raw, { target = "local" } = {})`:
     - Accepts comma-separated values (`"claude,codex"`, `"agy"`, `"all"`). `"all"` expands to `[...GLOBAL_HARNESSES]` when `target === "global"` and `[...LOCAL_HARNESSES]` when `target === "local"`.
     - Deduplicates preserving canonical order; rejects empty/unknown tokens or `"generic"` when `target === "global"` by throwing an `Error` (mapped to exit `1` in CLI).
   - `export function detectInstalledHarnesses({ projectRoot = null, homeDir = os.homedir(), target = "local" } = {})`:
     - Returns canonical ordered subset of `GLOBAL_HARNESSES` (for `"global"`) or `LOCAL_HARNESSES` (for `"local"`):
       - `agy`: `<homeDir>/.gemini` exists, or (`target === "local"` and `<projectRoot>/.agents/plugins` exists).
       - `claude`: `<homeDir>/.claude` or `<homeDir>/.claude.json` exists, or (`target === "local"` and (`<projectRoot>/.claude` or `<projectRoot>/CLAUDE.md`) exists).
       - `codex`: `<homeDir>/.codex` exists, or (`target === "local"` and `<projectRoot>/.codex` exists).
       - `generic` (`target === "local"` only): `<projectRoot>/.cursor`, `<projectRoot>/.windsurf`, `<projectRoot>/.github/copilot-instructions.md`, or `<projectRoot>/AGENTS.md` exists.
   - `export function applyModelProfile(modelsObj, profile = "balanced")`:
     - Pure clone transform returning updated `models.json` object (throws on unknown `profile`):
       - `"balanced"`: unchanged canonical `modelsObj`.
       - `"quota-saver"`: sets `TIER_2_SPECIALIST` (`agy.subagentModel: "flash"`, `claude: "haiku"`, `codex.effort: "low"`), `TIER_2_REVIEWER` (`agy.subagentModel: "inherit"`, `claude: "sonnet"`, `codex.effort: "medium"`), `TIER_3_FAST_CHEAP` (`agy.subagentModel: "flash"`, `claude: "haiku"`, `codex.effort: "low"`), preserving `swarmPin` diversity so `agy` has zero specialist/reviewer collision.
       - `"max-frontier"`: sets `TIER_1_FRONTIER` & `TIER_2_SPECIALIST` (`agy.subagentModel: "pro"`, `claude: "opus"`, `codex.effort: "high"`), `TIER_2_REVIEWER` (`agy.subagentModel: "inherit"`, `claude: "opus"`, `codex.effort: "high"`), `TIER_3_FAST_CHEAP` (`agy.subagentModel: "flash"`, `claude: "sonnet"`, `codex.effort: "medium"`).
   - `export function ensureGitignoreSwarmEntry(projectRoot, { dryRun = false } = {})` and `export function cleanLooseSkills(scopeRoot, { dryRun = false } = {})`:
     - Enforce symlink boundary checks (`.gitignore` cannot be a directory or escaping symlink; `.agents/skills` cannot be a file or escaping symlink; symlinked skill entries are unlinked without recursive traversal into external targets; sibling skills remain untouched).
   - `export async function runInteractiveWizard(initial, { stdin = process.stdin, stdout = process.stdout, projectRoot = process.cwd(), homeDir = os.homedir() } = {})`:
     - Zero-dependency arrow-key / spacebar / line-fallback prompt driver (also accepts injected `wizardRunner` in `runInstallCli` for deterministic unit tests without real TTY!).
     - Collects `{ aborted: boolean, target, harnesses, profile, cleanLoose }`. Returns `{ aborted: true }` on `Ctrl+C` / `Esc` / final `"n"` confirmation.
   - `export function installBundle({ sourceRoot = BUNDLE_SOURCE_ROOT, projectRoot = process.cwd(), target = "local", dest = null, harnesses = [], profile = "balanced", cleanLoose = false, gitignore = true, dryRun = false, skipTests = true, homeDir = os.homedir(), runTests = defaultRunTests } = {})`:
     - Validates `harnesses` (non-empty array via `parseHarnessList`), `profile` (`MODEL_PROFILES`), `projectRoot !== homeDir` when `target === "local"`, `.gitignore` symlink safety, and `.agents/skills` symlink safety **before** any disk write.
     - Resolves Global bundle destination when `dest === null && target === "global"`:
       - If `harnesses.includes("agy")` → `<homeDir>/.gemini/config/plugins/agent-swarm` (`bundleTargetLabel = "global"`).
       - Else (only `claude` and/or `codex`) → `<homeDir>/.agents/plugins/agent-swarm` (`bundleTargetLabel = "global-neutral"`, zero `~/.gemini/` created).
     - Calls `promoteBundle(...)`; when `!dryRun`, applies `applyModelProfile` to `<dest>/models.json` and records `"profile"` + `"harnesses"` in `<dest>/.installed-meta.json`.
     - Runs `cleanLooseSkills` (when `cleanLoose`) **before** `exportAdapters` (so `codex` freshly writes `.agents/skills/plan-intake/SKILL.md`), runs `ensureGitignoreSwarmEntry` (when `target === "local" && gitignore`), and exports each non-`"agy"` harness in `harnesses` (`outDir = target === "global" ? homeReal : projectReal`, `bundleRoot = promo.dest`, `preferAbsolute = target === "global"`).
     - Returns `{ ok, dryRun, target, harnesses, profile, sourceRoot, projectRoot, dest, version, gitCommit, gitDirty, testsRan, items, adaptersExported, cleanedLooseSkills, gitignoreUpdated, error }`.
   - `export async function runInstallCli(argv = process.argv.slice(2), ioOpts = {})`:
     - Flags: `-g` / `--global`, `--local`, `--project <dir>`, `--source <dir>`, `--dest <dir>`, `--harness <csv|all>`, `--profile <balanced|quota-saver|max-frontier>`, `--clean-loose-skills`, `--no-gitignore`, `--run-tests`, `--dry-run`, `--json`, `-y` / `--yes`, `-h` / `--help`.
     - Interactive gate: enters wizard (`ioOpts.wizardRunner ?? runInteractiveWizard`) when `!yes && !json && !help && isInteractiveTty` and `--harness` (or scope) was omitted; if `aborted`, prints cancellation note and exits `0` with zero writes.
     - Non-interactive gate (`yes || json || !isInteractiveTty`): if `--harness` omitted, calls `detectInstalledHarnesses`; if empty, writes actionable error to `stderr` (or JSON `error` when `--json`) and returns `1`.
     - Exit codes: `0` success / `--help` / clean wizard cancel, `1` invalid/conflicting CLI flags or 0 harnesses detected in non-interactive mode, `2` safety/operational gate failures.

4. **Active-Swarm Policy Guard (`scripts/lib/policy-core.mjs`) & Skill Bridge Invariants:**
   - `policy-core.mjs` blocks active-swarm shell execution of `install.mjs` (alongside `self-update.mjs`) and package-runner commands (`npx`, `npm exec`, `pnpm dlx`, `pnpx`, `bunx`) targeting `agent-swarm` (`agent-swarm`, `@*/agent-swarm`, `github:*/agent-swarm`) while `Status: ACTIVE`, while allowing `node --check scripts/install.mjs`, `git diff`, and `node --test tests/install.test.mjs`.
   - `skills/{agent-swarm,plan-intake}/SKILL.md` prompt the user once when running as a loose skill from `.agents/skills/` to upgrade via `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y`, keeping zero banned model names and keeping `tests/sync-adapters.test.mjs` snapshot assertions 100% green.

## Test Matrix

- TC-01: Interactive Wizard happy path & cancel path (`runInstallCli([], { isTTY: true, wizardRunner })`) → preselects detected harnesses (never hardcoding `agy` when only `.claude` exists), supports multi-select `["claude", "codex"]` + `profile: "max-frontier"` + `cleanLoose: true`, and exits `0` with zero disk writes when user cancels (`aborted: true`).
- TC-02: Non-interactive `-y` auto-detection vs zero-harness rejection → when `<projDir>/.claude` exists (and no `.gemini`), `runInstallCli(["-y", "--source", srcRepo, "--project", projDir, "--json"], { homeDir: emptyHome })` installs only `["claude"]` (no `agy` bias!); when neither `homeDir` nor `projDir` has any detected harness markers and `--harness` is omitted, exits `1` with actionable `--harness` error.
- TC-03: Global (`-g`) Antigravity vs Vendor-Neutral Global (`-g --harness claude,codex -y`) → `-g --harness agy -y` installs to `<homeDir>/.gemini/config/plugins/agent-swarm`; `-g --harness claude,codex -y` installs core bundle to `<homeDir>/.agents/plugins/agent-swarm` (**zero `<homeDir>/.gemini` created!**) and exports `<homeDir>/.claude/settings.json` + `<homeDir>/.codex/hooks.json` + `<homeDir>/.agents/skills/plan-intake/SKILL.md` with **absolute POSIX paths** (`preferAbsolute: true`).
- TC-04: Model Tier Profiles (`--profile balanced|quota-saver|max-frontier`) → installed `<dest>/models.json`, `.installed-meta.json`, and exported `.claude/agents/*.md` / `.codex/agents/*.toml` reflect the chosen profile while source `srcRepo/models.json` stays byte-identical.
- TC-05: Local safety guards (`projectRoot === homeDir` & `Status: ACTIVE` lock) → Local install inside `homeDir` exits `2` mentioning `"home directory"` and `"-g"`; active swarm in `projectRoot` or `sourceRoot` exits `2` with zero mutations.
- TC-06: `--clean-loose-skills` ordering & symlink containment → removes `<scope>/.agents/skills/{agent-swarm,plan-intake}`, preserves sibling user skills, unlinks symlinked `agent-swarm` without deleting external target dir, and runs before `exportAdapters` so `--harness codex` leaves a fresh bundle-linked `.agents/skills/plan-intake/SKILL.md`.
- TC-07: `.gitignore` idempotency, CRLF preservation & escaping-symlink refusal → creates/appends `.swarm/` preserving `\r\n` vs `\n`, leaves existing `.swarm/` untouched (`gitignoreUpdated: false`), honors `--no-gitignore` & `--dry-run`, and exits `2` atomically before bundle promotion if `.gitignore` is a symlink escaping `projectRoot`.
- TC-08: CLI flag validation (`exit 1`), `--help` (`exit 0`), and symlinked `.bin/agent-swarm` subprocess execution → rejects `-g --local`, `-g --harness generic`, `--profile unknown`, `--harness bad`, and unknown flags with exit `1`; executing `scripts/install.mjs` via a symlinked `.bin/agent-swarm` path runs CLI and exits `0`.
- TC-09: `policy-core.mjs` active-swarm guard → denies `node scripts/install.mjs`, `pwsh -c "node scripts/install.mjs -g -y"`, `npx github:d3nhatv0lam/agent-swarm`, `npx -y @d3nhatv0lam/agent-swarm`, and `npm exec -- github:d3nhatv0lam/agent-swarm` while `Status: ACTIVE`, while permitting `node --check scripts/install.mjs`, `git diff scripts/install.mjs`, and `node --test tests/install.test.mjs`.
- TC-10: `package.json`, `sync-adapters.test.mjs` snapshot & skills bridge parity → `package.json` `"bin.agent-swarm"` points to `./scripts/install.mjs`, `"files"` covers all 9 `BUNDLE_ITEMS`, `skills/{agent-swarm,plan-intake}/SKILL.md` document `--harness <current-harness> --clean-loose-skills -y` with zero banned model names, `tests/sync-adapters.test.mjs` passes 100%, and `check-plan.mjs` reports `READY` on this plan.

## Out of Scope

- Running `git push`, `npm publish`, or creating GitHub releases (strictly human-gated per Law #5).
- Modifying `docs/plans/2026-12-13-state-resume-archive.md`.
- Adding any external `npm` runtime dependency (wizard and installer use Node >= 22 built-ins only).

## Open Questions

None.
