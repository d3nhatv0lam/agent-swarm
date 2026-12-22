# Role-Based Tool Policy (`TOOL_POLICY` v3)

Enforces run state protection, lane boundaries, role command allowlists, and Law #5 (No Auto-Deploy) through [`scripts/lib/guard-v3.mjs`](../scripts/lib/guard-v3.mjs), [`scripts/lib/hook-rules.mjs`](../scripts/lib/hook-rules.mjs), and [`scripts/lib/publish.mjs`](../scripts/lib/publish.mjs), wired into `hook-agy.mjs`, `hook-claude.mjs`, and `hook-codex.mjs`.

## 1. Hook Semantics
- **Pass-Through:** Hooks never emit `"allow"`. Passing produces empty stdout (`exit 0`). When idle, internal errors fail open; during an active run, guard errors fail closed (`[E_STATE_CORRUPT]`).
- **One-Pass Plain-Spelling Scanner (`hook-rules.mjs`):** Scans shell commands once for plain dangerous spellings (no arbitrary shell emulation; everyday commands win over rare obfuscations).
- **Always Enforced (Idle & Active):**
  - Bundle (`bundleRoot`) and host hook configs (`.claude/settings*.json`, `.codex/hooks.json`, `.codex/config.toml`, `.agents/hooks.json`) cannot be edited by file tools or shell (`[E_BUNDLE_WRITE]`). The bundle is also matched when written as `~/...` or `$HOME/...`, and a delete of one of its parent folders is denied.
  - `.swarm/current/{run.json,sessions.json,plan.snapshot.json,run.lock}`, `.swarm/config.json`, and `.swarm/archive/**` cannot be edited directly (`[E_STATE_WRITE]`).
  - **Law #5 (`publish.mjs`):** Agents may never set `AGENT_SWARM_ALLOW_PUBLISH`. While a run exists, publish/deploy commands are denied. When idle in a repo with `.swarm/`, pushes to non-protected branches pass; protected pushes/publish/deploy ask the human when supported (Antigravity `force_ask`, Claude `ask`) or deny (Codex / non-interactive), unless `publish.mode: "allow"` in `.swarm/config.json` or `AGENT_SWARM_ALLOW_PUBLISH=1` is set by the human.
- **Active Run Only (`.swarm/current/` exists):**
  - Git history & work-losing commands (`commit`, `rebase`, `reset`, `cherry-pick`, `merge`, `am`, `revert`, `pull`, `switch`, `checkout`, `clean -f`, `stash`, `restore`) are denied (`[E_HEAD_MOVED]`).
  - Mutating dependency installs (`npm install/add`, `pnpm/yarn/bun/pip/uv/poetry/cargo/go/dotnet` mutating forms without `--frozen-lockfile`/`--immutable`/`--locked`/`--frozen`) are denied (`[E_PUBLISH_BLOCKED]`).
  - Running `self-update.mjs`, `install.mjs`, or `agent-swarm` installers is denied (`[E_BUNDLE_WRITE]`).
  - Corrupt `run.json` fails closed on repo edits and shell writes (`[E_STATE_CORRUPT]`).
  - File edits are checked against `allowedWrite()` (`perm.mjs`) per resolved role (`agentType` → `sessions.json` → `SWARM_ROLE` → root harness owner). Unmapped sessions are denied (`[E_ROLE_UNKNOWN]`).
  - Restricted roles (`readOnly: true` or `commandAllowlist`) are enforced via `checkRoleCommands()` (blocking command substitution, shell writes for read-only roles, and non-allowlisted commands; `cd` is allowed, and a leading `rtk` is skipped because the rtk plugin adds it before the hook runs; it also turns `cat` into `rtk read`). For read-only roles, options of allowed commands that write files or run programs are denied too ([`readonly-rules.mjs`](../scripts/lib/readonly-rules.mjs)), such as `find -delete`, `find -exec`, `curl -o <file>`, `git diff --output`, `git branch <name>`, `rg --pre` and `GIT_EXTERNAL_DIFF=...`. `curl -o /dev/null` is allowed. They can run `git` only inside the repo and outside `.swarm/`, also with `cd` or `git -C`, because a planted `.git/config` can start programs. Reviewers cannot run tests, because a test run executes code that could change the repo; they read `.swarm/current/orchestrator/verify-green.log`.
  - While `PAUSED`, only the root `orchestrator` may edit repo files (state files outside `orchestrator/` remain protected).
