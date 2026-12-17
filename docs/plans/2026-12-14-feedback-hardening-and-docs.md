# Plan: Cross-Harness Subagent Identity, Shell & Lockfile Hardening, Worktree/Spine Lanes & Two-Stage Plan Gate

> Status: READY. Validated via `node <bundle>/scripts/check-plan.mjs --plan docs/plans/2026-12-14-feedback-hardening-and-docs.md --json`.

## Objective

Resolve all 6 real-world user feedback items across policy enforcement, cross-harness subagent identity, multi-coder shared-file/worktree workflows, plan auditing, and multi-harness documentation:
1. **Quote-Aware Shell Write Detection (`#5`):** Prevent false-positive denials on `>` and short file verbs inside quoted strings (`rg "a => b"`, `git log --grep="->"`, `rg "copy sc"`) and `2>&1` fd-duplication while decoding `pwsh -EncodedCommand` and still blocking inline runtime file-write APIs (`writeFileSync`, `WriteAllText`, `write_text`).
2. **Dependency & Lockfile Mutation Protection (`#6`):** Block dependency/lockfile-mutating package commands (`npm install/add`, `pnpm/yarn/bun/cargo/dotnet/pip/uv/poetry/go` mutating installs) by default during `Status: ACTIVE` runs while allowing frozen-lockfile commands (`npm ci`, `--frozen-lockfile`, `--immutable`) and explicit opt-ins (`dependencies.allowInstall: true` or explicit manifest + lockfile `owns` globs excluding bare `**`).
3. **Unified Cross-Harness Subagent Identity (`#4`):** Eliminate Antigravity's async `invoke_subagent` registration race via host-managed `PostToolUse(invoke_subagent)` session binding (`.swarm/.hook-sessions.json`) + `conversationId !== rootConversationId` subagent locking, and eliminate Claude Code / Codex shared-`session_id` / missing-`agent_id` collisions via `agent_type`, `subagents/agent-*.jsonl` transcript ID extraction, `roles.<role>` lookup, unmapped-subagent `readOnly` locking, and `"defaultMainRole": "orchestrator"`.
4. **Shared Files (`Spine-First`) + Optional Isolated `git worktree` Escape Hatch (`#1`):** Detect bidirectional glob overlaps and parallel `code-agent` sub-lane conflicts (`(lane: <id>)` / `code-agent#<id>`) in `check-plan.mjs`, permit overlapping `code-agent` sub-lanes only when annotated with `(worktree)` / `(workspace: branch)`, add pure-`fs` linked-worktree `.swarm` state resolution (`state.mjs`) plus zero-dependency `scripts/worktree.mjs` (`create`, `list`, `cleanup`), and codify `Phase 1A (Sequential Spine) -> Phase 1B (Disjoint Leaves)` + `[escalate] NEED_SPINE_EDIT`.
5. **Two-Stage Plan Gate (`#2`) & Multi-Harness `models.json` Clarity (`#3`):** Preserve `<10ms` deterministic 7-key `--json` in `check-plan.mjs` while printing clear `STRUCTURAL_GATE_PASSED` guidance and adding `--fingerprint` (`sha256` over normalized plan content), promote Phase-0 `spec-reviewer` `[plan-audit]` to default for multi-agent plans (`!suggestSingleAgent`) with optional mechanical hook gating (`plan.requireAudit: true` -> `.swarm/reviews/plan.md`), and document `models.json` per-harness routing (`claude`, `codex`, `agy`, `byok`) + `.swarm/swarm.config.json` overrides in `README.md`.

## Acceptance Criteria

- [ ] `scripts/lib/shell.mjs` strips single- and double-quoted string contents (`stripQuotedStrings`) and safe fd-duplications (`2>&1`, `1>&2`) alongside `SAFE_DEVNULL` before evaluating `UNQUOTED_SHELL_WRITE_OP` (`>` redirections and shell file verbs), decodes UTF-16LE base64 `pwsh -EncodedCommand` / `-ec` payloads in `splitShellSegments`, and evaluates `INLINE_CODE_WRITE_OP` (`writeFileSync`, `WriteAllText`, `write_text`, etc.) so `rg "a => b" src/` and `npm test 2>&1` pass for `readOnly` roles while real shell redirects and `node -e "fs.writeFileSync(...)"` remain denied.
- [ ] `scripts/lib/policy-core.mjs` blocks dependency/lockfile-mutating commands across Node, .NET, Rust, Python, and Go while `Status: ACTIVE` (including inside `run-locked.mjs -- <cmd>` and nested shell wrappers), allows frozen/non-mutating installs (`npm ci`, `--frozen-lockfile`, `--immutable`, `--dry-run`, `--no-save --package-lock=false`), and unlocks mutating installs only for non-`readOnly` roles when `.swarm/swarm.config.json` sets `dependencies.allowInstall: true` or `roleEntry.owns` explicitly names both manifest and lockfile globs (rejecting catch-all `**` / `*` and `mustNotTouch` hits).
- [ ] Antigravity `hooks.json` + `scripts/lib/run-hook.mjs` register a `PostToolUse` handler on `invoke_subagent` that atomically records `<childConversationId> -> { role: TypeName, parentId }` in `.swarm/.hook-sessions.json` (protected as read-only against all agent file/shell tools in `lanes.mjs` & `policy-core.mjs`), and `normalize("agy", ...)` sets `isSubagent: conversationId !== rootConversationId` so unmapped subagents (`research`, `self`, `browser`) cannot bypass repo write restrictions while `Status: ACTIVE`.
- [ ] `normalize("claude" | "codex", ...)` extracts `agentId` (`agent_id` / `subagent_id` or `.../subagents/(agent-[A-Za-z0-9_-]+).jsonl` from `transcript_path`) and `agentType` (`agent_type` / `subagent_type`), synthesizes `${rootSessionId}#role:${agentType}` when `agentId` is absent on a subagent turn so it never collides with `rootSessionId` or deadlocks `E15`, and `resolveRole` resolves `.hook-sessions.json` / `roles.sessions[sessionId]` -> canonical `agentType` + `roles.roles[agentType]` -> unmapped `isSubagent` (`readOnly: true` while `ACTIVE`) -> `SWARM_ROLE` -> `roles.defaultMainRole` -> `null`, with `hook-selftest.mjs` preserving `agent_type` and sanitized `subagents/agent-<ID>.jsonl` markers.
- [ ] `scripts/lib/plan.mjs` (`validateScopeLanes`) detects bidirectional glob overlaps (`globsOverlap`) and parallel sub-lane conflicts (`code-agent (lane: <id>)` / `code-agent#<id>`), rejecting overlapping paths across roles or parallel `code-agent` sub-lanes unless overlapping `code-agent` sub-lanes explicitly annotate `(worktree)` / `(isolated worktree)` / `(workspace: branch)` (without relaxing `mustNotTouch`, `readOnly`, state, or review verdict locks).
- [ ] `scripts/lib/state.mjs` resolves linked `git worktree` `.git` pointer files in pure `fs` (`<0.5ms`, zero subprocess spawn) so hooks inside `.swarm/worktrees/<lane>` load shared `.swarm/` state from the main repository while enforcing lane paths relative to the worktree root, and zero-dependency `scripts/worktree.mjs` supports `create --lane <id> [--base <sha>] [--repo <dir>] [--json]`, `list [--repo <dir>] [--json]`, and `cleanup --lane <id> [--force] [--repo <dir>] [--json]`.
- [ ] `scripts/check-plan.mjs` preserves the exact 7-key `--json` contract (`criteria`, `missing`, `openQuestions`, `plan`, `ready`, `scopeFiles`, `suggestSingleAgent`), prints `STRUCTURAL_GATE_PASSED` guidance on human stdout when `ready && !suggestSingleAgent`, supports `--fingerprint` (`sha256:<64-hex>` of LF-normalized plan text), and `policy-core.mjs` + `lanes.mjs` allow `spec-reviewer` (and only `spec-reviewer`) to write `.swarm/reviews/plan.md` while enforcing `Verdict: PASS` + matching `Reviewed-Plan: sha256:<hex>` on `Status: ACTIVE` whenever `config.plan.requireAudit === true` and `!suggestSingleAgent`.
- [ ] `README.md`, `CHANGELOG.md`, `spec/{SWARM_SPEC,TOOL_POLICY,HARNESS_MATRIX}.md`, `rules/AGENTS.md`, `agents/{orchestrator,code-agent,spec-reviewer}.md`, and `skills/{plan-intake,agent-swarm}/SKILL.md` document `0-Worktree` + `run-locked` vs `Spine-First` (`Phase 1A -> Phase 1B` + `[escalate] NEED_SPINE_EDIT` + optional `(worktree)` merge before Phase 2), the Two-Stage Plan Gate (`check-plan.mjs` + default Phase-0 `[plan-audit]` + optional `plan.requireAudit: true`), and `models.json` multi-harness routing + `.swarm/swarm.config.json` overrides (with zero hardcoded model names in `skills/*/SKILL.md`), and `npm test` passes 100%.

## Scope / Lanes

- `hooks.json` — code-agent
- `scripts/check-plan.mjs` — code-agent
- `scripts/worktree.mjs` — code-agent
- `scripts/hook-selftest.mjs` — code-agent
- `scripts/lib/shell.mjs` — code-agent
- `scripts/lib/lanes.mjs` — code-agent
- `scripts/lib/normalize.mjs` — code-agent
- `scripts/lib/state.mjs` — code-agent
- `scripts/lib/run-hook.mjs` — code-agent
- `scripts/lib/plan.mjs` — code-agent
- `scripts/lib/review.mjs` — code-agent
- `scripts/lib/policy-core.mjs` — code-agent
- `rules/AGENTS.md` — code-agent
- `agents/orchestrator.md` — code-agent
- `agents/code-agent.md` — code-agent
- `agents/spec-reviewer.md` — code-agent
- `skills/plan-intake/SKILL.md` — code-agent
- `skills/agent-swarm/SKILL.md` — code-agent
- `tests/policy-core.test.mjs` — test-agent
- `tests/normalize.test.mjs` — test-agent
- `tests/state.test.mjs` — test-agent
- `tests/plan.test.mjs` — test-agent
- `tests/hooks.test.mjs` — test-agent
- `tests/doc-contracts.test.mjs` — test-agent
- `tests/hook-selftest.test.mjs` — test-agent
- `tests/worktree.test.mjs` — test-agent
- `tests/fixtures/claude/doc-sourced-contracts.json` — test-agent
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent
- `spec/SWARM_SPEC.md` — docs-agent (roles.json owns)
- `spec/TOOL_POLICY.md` — docs-agent (roles.json owns)
- `spec/HARNESS_MATRIX.md` — docs-agent (roles.json owns)

## Contracts

1. **Quote-Aware Shell Write Contract (`scripts/lib/shell.mjs`):**
   - `export function stripQuotedStrings(segment)`: replaces interior characters of `'...'` (honoring `''` escapes) and `"..."` (honoring `\"` and `\\` escapes) with empty quotes `''` / `""`.
   - `splitShellSegments(command)`: decodes `pwsh` / `powershell` `-EncodedCommand` / `-ec` UTF-16LE base64 token into plain command text before splitting inner segments.
   - `hasShellWrite(segment)`:
     - Cleans `SAFE_DEVNULL` (`/[12&*]?>\s*(?:\/dev\/null|\$null|nul)\b/gi`) and `SAFE_FD_DUP` (`/\b[12]?>&[12]\b/g`).
     - Evaluates `UNQUOTED_SHELL_WRITE_OP` strictly against `stripQuotedStrings(cleaned)`.
     - Evaluates `INLINE_CODE_WRITE_OP` (`WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText|writeFileSync|appendFileSync|copyFileSync|renameSync|rmSync|symlinkSync|unlinkSync|createWriteStream|\bfs\.promises\.(?:writeFile|appendFile|rm|unlink|rename|copyFile)\b|\bshutil\.(?:rmtree|move|copy)\b|\bos\.(?:remove|unlink|rename|replace)\b|\.write_(?:text|bytes)\s*\(`) against `cleaned`.

2. **Dependency & Lockfile Mutation Guard Contract (`scripts/lib/policy-core.mjs`):**
   - `export function findDependencyMutation(commands)`: returns `{ segment, ecosystem } | null` across `allShellSegments` (`ecosystem` in `"node" | "dotnet" | "rust" | "python" | "go"`).
   - Frozen / non-mutating exemptions:
     - `node`: `npm ci`, `npm install` with `--dry-run` or (`--no-save` + `--package-lock=false`/`--no-package-lock`), `pnpm (install|i)` with `--frozen-lockfile` or `--dry-run`, `yarn install` with `--immutable` or `--frozen-lockfile`, `bun (install|i)` with `--frozen-lockfile` or `--dry-run`.
     - `dotnet`: `dotnet restore --locked-mode`; `rust`: `cargo fetch` / `--locked`; `python`: `uv sync --frozen`, `poetry install --no-update`, `pip install --dry-run`.
   - Authorization check while `state.active === true`:
     - Denied with `[Law #1]` unless caller is not `readOnly` **and** either `state.config?.dependencies?.allowInstall === true` or `roleEntry?.owns` explicitly declares non-catch-all (`!== "*"` and `!== "**"`) manifest + lockfile patterns matching the ecosystem (`node`: `package.json` + one of `package-lock.json`/`pnpm-lock.yaml`/`yarn.lock`/`bun.lock`/`bun.lockb`; `rust`: `Cargo.toml` + `Cargo.lock`; `go`: `go.mod` + `go.sum`; `python`: `pyproject.toml`/`requirements*.txt` + lockfile; `dotnet`: `*.csproj`/`Directory.Packages.props`) without hitting `roleEntry.mustNotTouch`.

3. **Unified Cross-Harness Subagent Identity Contract (`normalize.mjs`, `state.mjs`, `run-hook.mjs`, `lanes.mjs`, `policy-core.mjs`, `hooks.json`):**
   - Normalized `ctx` adds `{ agentId: string | null, agentType: string | null, isSubagent: boolean }`:
     - `agy`: `agentId = conversationId !== rootConversationId ? conversationId : null`, `agentType = null`, `isSubagent = Boolean(conversationId && rootConversationId && conversationId !== rootConversationId)`.
     - `claude` / `codex`: `agentId = str(p?.agent_id) ?? str(p?.subagent_id) ?? matchSubagentTranscript(p?.transcript_path)`, `agentType = normalizeRoleName(p?.agent_type ?? p?.subagent_type)`, `isSubagent = Boolean(agentId || (agentType && agentType !== "orchestrator"))`, `sessionId = agentId ?? (isSubagent && rootSessionId ? `${rootSessionId}#role:${agentType}` : str(p?.session_id))`.
   - `hooks.json` adds `PostToolUse` matcher `"invoke_subagent"` calling `node ./scripts/hook-agy.mjs`; `run-hook.mjs` handles `agy` `PostToolUse` on `invoke_subagent` by parsing `TypeName` and child `conversationId` from `payload.result` and atomically updating `<swarmDir>/.hook-sessions.json` (`{ sessions: { [childId]: { role: TypeName, parentId, ts } } }`), always returning empty stdout `PASS`.
   - `.swarm/.hook-sessions.json` is protected in `lanes.mjs` (`HOOK_MANAGED_STATE_FILES`) so **every** role (including `orchestrator`) is denied from editing or shell-writing `.swarm/.hook-sessions.json` 24/7.
   - `resolveRole(state, sessionId, { agentType = null, isSubagent = false } = {})` precedence:
     1. Host-verified `state.hookSessions?.[sessionId]` (merged with `state.roles?.sessions?.[sessionId]` & `state.roles?.roles?.[role]`, locking `role` to the host-bound `TypeName` so `roles.json` cannot forge a writer UUID into a reviewer!).
     2. `state.roles?.sessions?.[sessionId]`.
     3. Canonical `agentType` (when `agentType` exists in `state.roleDefaults` or `state.roles?.roles`): merges `roleDefaults[agentType]` + `roles.roles[agentType]` (inheriting single-instance `owns` from `roles.sessions` if `roles.roles[agentType]` is absent).
     4. Unmapped subagent guard: if `isSubagent === true` and `state.active === true`, returns `{ role: agentType ?? "unregistered-subagent", readOnly: true, owns: [] }` (blocks unmapped subagents like `general-purpose`, `research`, `self` from mutating repo files while `ACTIVE`).
     5. `state.envRole` (`SWARM_ROLE`, Mode B).
     6. `state.roles?.defaultMainRole` (when set, e.g. `"orchestrator"`, locks unregistered root session calls to `.swarm/**`).
     7. `null` (`D6` unregistered human session).

4. **Glob Overlap, Sub-Lanes, Linked Worktree State & `scripts/worktree.mjs` Contract (`plan.mjs`, `state.mjs`, `worktree.mjs`):**
   - `validateScopeLanes(lines, roles)` parses optional sub-lane tags (`code-agent#auth`, `code-agent (lane: auth)`, `code-agent (lane auth)`) into `{ roleName: "code-agent", ownerKey: "code-agent#auth" }` and detects `(worktree)` / `(isolated worktree)` / `(workspace: branch)` annotations.
   - `export function globsOverlap(a, b)` checks concrete-prefix and `matchesLaneGlob` containment in both directions; overlapping claims across different `ownerKey`s fail unless both roles are `code-agent`, `ownerKeyA !== ownerKeyB`, and at least one claim carries `hasWorktree`.
   - `export function resolveSwarmDir(repoRoot)` in `scripts/lib/state.mjs`: if `<repoRoot>/.swarm` contains `SHARED_MEMORY.md`, `roles.json`, `swarm.config.json`, or `.hook-sessions.json`, uses `<repoRoot>/.swarm`; else inspects `<repoRoot>/.git` file (`gitdir: <common>/worktrees/<name>`) via pure `fs` and uses `<mainRepoRoot>/.swarm` when present, keeping `state.repoRoot = repoRoot`.
   - `scripts/worktree.mjs` exports `createWorktree`, `listWorktrees`, `cleanupWorktree`, and `runWorktreeCli`: manages `<mainRepoRoot>/.swarm/worktrees/<lane>` on branch `swarm/<lane>` from `--base <sha>` (default `Base Commit` in `.swarm/SHARED_MEMORY.md`, else `HEAD`), validating `<lane>` against `/^[a-z0-9][a-z0-9_-]{0,39}$/i` and containment inside `.swarm/worktrees/`.

5. **Two-Stage Plan Gate & Optional `.swarm/reviews/plan.md` Hook Gate (`check-plan.mjs`, `review.mjs`, `lanes.mjs`, `policy-core.mjs`):**
   - `export function computePlanFingerprint(planText)` in `scripts/lib/plan.mjs`: returns `sha256:<64-hex>` over UTF-8 LF-normalized (`\r\n? -> \n`) plan text.
   - `scripts/check-plan.mjs`:
     - `--json` preserves exact 7 keys (`criteria`, `missing`, `openQuestions`, `plan`, `ready`, `scopeFiles`, `suggestSingleAgent`).
     - `--plan <path> --fingerprint` prints `sha256:<64-hex>\n` (`exit 0`; `--fingerprint` combined with `--json` is rejected with `exit 1` or kept mutually exclusive so `--json` always stays 7 keys).
     - Default text stdout when `ready && !suggestSingleAgent` appends: `STRUCTURAL_GATE_PASSED: format and lane boundaries verified; run Phase-0 semantic [plan-audit] via spec-reviewer before setting Status: ACTIVE.`
   - `REVIEW_ROLE_OWNERS` in `lanes.mjs` adds `".swarm/reviews/plan.md": "spec-reviewer"` (writable only by `spec-reviewer` via native file tools, shell writes and symlinks/hardlinks rejected).
   - `validateActivation` in `policy-core.mjs`: when `state.config?.plan?.requireAudit === true` and `!planCheck.result.suggestSingleAgent`, verifies `.swarm/reviews/plan.md` exists (no symlink/hardlink), has `Verdict: PASS`, and `Reviewed-Plan: sha256:<64-hex>` equals `computePlanFingerprint(planText)` (else denies activation with `[PLAN_AUDIT_REQUIRED]`).

## Test Matrix

- TC-01: Quote-aware `hasShellWrite` & fd-duplication (`scripts/lib/shell.mjs` & `policy-core.mjs`) → `rg "a => b" src/`, `rg "x > 0"`, `git log --grep="feat -> fix"`, `rg "copy remove sc ci"`, `node --test --test-name-pattern="A > B"`, and `node scripts/run-locked.mjs -- npm test 2>&1` pass for `readOnly` roles (`fast-executor`, `security-agent`, `spec-reviewer`).
- TC-02: Real shell redirections, `-EncodedCommand`, and inline code writes → `echo "a > b" > out.txt`, `rg foo >> .swarm/reviews/spec.md`, `sh -c "echo x > .claude/settings.json"`, UTF-16LE base64 `pwsh -EncodedCommand` redirecting to a file, and `node -e "require('fs').writeFileSync('hooks.json','')"` are all denied.
- TC-03: Dependency & lockfile mutation block (`#6`) → while `ACTIVE`, `code-agent` (`owns: ["src/**"]`), `test-agent`, and `owns: ["**"]` catch-all are denied on `node scripts/run-locked.mjs -- npm install`, `npm i lodash`, `pnpm add zod`, `yarn add react`, `bun add hono`, `cargo add serde`, `dotnet add package X`, `uv add httpx`, `pip install requests`, and `go get example.com/pkg`.
- TC-04: Frozen-lockfile installs & explicit manifest+lockfile opt-in → `node scripts/run-locked.mjs -- npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`, `bun install --frozen-lockfile`, `npm install --dry-run` pass; `code-agent` with `owns: ["package.json", "package-lock.json", "src/**"]` or `config.dependencies.allowInstall: true` passes `node scripts/run-locked.mjs -- npm install` (while `readOnly` roles remain denied even when `allowInstall: true`).
- TC-05: Antigravity `PostToolUse(invoke_subagent)` auto-binding & `isSubagent` protection → `decide` / `run-hook` on `agy` `PostToolUse` for `invoke_subagent(TypeName="code-agent" | "spec-reviewer")` writes `.swarm/.hook-sessions.json`; subsequent worker tool calls immediately enforce `roles.roles["code-agent"].owns` and allow `spec-reviewer` to write `.swarm/reviews/spec.md` without manual `roles.json` UUID edits; agent edits/shell writes to `.swarm/.hook-sessions.json` are denied 24/7; unmapped `agy` subagent (`conversationId !== rootConversationId`, e.g. `research`) is blocked from writing repo files while `ACTIVE`.
- TC-06: Claude Code / Codex `agent_type` & `transcript_path` without `agent_id` + `defaultMainRole` → Claude payload with shared `session_id` and `agent_type: "code-agent"` passes inside `roles.roles["code-agent"].owns` (`src/app.js`) and denies `tests/app.test.js`; `agent_type: "spec-reviewer"` (no `agent_id`, shared `session_id`) writes `.swarm/reviews/spec.md` and `.swarm/reviews/plan.md` without `E15` deadlock; `transcript_path: ".../subagents/agent-xyz.jsonl"` extracts `sessionId: "agent-xyz"`; `agent_type: "general-purpose"` is denied repo writes while `ACTIVE`; `defaultMainRole: "orchestrator"` restricts unmarked root-session writes to `.swarm/**`.
- TC-07: `validateScopeLanes` bidirectional glob overlap, parallel sub-lanes & `(worktree)` escape hatch → rejects `src/**` (`code-agent`) + `src/guide.md` (`docs-agent`), rejects `src/shared.mjs` claimed by both `code-agent (lane: auth)` and `code-agent (lane: billing)`, accepts overlapping `code-agent (lane: auth, worktree)` + `code-agent (lane: billing, worktree)`, and still rejects `tests/a.test.mjs — code-agent (worktree)`.
- TC-08: Linked `git worktree` state resolution & `scripts/worktree.mjs` lifecycle → creating a worktree via `scripts/worktree.mjs create --lane auth` creates `.swarm/worktrees/auth` at `Base Commit`; `loadState` inside `.swarm/worktrees/auth` resolves main `.swarm/SHARED_MEMORY.md` (`active: true`) and enforces `owns`/`mustNotTouch` against worktree-relative paths; `list` and `cleanup --lane auth` remove the worktree cleanly.
- TC-09: Two-Stage Plan Gate (`check-plan.mjs --fingerprint` & `plan.requireAudit: true`) → `check-plan.mjs --json` keeps exact 7 keys; human stdout prints `STRUCTURAL_GATE_PASSED` on multi-agent plans; `--fingerprint` outputs deterministic LF-normalized `sha256:<64-hex>`; when `config.plan.requireAudit === true`, setting `Status: ACTIVE` is denied (`[PLAN_AUDIT_REQUIRED]`) until `spec-reviewer` writes `.swarm/reviews/plan.md` with `Verdict: PASS` and matching `Reviewed-Plan: sha256:<hex>` (and denied if plan text changes afterward, while `suggestSingleAgent` plans remain exempt).
- TC-10: Documentation, skill portability & regression suite → `skills/{plan-intake,agent-swarm}/SKILL.md` contain zero hardcoded model names, `README.md` documents `Spine-First` / `(worktree)`, Two-Stage Plan Gate, and `models.json` per-harness mapping, all existing plans in `docs/plans/*.md` + this plan pass `check-plan.mjs`, and `npm test` passes 100%.

## Out of Scope

- Running `git push`, `npm publish`, or creating GitHub releases (strictly human-gated per Law #5).
- Modifying `docs/plans/2026-12-13-state-resume-archive.md`.
- Adding external `npm` runtime dependencies (all parsers, hashes, and worktree helpers use Node.js `>= 22` built-ins and `git` CLI only).

## Open Questions

None.
