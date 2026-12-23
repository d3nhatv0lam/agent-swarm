# Plan: agent-swarm v2 — Multi-Harness Hardening

> Status: **COMPLETE (Antigravity) — Claude Code / Codex live pilots DEFERRED** (user has no Claude access, 2026-12-09). Source: `/grill-me` session 2026-12-06 (13 decisions).
> Baseline: v1 kit copied from `demo-app/docs/plans/swarm-starter-kit/` (commit `chore: import v1 kit`).

## 1. Objective & Acceptance Criteria

Turn the v1 kit into a language-agnostic, multi-harness (Antigravity · Claude Code · Codex CLI) swarm bundle whose safety claims match what each host actually enforces.

Done when:
- [x] No hook ever returns an auto-approve decision; pass-through defers to host permissions.
- [x] Swarm rules (lanes, single-flight, bundle protection, test-skip block) apply only while `.swarm/SHARED_MEMORY.md` is `ACTIVE`; Law #5 (push/publish/deploy) is always on.
- [x] One `policy-core` drives 3 hook adapters (agy / claude / codex) with fixtures captured from real payloads.
- [x] Single-flight is held by a PID-based `run-locked` wrapper, works across harnesses, survives crashes.
- [x] Ecosystem behaviour comes from `presets/*.json` (dotnet, node, python, rust, go, jvm), overridable via `.swarm/swarm.config.json`.
- [x] Read-only roles get a command allowlist; write roles are confined to `owns` globs; both via `.swarm/roles.json` or `SWARM_ROLE`.
- [x] Models live in `models.json` (tier × harness); no model names hardcoded in agents/spec.
- [x] `node --test` green on Node 22+ (Windows + POSIX paths); zero runtime dependencies.
- [~] Pilot passes on Antigravity (Mode A, Node + .NET) — see `docs/plans/pilot-results.md`. Claude Code pilot DEFERRED (no access).
- [x] Docs state the real guarantee level per harness (hard vs best-effort).

## 2. Architectural Decisions (from grill-me)

| # | Decision |
|---|---|
| D1 | **Spawning (Antigravity), revised after probe:** hooks do NOT fire in `/swarm` workers, so the default **enforced mode** spawns every role via `invoke_subagent(TypeName)` (hooks + `agents/*.md` allowlists apply; coordination via `.swarm/inbox.md`; model choice limited to `pro/flash/inherit`). `/swarm` stays as optional **trusted mode** (Swarm UI, per-worker model pin) protected only by `run-locked` and the Orchestrator `git diff` audit; docs must say so. |
| D2 | **Pass-through = empty stdout** (revised after probe: Antigravity treats `{}` as **deny** with empty reason). Parse errors also → empty stdout. Never emit `allow`. |
| D3 | **Activation gate:** swarm rules active only when `.swarm/SHARED_MEMORY.md` exists with `Status: ACTIVE`; Orchestrator sets `CLOSED` at the end. Law #5 always on. |
| D4 | **Single-flight via wrapper** `scripts/run-locked.mjs -- <cmd>`: atomic `wx` lock file with PID + harness + role; stale = PID dead (no TTL); released on child exit. Hook only denies heavy commands not routed through the wrapper. |
| D5 | **Ecosystem presets** `presets/<eco>.json` = `{detect, heavyPatterns, safeFlags, uiGlobs, serialize}`. Orchestrator detects (multi-preset merge for polyglot repos) and writes `.swarm/swarm.config.json`; repo may hand-edit. |
| D6 | **Role registry** `.swarm/roles.json`: `sessionId -> {role, owns[], mustNotTouch[]}` written by Orchestrator. Read-only roles: command **allowlist**. All roles: deny shell writes targeting the bundle. Unregistered sessions (human main session) are unrestricted. Documented as best-effort; Orchestrator `git diff` audit is the final gate. |
| D7 | **Lane enforcement:** hook denies `edit/write/apply_edits` outside `owns` or inside `mustNotTouch`. `.swarm/artifacts/**` writable by all; `SHARED_MEMORY.md` / `roles.json` Orchestrator-only. |
| D8 | **Node >= 22**, own glob→regex (`**`, `*`, `?`, `\`→`/`, case-insensitive on win32, repo-relative). Version check with clear error. |
| D9 | **Multi-harness Mode A** (one harness per run, any can orchestrate) fully supported for agy + claude + codex. **Mode B** (mixed harnesses in one run) = protocol only: `SWARM_ROLE` env, `.swarm/inbox.md`, cross-harness lock. Mode B workflow + pilot deferred. Exactly one Orchestrator per run. |
| D10 | **Separate repo** `D:\work\agent-swarm`; demo-app is a consumer. Remove `demo-app/docs/plans/swarm-starter-kit` + zip at the end on a `chore/` branch. |
| D11 | **Dynamic roster:** always code + test + 1 exec; security if diff touches input boundaries/auth/IO/deps; ui if diff matches preset `uiGlobs`; docs if plan has docs scope or public API changes. Rationale recorded in SHARED_MEMORY. |
| D12 | **`models.json`** tier × harness (`agy`, `claude`, `codex:{model,effort}`); agents declare tier only; override in `swarm.config.json`; Antigravity Orchestrator validates via `swarm(models)` and substitutes same-tier with a warning. L1 ≠ L2 model kept. |
| D13 | **Verification:** P0 probe mode captures real payloads as fixtures before any rule code; `node --test` replaces embedded self-tests; pilot scorecard covers every host assumption. |

### Target layout

```text
agent-swarm/
├── plugin.json · hooks.json · models.json · package.json (test script only)
├── agents/*.md                 # canonical role defs (tier, tools, readOnly, allowlist)
├── presets/*.json              # dotnet, node, python, rust, go, jvm
├── rules/AGENTS.md
├── spec/{SWARM_SPEC,TOOL_POLICY,SHARED_MEMORY.template,HARNESS_MATRIX}.md
├── scripts/
│   ├── lib/{policy-core,glob,normalize,state}.mjs
│   ├── hook-agy.mjs · hook-claude.mjs · hook-codex.mjs
│   ├── run-locked.mjs · sync-adapters.mjs · detect-presets.mjs
├── tests/{*.test.mjs, fixtures/{agy,claude,codex}/*.json}
├── pilot-task/
└── docs/plans/
```

## 3. Ordered Atomic Sub-Tasks

### P0 — Probe & fixtures
- [x] **0.1** `scripts/hook-probe.mjs` + probe entries in `hooks.json` (gated by `SWARM_HOOK_PROBE=1`, writes `.swarm/hook-probe.jsonl`, returns `{}`). Commit: `feat(hooks): add payload probe mode`
- [~] **0.2** Antigravity CLI probe done (fixtures + contract tests). Remaining USER-ASSISTED: Antigravity Desktop `/swarm` worker (Q-A2b), permission prompt with empty stdout (Q-A1b), Claude Code, Codex. Commit: `test(fixtures): capture real hook payloads`

### P1 — Policy core
- [x] **1.1** `package.json` (`"test": "node --test"`, `engines.node >=22`), `scripts/lib/glob.mjs` + tests. Commit: `feat(core): add glob matcher`
- [x] **1.2** `scripts/lib/normalize.mjs`: agy/claude/codex payload → `{harness, sessionId, tool, command, paths, cwd, repoRoot}` + fixture tests. Commit: `feat(core): normalize hook payloads`
- [x] **1.3** `scripts/lib/state.mjs`: read SHARED_MEMORY status, roles.json, swarm.config.json, `SWARM_ROLE`. Commit: `feat(core): load swarm state`
- [x] **1.4** `scripts/lib/policy-core.mjs`: Law #5 (always), test-skip block, bundle protection (file tools + shell write ops), activation gate; returns `{verdict: deny|pass, reason}`. Table tests. Commit: `feat(core): add policy engine`
- [x] **1.5** `hook-agy.mjs`, `hook-claude.mjs`, `hook-codex.mjs` (output mapping: agy empty stdout/`deny`; claude `permissionDecision`/empty stdout; codex exit 2 + stderr). Update `hooks.json`; delete `enforce-tool-policy.mjs`. Commit: `feat(hooks): add per-harness hook adapters`

### P2 — Single-flight & presets
- [x] **2.1** `scripts/run-locked.mjs` (wx lock, PID liveness, signal forwarding, exit-code passthrough, `--wait <sec>`) + tests with real child processes (crash, stale PID, contention). Commit: `feat(lock): add PID-based run-locked wrapper`
- [x] **2.2** `presets/*.json` (6 ecosystems) + `scripts/detect-presets.mjs` + tests on temp repos. Commit: `feat(presets): add ecosystem presets and detection`
- [x] **2.3** policy-core: deny heavy commands (from active presets) not wrapped by `run-locked` while ACTIVE. Commit: `feat(core): route heavy commands through run-locked`

### P3 — Roles & lanes
- [x] **3.1** roles.json schema + `agents/*.md` frontmatter `readOnly` / `commandAllowlist`; policy-core read-only allowlist. Commit: `feat(core): enforce read-only command allowlist`
- [x] **3.2** Lane enforcement (`owns` / `mustNotTouch`, `.swarm/artifacts/**` exception, Orchestrator-only state files). Commit: `feat(core): enforce lane ownership`

### P4 — Models & adapters
- [x] **4.1** `models.json`; strip model names from agents (tier only); drop unsupported `model:` frontmatter. Commit: `refactor(agents): move model mapping to models.json`
- [x] **4.2** `sync-adapters --target claude`: agents (+ `invoke_subagent→Task`) and `.claude/settings.json` hook block (merge, never overwrite). Snapshot tests. Commit: `feat(adapters): export Claude agents and hooks`
- [x] **4.3** `sync-adapters --target codex`: agents TOML (`sandbox_mode="read-only"` for read-only roles, safe multiline escaping), `.codex/hooks.json`, trust note. Snapshot tests. Remove BYOK target or keep behind `--experimental`. Commit: `feat(adapters): export Codex agents and hooks`

### P5 — Spec, agents, rules
- [x] **5.1** Rewrite `rules/AGENTS.md`, `SWARM_SPEC.md`, `TOOL_POLICY.md`: D1 hybrid spawn, D3 status lifecycle, D11 dynamic roster, run-locked usage, honest guarantee table. Add `spec/HARNESS_MATRIX.md` (Mode A per harness, Mode B protocol). Commit: `docs(spec): align spec with v2 enforcement model`
- [x] **5.2** Update `SHARED_MEMORY.template.md` (Status field, roster rationale, inbox protocol). Fix agent inconsistencies (docs-agent messaging, orchestrator write scope). Commit: `docs(agents): fix role inconsistencies`
- [x] **5.3** README (install per harness, Node 22, demo-app example lane mapping), CHANGELOG `2.0.0`, `plugin.json` version bump. Commit: `docs: add v2 install guide and changelog`

### P6 — Pilot
- [x] **6.1** Fix `pilot-task/bootstrap-pilot-repo.ps1` paths for new layout; add .NET scenario (`bootstrap-pilot-dotnet.ps1`); extend scorecard with Q-A1..A6 + per-harness rows. Commit: `test(pilot): add dotnet scenario and harness scorecard`
- [x] **6.2** Antigravity Enforced pilot (Node + .NET) PASS 7/7; results in `docs/plans/pilot-results.md`; brief fix `docs(pilot): add dotnet launch prompt to brief`. Claude Code run DEFERRED (user has no access); `/swarm` trusted run optional.

### P7 — demo-app cleanup (in demo-app repo, branch `chore/remove-swarm-starter-kit`)
- [x] **7.1** Deleted `demo-app/docs/plans/swarm-starter-kit/` (2026-12-10) after verifying 18/18 files identical to `c449d46`. No zip existed; `docs/plans/` is gitignored in demo-app, so no demo-app branch/commit was needed. Global v2 install left to user.

## 4. Risks & Open Questions (resolved by P0 probe)

### Probe results — Antigravity CLI, 2026-12-06

| ID | Answer | Evidence |
|---|---|---|
| Q-A1 | **`{}` = DENY** (`tool call denied by pre-tool hook: `). Empty stdout and `{"decision":"ask"}` both let tools run. | run 2 vs run 3 |
| Q-A1b | Desktop: empty stdout let `git status` run normally (sandbox auto-run, so no prompt expected either way). `{}` = deny confirmed on Desktop too (even `read_file`, `swarm`). | desktop runs |
| Q-A2 | Hooks **fire inside `invoke_subagent`** conversations. **`/swarm` workers: hooks do NOT fire** (worker ran `git status`, zero worker records). Coordinator-side tools `swarm`, `read_board`, `post_message` are hooked. | fixtures |
| Q-A3 | MCP tools appear with full name, e.g. `mcp_agy-fast_fast_batch_search` → `.*apply_edits` matcher works. | run 2 |
| Q-A4 | `conversationId` = the worker's own id (matches `invoke_subagent` result); new field **`rootConversationId`** = top-level parent. Role registry can key on `conversationId`. | fixture |
| Q-A5 (agy) | Hook process **inherits harness env** (`SWARM_ROLE` visible). | fixture |
| extra | PostToolUse for a background command fired ~5.5 s after Pre (ping 6 ≈ 5 s) → fires on completion, not on early return. One sample; wrapper (D4) still preferred. | fixture |
| extra | Hooks only load when the folder is a workspace (`agy -p ... --add-dir <repo>`); `agy plugin validate` recognises `agents 7 · rules 1 · hooks 2`. | runs 1–2 |

### Remaining questions

| ID | Question | Impact if wrong |
|---|---|---|
| Q-A1 | Does Antigravity accept `{}` from PreToolUse? | Fallback to `"ask"` (more prompts). |
| Q-A2 | Do plugin hooks fire inside `/swarm` worker and `invoke_subagent` conversations? | If not, D6/D7 are advisory only on Antigravity; document it. |
| Q-A3 | Matcher name for MCP tools (`mcp_tool`? full name?). | `apply_edits` / `run_checks` bypass lanes. |
| Q-A4 | Is `conversationId` in the hook payload the worker's own id (= id returned by `invoke_subagent`/swarm)? | Role registry cannot key on it. |
| Q-A5 | Does the hook process inherit harness env (`SWARM_ROLE`) on Claude/Codex? | Mode B role identification. |
| Q-A6 | Codex subagent id in payload; Claude `agent_id` vs `agent_type`. | Per-role rules inside a single Claude/Codex session. |
| R1 | Shell write detection is heuristic. | Mitigated by allowlist for read-only roles + git diff audit. |
| R2 | Hook latency (~100 ms node spawn per tool call). | Acceptable; keep core import-light. |
| R3 | Codex hooks need user trust (`/hooks`). | Document in README; pilot step. |

## 5. Verification Commands

```powershell
node --version          # >= 22
npm test                # node --test (all unit + snapshot tests)
node scripts/sync-adapters.mjs --target claude --out $env:TEMP\swarm-out
node scripts/sync-adapters.mjs --target codex  --out $env:TEMP\swarm-out
pwsh pilot-task/bootstrap-pilot-repo.ps1 -TargetDir D:\work\pilot-swarm-demo
```

## 6. Live Progress

- [x] Grill-me decisions D1–D13 recorded
- [x] Repo created, v1 baseline imported
- [x] Plan approved by user
- [~] P0 (agy done; claude/codex deferred) · [x] P1 · [x] P2 · [x] P3 · [x] P4 · [x] P5 · [x] P6 (agy; claude deferred) · [x] P7

Commit policy: atomic commit per sub-task after `npm test` passes (user-authorized). Never push.
