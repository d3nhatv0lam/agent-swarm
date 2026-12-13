# Plan: Self-Hosting Bootstrap, Semantic Plan Self-Audit & Controlled `self-update.mjs`

> Status: READY. Validated via `node scripts/check-plan.mjs --plan docs/plans/2026-12-13-self-host-evolve.md --json` and cross-model `[plan-audit]` review.

## Objective

Enable `agent-swarm` to safely author and self-audit feature expansion plans, execute swarm runs on its own repository under an isolated referee bundle (`bundleRoot` outside `repoRoot`), and promote verified upgrades to a global or workspace plugin (`Node.js >= 22`, zero runtime dependencies, Git/GitHub as the single version and rollback source of truth):
1. **Self-Expansion & Semantic Plan Gates (`skills/plan-intake/SKILL.md`, `scripts/lib/plan.mjs`, `scripts/check-plan.mjs`, `scripts/lib/review.mjs`):** Teach `plan-intake` repo-driven expansion discovery plus a Phase-0 read-only cross-model `[plan-audit]` pass (`spec-reviewer` on `TIER_2_REVIEWER`, returning findings without writing `.swarm/reviews/spec.md`), while hardening `validateScopeLanes` in `analyzePlan` (used by both `check-plan.mjs` and `validatePlanFile`) to reject unknown `-agent`/`-reviewer` role typos, read-only role write assignments, `mustNotTouch` violations, Orchestrator state-file / `.swarm/reviews/*` lock breaches, duplicate lane owners, and unannotated default-`owns` expansions without changing the 7-key `check-plan.mjs --json` schema.
2. **Bootstrap Self-Host Isolation (`.gitignore`, `scripts/lib/policy-core.mjs`, `rules/AGENTS.md`, `agents/*.md`):** Ignore `.swarm/` and `.agents/plugins/agent-swarm/` in `.gitignore`, mechanically block `Status: ACTIVE` when `state.bundleRoot` equals or contains `state.repoRoot` (preventing an unclosable `isProtectedPath` self-lock), block `node ... self-update.mjs` execution while `Status: ACTIVE` without blocking `node --check` or read-only `git diff`, and clarify across rules/agents that only the active installed hook/plugin bundle (`bundleRoot`) is untouchable while target repository files (`repoRoot`) are editable within assigned `owns` lanes.
3. **Portable Bootstrap & Controlled Self-Update CLI (`scripts/self-update.mjs`, `README.md`):** Ship `node scripts/self-update.mjs [--target global|local]` for 1-second new-machine/OS-reinstall restore, post-`CLOSED` plugin promotion, and Git-based rollback (`git checkout <ref> && node scripts/self-update.mjs`), gated on `!ACTIVE`, realpath destination isolation, symlink-escape validation, valid JSON manifests, and green `node --test`, using Windows-safe retry atomic sibling staging + `.prev` rollback swap and `.installed-meta.json` provenance metadata.

## Acceptance Criteria

- [ ] `validateScopeLanes(lines, roles)` in `scripts/lib/plan.mjs` (wired into `scripts/check-plan.mjs` and `validatePlanFile` in `scripts/lib/review.mjs`) preserves the exact 7-key `check-plan.mjs --json` output (`plan`, `ready`, `missing`, `criteria`, `scopeFiles`, `openQuestions`, `suggestSingleAgent`) while rejecting (`ready: false`, exit `2`) duplicate lane owners, unknown role names ending in `-agent` or `-reviewer`, read-only roles owning non-verdict paths, `mustNotTouch` collisions, non-Orchestrator roles claiming Orchestrator state files, and unannotated outside-default-`owns` assignments (unless annotated with `(roles.json owns)` / `owns override`).
- [ ] `scripts/check-plan.mjs` rejects unknown CLI flags (e.g. `--unknown`) or missing `--plan`/`--repo` flag values with exit `1` while keeping all existing valid invocations unchanged.
- [ ] `node scripts/self-update.mjs [--repo <dir>] [--target <global|local>] [--dest <dir>] [--dry-run] [--skip-tests] [--json]` validates all 9 canonical `BUNDLE_ITEMS` (`plugin.json`, `hooks.json`, `models.json`, `agents`, `presets`, `rules`, `scripts`, `spec`, `skills`) and JSON manifests, and exits `2` with zero destination mutation if `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`, if `resolveRealPath(dest)` equals/contains `resolveRealPath(repoRoot)` or sits inside `repoRoot` anywhere other than `.agents/plugins/agent-swarm`, if any symlink inside `BUNDLE_ITEMS` is dangling or escapes `repoRoot`, or if `runTests` (`node --test`) fails (when neither `--skip-tests` nor `--dry-run` is set).
- [ ] `scripts/self-update.mjs` promotes strictly the 9 `BUNDLE_ITEMS` plus `.installed-meta.json` (`name`, `version`, `gitCommit`, `gitDirty`, `sourceRepo`, `target`, `installedAt`) via sibling `.stage.<pid>.<ts>` staging and `.prev.<pid>.<ts>` swap with transient Windows rename retries, automatic `.prev` restore on failure, guaranteed `.stage` cleanup, zero writes under `--dry-run`, exit `0` on success, and exit `1` on invalid CLI arguments.
- [ ] `scripts/lib/policy-core.mjs` denies setting `Status: ACTIVE` when `state.bundleRoot` equals or is an ancestor of `state.repoRoot` (`[SELF_HOST_ISOLATION_REQUIRED]`), and while `Status: ACTIVE` denies shell execution of `self-update.mjs` (direct or wrapped in `run-locked.mjs`) across `agy`, `claude`, and `codex` while still permitting `node --check scripts/self-update.mjs`, `git diff scripts/self-update.mjs`, and `node --test tests/self-update.test.mjs`.
- [ ] `.gitignore` ignores `.swarm/` and `.agents/plugins/agent-swarm/`; `skills/plan-intake/SKILL.md`, `rules/AGENTS.md`, `agents/orchestrator.md`, `agents/code-agent.md`, `agents/docs-agent.md`, `agents/spec-reviewer.md`, `spec/SWARM_SPEC.md`, `spec/TOOL_POLICY.md`, `README.md`, and `CHANGELOG.md` document self-expansion + Phase-0 read-only `[plan-audit]`, `bundleRoot` vs `repoRoot` self-hosting, 1-command new-machine bootstrap, and Git-checkout rollback with zero `BANNED_MODEL_NAMES` hits, no `'''` in `agents/*.md`, and intact `sync-adapters.mjs` snapshots.
- [ ] `npm test` passes with 100% of existing assertions untouched plus new tests in `tests/plan.test.mjs`, `tests/self-update.test.mjs`, `tests/policy-core.test.mjs`, and `tests/review.test.mjs` covering `TC-01` through `TC-10`.

## Scope / Lanes

- `.gitignore` — `code-agent`
- `scripts/lib/plan.mjs` — `code-agent`
- `scripts/check-plan.mjs` — `code-agent`
- `scripts/lib/review.mjs` — `code-agent`
- `scripts/lib/policy-core.mjs` — `code-agent`
- `scripts/self-update.mjs` — `code-agent`
- `skills/plan-intake/SKILL.md` — `code-agent`
- `rules/AGENTS.md` — `code-agent`
- `agents/orchestrator.md` — `code-agent`
- `agents/code-agent.md` — `code-agent`
- `agents/docs-agent.md` — `code-agent`
- `agents/spec-reviewer.md` — `code-agent`
- `tests/plan.test.mjs` — `test-agent`
- `tests/self-update.test.mjs` — `test-agent`
- `tests/policy-core.test.mjs` — `test-agent`
- `tests/review.test.mjs` — `test-agent`
- `spec/SWARM_SPEC.md` — `docs-agent` (roles.json owns: `["README.md", "CHANGELOG.md", "docs/**", "spec/**"]`)
- `spec/TOOL_POLICY.md` — `docs-agent` (roles.json owns: `["README.md", "CHANGELOG.md", "docs/**", "spec/**"]`)
- `README.md` — `docs-agent`
- `CHANGELOG.md` — `docs-agent`

## Contracts

- **`validateScopeLanes(lines, roles)` & `analyzePlan(text, { singleAgent, roles })` in `scripts/lib/plan.mjs`:**
  - Keeps existing separator parsing (`—`, `–`, `--`, `->` outside backticks) and `/__probe__` directory-glob probing (`matchesLaneGlob`).
  - Role lookup:
    - Sentinels (`READ_ONLY`, `readonly`, `none`, `n/a`, `-`) and shorthand non-canonical tokens not ending in `-agent` or `-reviewer` (e.g. `code`, `test`, `docs`) are skipped when absent from `roles`.
    - If `roleName` ends in `-agent` or `-reviewer` (or equals `orchestrator`) and `lookupRole(roles, roleName)` returns `null`, pushes `lane conflict: unknown role "${roleName}"`.
  - Path/lane checks for each expanded backticked path `p`:
    1. Duplicate claim across distinct roles → `lane conflict: "${p}" is assigned to multiple roles (<prev>, ${roleName})`.
    2. `ORCHESTRATOR_STATE_FILES` (`.swarm/shared_memory.md`, `.swarm/roles.json`, `.swarm/swarm.config.json`, `.swarm/state.json`) assigned to `roleName !== "orchestrator"` → `lane conflict: "${p}" is an Orchestrator-only state file (cannot assign to ${roleName})`.
    3. `.swarm/reviews` or `.swarm/reviews/**` assigned to any role other than its matching `REVIEW_ROLE_OWNERS` entry (`spec-reviewer` → `.swarm/reviews/spec.md`, `quality-reviewer` → `.swarm/reviews/quality.md`) → `lane conflict: review path "${p}" is locked to its matching reviewer role`.
    4. `role.readOnly === true` and `p` outside `role.owns` → `lane conflict: read-only role "${roleName}" cannot own "${p}"`.
    5. `p` matches `role.mustNotTouch` → `lane conflict: "${p}" matches mustNotTouch for ${roleName}`.
    6. `Array.isArray(role.owns)` and `p` outside `role.owns` without `OWNS_OVERRIDE_RE` (`roles.json` / `owns override` / `override owns`) on the bullet → `lane conflict: "${p}" is outside default owns for ${roleName} (annotate "(roles.json owns)" or reassign role)`.
  - Return shape of `analyzePlan` remains `{ ready, missing, criteria, scopeFiles, openQuestions, suggestSingleAgent }`.
- **CLI `scripts/check-plan.mjs`:**
  - `Usage: check-plan --plan <path> [--repo <root>] [--json]` — strict argument parser rejects unknown flags or missing `--plan`/`--repo` values with exit `1`; passes `roles: loadAgents(DEFAULT_AGENTS_DIR)` into `analyzePlan`; exit `0` (`READY`) | `2` (`PLAN_NOT_READY`) | `1` (usage / unreadable file).
- **CLI & API `scripts/self-update.mjs`:**
  - `export const BUNDLE_ITEMS = Object.freeze(["plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec", "skills"]);`
  - `export function resolveInstallDest({ repoRoot, target = "global", dest = null, homeDir = os.homedir() })` → returns `{ target: "global" | "local" | "custom", dest: string }` (throws `Error` if `target` is not `"global"` or `"local"` when `dest` is `null`).
    - `dest !== null` → `{ target: "custom", dest: path.resolve(dest) }`.
    - `target === "global"` → `{ target: "global", dest: path.join(homeDir, ".gemini", "config", "plugins", "agent-swarm") }`.
    - `target === "local"` → `{ target: "local", dest: path.join(path.resolve(repoRoot), ".agents", "plugins", "agent-swarm") }`.
  - `export function promoteBundle({ repoRoot, target = "global", dest = null, dryRun = false, skipTests = false, homeDir = os.homedir(), runTests = defaultRunTests })` → returns `{ ok, dryRun, target, repoRoot, dest, version, gitCommit, gitDirty, testsRan, items, error }`:
    - **Gate 1 — Destination realpath boundary (`exit 2`):** Resolves `repoReal = resolveRealPath(repoRoot)` and `destReal = resolveRealPath(resolvedDest)`; rejects if `destReal === repoReal`, `relativeTo(repoReal, destReal) !== null` (`dest` contains `repoRoot`), or `relativeTo(destReal, repoReal)` is non-null and its lowercase POSIX value is not `".agents/plugins/agent-swarm"`.
    - **Gate 2 — Active swarm lock (`exit 2`):** Reads `<repoRoot>/.swarm/SHARED_MEMORY.md`; rejects if `ACTIVE_LINE.test(memory)` is true.
    - **Gate 3 — Bundle & symlink integrity (`exit 2`):** Verifies all 9 `BUNDLE_ITEMS` exist under `repoRoot`, recursively checks `lstatSync` so no symlink/junction inside `BUNDLE_ITEMS` is dangling or resolves outside `repoReal`, and parses `plugin.json` (must be plain object with non-empty string `name` and `version`), `hooks.json` (plain object), and `models.json` (plain object).
    - **Gate 4 — Test verification (`exit 2`):** Default `runTests(repoRoot)` runs `spawnSync(process.execPath, ["--test"], { cwd: repoRoot })` returning `{ ok: status === 0, status, output }`. Skipped when `dryRun || skipTests`; if `!ok`, aborts with `ok: false` (`exit 2`) before touching `dest`.
    - **Promotion & provenance (`!dryRun`):** Collects git provenance (`gitCommit`: 40-hex `git rev-parse HEAD` or `null` if non-git; `gitDirty`: `Boolean(git status --porcelain)` or `false` if non-git). Copies the 9 `BUNDLE_ITEMS` + writes `.installed-meta.json` (`{ name, version, gitCommit, gitDirty, sourceRepo: repoReal, target, installedAt }`) into `<dest>.stage.<pid>.<ts>`. Swaps existing `<dest>` → `<dest>.prev.<pid>.<ts>` and `<dest>.stage...` → `<dest>` (up to 3 short retries on Windows `EPERM`/`EBUSY`/`EACCES`), restores `.prev` if stage→dest fails, removes `.prev` with `rmSync(..., { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })`, and always cleans any remaining `.stage` in `finally`. `items` is `[...BUNDLE_ITEMS]` (length `9`).
  - `export function runCli(argv = process.argv.slice(2), { stdout, stderr, homeDir, runTests } = {})`: exit `0` (`ok: true`) | `2` (`ok: false` gate/test failure) | `1` (unknown flag, missing value for `--repo`/`--target`/`--dest`, invalid `--target`, or inaccessible `--repo` directory).
- **Policy & Prompt Contracts:**
  - `scripts/lib/policy-core.mjs`:
    1. In `validateActivation` / `checkSharedMemoryGate`, when `state.bundleRoot` is set and `relativeTo(resolveRealPath(state.repoRoot), resolveRealPath(state.bundleRoot)) !== null`, deny transition to `Status: ACTIVE` with `"[SELF_HOST_ISOLATION_REQUIRED] Cannot set Status: ACTIVE when active hook bundleRoot contains repoRoot; install an isolated bundle via scripts/self-update.mjs first."`.
    2. While `state.active`, inspect `expandShellSegments(cmd)` for every command and deny actual `self-update.mjs` execution (`node ... self-update.mjs` excluding `--check`/`-c`/`--test`, or direct `./scripts/self-update.mjs`) with `"[Law #2] Bundle self-update is blocked while a swarm run is ACTIVE."`.
  - `skills/plan-intake/SKILL.md`: uses only `spec/PLAN.template.md` and `node <bundle>/scripts/check-plan.mjs` (never bare `scripts/check-plan.mjs` or `<bundle>/spec/...`, preserving `sync-adapters.test.mjs` snapshots); adds Expansion Discovery Mode and optional Phase-0 read-only `spec-reviewer` `[plan-audit]` dispatch (never writing `.swarm/reviews/spec.md` in Phase 0).
  - `agents/spec-reviewer.md`: keeps YAML frontmatter, 3-entry `commandAllowlist`, and H1 line verbatim (no `'''` anywhere); documents Phase-0 `[plan-audit]` return format alongside Phase-2.5 `.swarm/reviews/spec.md`.
  - `rules/AGENTS.md`, `agents/code-agent.md`, `agents/docs-agent.md`, `agents/orchestrator.md`: state explicitly that the active installed hook/plugin bundle (`bundleRoot`) is read-only while target repository files (`repoRoot`) are editable within assigned `owns` lanes.

## Test Matrix

- TC-01: `check-plan.mjs` preserves the exact 7-key `--json` schema and exit codes (`0` / `2` / `1`), and exits `1` on unknown flags (`--bogus`) or missing flag values (`--repo`).
- TC-02: `analyzePlan` / `check-plan.mjs` and `validatePlanFile` reject (`ready: false`, exit `2`) `Scope / Lanes` assignments with unknown role `coder-agent`, `read-only` role `security-agent` owning `src/app.mjs`, `code-agent` owning `tests/foo.test.mjs` or `README.md` (`mustNotTouch`), `code-agent` owning `.swarm/roles.json` or `.swarm/reviews/spec.md`, duplicate lane owners, and `docs-agent` owning `spec/SWARM_SPEC.md` without `(roles.json owns)`.
- TC-03: `analyzePlan` / `check-plan.mjs` accepts `docs-agent` owning `spec/SWARM_SPEC.md` when annotated with `(roles.json owns)` and passes `docs/plans/2026-12-13-self-host-evolve.md` with `ready: true` and `missing: []` (dogfood).
- TC-04: `self-update.mjs --dest <tmpDir> --skip-tests --json` copies strictly the 9 `BUNDLE_ITEMS` plus `.installed-meta.json` (`items.length === 9`, excluding `.git`, `.swarm`, `tests`, `pilot-task`, `docs`), records `version`, 40-hex `gitCommit` (or `null` in a non-git temp copy), and `gitDirty`, and replaces an existing destination cleanly on re-run with zero leftover `.stage.*` or `.prev.*` directories.
- TC-05: `self-update.mjs --dest <tmpDir> --dry-run --json` exits `0` (`dryRun: true`, `testsRan: false`) without creating or modifying `<tmpDir>`.
- TC-06: `self-update.mjs` exits `2` without mutating destination when `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`, when `--dest` (or a junction/symlink `--dest`) resolves to `repoRoot`, an ancestor of `repoRoot`, or `<repoRoot>/scripts`, when `plugin.json` is missing/malformed, when a symlink inside `BUNDLE_ITEMS` escapes `repoRoot` (skipping cleanly if Windows symlink privileges are unavailable), or when `runTests` returns `{ ok: false, status: 1 }`.
- TC-07: `resolveInstallDest` and `self-update.mjs` CLI resolve `--target global` (with injected `homeDir`) to `<homeDir>/.gemini/config/plugins/agent-swarm` and `--target local` to `<repoRoot>/.agents/plugins/agent-swarm`, and exit `1` on unknown flags or invalid `--target`.
- TC-08: `policy-core` denies setting `Status: ACTIVE` in `.swarm/SHARED_MEMORY.md` when `state.bundleRoot` equals `state.repoRoot` (`[SELF_HOST_ISOLATION_REQUIRED]`), and permits `Status: ACTIVE` when `state.bundleRoot` is `<repoRoot>/.agents/plugins/agent-swarm` or an external global plugin path.
- TC-09: While `Status: ACTIVE`, `policy-core` denies `node scripts/self-update.mjs` and `node scripts/run-locked.mjs -- node scripts/self-update.mjs` across `agy`, `claude`, and `codex`, while allowing `node --check scripts/self-update.mjs`, `git diff scripts/self-update.mjs`, `node --test tests/self-update.test.mjs`, and `node scripts/self-update.mjs` when `Status: CLOSED`.
- TC-10: Updated `rules/AGENTS.md`, `agents/*.md`, `skills/plan-intake/SKILL.md`, and `spec/*.md` pass all `models.test.mjs` (`BANNED_MODEL_NAMES` & reviewer 3-entry `commandAllowlist`) and `sync-adapters.test.mjs` (`claude`, `codex`, `generic`) snapshot and idempotency tests.

## Out of Scope

- Unattended recursive self-modification loops without human approval at plan activation and bundle promotion, or automated `git push` / release publishing (Law #5 remains enforced 24/7).
- Direct mutation of `~/.gemini/config/config.json` or restricted Antigravity Language Server plugin state RPCs.
- `.swarm/state.json` checkpoint/resume and `archive-run.mjs` (tracked in `docs/plans/2026-12-13-state-resume-archive.md` to be patched for lane annotations and executed as the first self-hosted dogfood run once this plan lands).

## Open Questions

None.
