# Multi-Harness Matrix (`HARNESS_MATRIX` v3)

| Capability | Antigravity (`agy`) | Claude Code (`claude`) | Codex CLI (`codex`) | Generic (`AGENTS.md`) |
| :--- | :--- | :--- | :--- | :--- |
| **Tried in real sessions** | Yes | Yes | No: automated tests with sample data from the public docs | No: automated tests of the installer and the CLI |
| **Adapter Export** | Native plugin bundle | `sync-adapters --target claude` (`.claude/agents/*.md`, `.claude/skills/`, `.claude/settings.json`) | `sync-adapters --target codex` (`.codex/agents/*.toml`, `.agents/skills/`, `.codex/hooks.json`) | `sync-adapters --target generic` (`AGENTS.md` marker block, `.agent-swarm/roles/*.md`, `.agent-swarm/*.md`) |
| **Hook Script** | `scripts/hook-agy.mjs` (`PreToolUse` + `PostToolUse`) | `scripts/hook-claude.mjs` (`PreToolUse` + `PostToolUse` on `Agent\|Task`) | `scripts/hook-codex.mjs` (`PreToolUse`, requires `/hooks` trust) | None (CLI gates via `d3n-swarm`) |
| **Shell Tools** | `run_command`; the payload does not name the shell | `Bash` and `PowerShell`, both in the exported matcher and agent tools; the tool names the shell | The payload does not name the shell | None |
| **Deny / Ask Wire Format** | Deny: `{"decision":"deny","reason":"..."}` · Ask: `{"decision":"force_ask","reason":"..."}` · Pass: empty stdout (`exit 0`) | Deny/Ask: `hookSpecificOutput.permissionDecision = "deny"\|"ask"` · Pass: empty stdout (`exit 0`) | Deny: stderr + `exit 2` (ask falls back to deny) · Pass: empty stdout (`exit 0`) | CLI exit codes (`0`, `2`, `64`, `73`) |
| **Role Binding** | `PostToolUse(invoke_subagent)` writes `.swarm/current/sessions.json`; root maps to `orchestrator` when owner | The first prompt in the worker's own transcript (`<session>/subagents/agent-<id>.jsonl`) pins `sessionId -> taskId` before its first write; `PostToolUse(Agent\|Task)` also records it in `.swarm/current/sessions.json`, but for a foreground worker only after it ends; `agent_type` / `subagent_type` or `SWARM_ROLE`; root maps to `orchestrator` when owner | `agent_type` / `subagent_type`, `SWARM_ROLE`, or `SWARM_TASK`; root maps to `orchestrator` when owner | Manual via `d3n-swarm` |
| **Repo Config Edit by Agent** | Asks (`force_ask`); approved unseen with `--dangerously-skip-permissions` | Asks (`ask`) | Denied; the agent prints the JSON | Not checked |
| **Model Dispatch** | Lists in `plan.json`, `.swarm/config.json` or `models.json`, first family that `agy models` offers, via `d3n-swarm task start` / `review start` | Same (no static `model:` in exported `.claude/agents/*.md`) | Same (no static `model` in exported `.codex/agents/*.toml`) | Same |

The `PowerShell` tool has test input only: no live Windows session and no real PowerShell was run, and the `tool_name` value `PowerShell` comes from the documented matcher.

The installer refuses every harness alike: while a run exists in any worktree of the project's repository, when git cannot list the worktrees (not for "not a git repository" or a machine without git), and for a `--dest` inside that repository (see [TOOL_POLICY](TOOL_POLICY.md)).

## Live Fixture Capture (`scripts/hook-selftest.mjs`)
Use `node scripts/hook-selftest.mjs --harness claude|codex --repo <dir> --action enable|sanitize|restore` to capture sanitized host payloads into `tests/fixtures/<harness>/`.
