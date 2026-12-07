# Role-Based Tool Policy & Honest Enforcement Guarantees (`TOOL_POLICY` v2)

Enforces **Law #1 (Lane Ownership)**, **Law #2 (Tool Scope)**, **Law #3 (Test Integrity)**, **Law #4 (`run-locked` Single-Flight)**, and **Law #5 (No Auto-Deploy)** through a shared policy engine ([`scripts/lib/policy-core.mjs`](../scripts/lib/policy-core.mjs)) backing three thin harness adapters (`hook-agy.mjs`, `hook-claude.mjs`, `hook-codex.mjs`).

## 1. Hook Pass-Through & Activation Semantics (`D2` · `D3`)
- **Never Auto-Approve (`D2`):** Hooks never emit an `"allow"` decision. Pass-through produces **empty stdout (`exit 0`)**, deferring to the host's normal permission prompt/sandbox. Internal parse or I/O errors fail open to pass-through so a broken state file never bricks the host.
- **Activation Gate (`D3`):**
  - **Always Active (24/7, even when idle):** **Law #5** (`git push`, `gh pr merge`, `gh release create`, package/container publish, cloud/infra deploy).
  - **Active Only While `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`:** destructive git / `--no-verify` / test-skip blocks, bundle & hook-config self-protection, preset heavy-command `run-locked.mjs` routing, read-only `commandAllowlist`, and per-role `owns` / `mustNotTouch` lane checks.
- **Unregistered Human Sessions (`D6`):** If a `sessionId` is absent from `.swarm/roles.json` and `SWARM_ROLE` is unset, role allowlists and lane restrictions do not restrict the human owner's main session (Law #5, bundle protection, and `run-locked` routing while `ACTIVE` still apply).

## 2. Role Permission Matrix

| Role (`Tier`) | Native Write Tools | Default `owns` / Write Scope | Shell Policy (`commandAllowlist`) |
| :--- | :--- | :--- | :--- |
| **Orchestrator** (`TIER_1_FRONTIER`) | Enabled | `.swarm/**` (`SHARED_MEMORY.md`, `roles.json`, `swarm.config.json` exclusive to Orchestrator) | Unrestricted (uses `run-locked.mjs` for Phase-4 proof test re-run; Law #5 blocked) |
| **Code Agent** (`TIER_2_SPECIALIST`) | Enabled | Assigned `owns` globs from `.swarm/roles.json` (`mustNotTouch`: tests & docs) | Unrestricted non-heavy shell; heavy builds must wrap in `run-locked.mjs` |
| **Test Agent** (`TIER_2_SPECIALIST`) | Enabled | `tests/**`, `**/*.test.*`, `**/*.spec.*` | Unrestricted non-heavy shell; test suites must wrap in `run-locked.mjs` |
| **Docs Agent** (`TIER_2_SPECIALIST`) | Enabled | `README.md`, `CHANGELOG.md`, `docs/**` | **`[]` (Zero shell commands allowed)** |
| **Security Agent** (`TIER_2_SPECIALIST`) | **Disabled (`readOnly: true`)** | `.swarm/artifacts/**`, `.swarm/inbox.md` only | **Strict allowlist** (`git status/diff/log/show/grep`, `rg/grep/find/ls/cat`, `Get-Content/Select-String`, `npm/pnpm/yarn audit`, `dotnet list --vulnerable`, `pip-audit`, `cargo audit`, `govulncheck`) + write-op block |
| **UI Agent** (`TIER_2_SPECIALIST`) | **Disabled (`readOnly: true`)** | `.swarm/artifacts/**`, `.swarm/inbox.md` only | **Strict allowlist** (read-only git/file inspection, `curl`, preview servers `npm start/run dev/preview`, `npx vite`, `node <script>.js`, `python -m http.server`; inline `node -e` blocked) |
| **Fast Executor** (`TIER_3_FAST_CHEAP`) | **Disabled (`readOnly: true`)** | `.swarm/artifacts/**`, `.swarm/inbox.md` only | **Strict allowlist** (unwrapped or `run-locked.mjs`-wrapped lint/check/compile/test commands & log readers; mutating shell ops blocked) |

## 3. Honest Guarantee Levels

| Control | Guarantee Level | Mechanism & Residual Risk |
| :--- | :--- | :--- |
| **Host Tool Stripping** (`agents/*.md`, `.claude/agents/*.md`, `.codex/agents/*.toml` `sandbox_mode="read-only"`) | **Hard Mechanical** *(except `/swarm`)* | Host refuses ungranted native write/shell tools before invocation. |
| **Structured File-Edit Lanes & Bundle/State Protection** (`edit_file`, `write_file`, `apply_edits`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `apply_patch`) | **Hard Mechanical** *(when hook fires)* | Normalized absolute paths checked via `relativeTo()` against `repoRoot`, `bundleRoot`, hook configs, Orchestrator state files, `mustNotTouch`, and `owns`. |
| **Cross-Process Single-Flight Lock** (`scripts/run-locked.mjs`) | **Hard Mechanical** | OS-atomic `wx` lockfile (`.swarm/.runner.lock`) with `process.kill(pid, 0)` dead-PID recovery, race-safe stale rename, and `--wait <sec>` queueing. Works identically across harnesses and survives crashes. |
| **Heavy-Command `run-locked` Routing** (`presets/*.json`) | **Hard on Direct Calls / Heuristic on Obfuscation** | Quote-aware shell segment splitter denies unwrapped `dotnet`, `npm`, `pytest`, `cargo`, `go`, `mvn/gradle` builds/tests while `ACTIVE`. Indirect scripts (`./my-script.sh`) are not deep-inspected. |
| **Shell Write Detection & Read-Only `commandAllowlist`** | **Best-Effort Heuristic (`R1`)** | Blocks redirections (`>`), destructive file cmdlets/binaries, chained bypasses (`&&`, `;`, `|`), and unapproved commands for read-only roles (`unwrapRunLocked` inspects inner commands too). Cannot parse arbitrary Turing-complete shell scripts. |
| **Antigravity `/swarm` Worker Turns** | **Advisory + Lock + Post-Hoc Audit** | Antigravity currently fires plugin hooks on the Coordinator and `invoke_subagent` workers, **not** inside `/swarm` worker turns (`Q-A2`). Use Enforced Mode (`invoke_subagent`) when mechanical hook isolation is required. |
| **Orchestrator Phase-4 `git diff` & Proof Re-Run** | **Final Deterministic Gate** | Catches any heuristic shell write, out-of-lane touch, or weakened test assertion before human review. |
