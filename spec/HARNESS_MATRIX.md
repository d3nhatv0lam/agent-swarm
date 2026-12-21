# Multi-Harness Matrix (`HARNESS_MATRIX` v3)

| Capability | Antigravity (`agy`) | Claude Code (`claude`) | Codex CLI (`codex`) | Generic (`AGENTS.md`) |
| :--- | :--- | :--- | :--- | :--- |
| **Adapter Export** | Native plugin bundle | `sync-adapters --target claude` (`.claude/agents/*.md`, `.claude/skills/`, `.claude/settings.json`) | `sync-adapters --target codex` (`.codex/agents/*.toml`, `.agents/skills/`, `.codex/hooks.json`) | `sync-adapters --target generic` (`AGENTS.md` marker block, `.agent-swarm/roles/*.md`, `.agent-swarm/*.md`) |
| **Hook Script** | `scripts/hook-agy.mjs` (`PreToolUse` + `PostToolUse`) | `scripts/hook-claude.mjs` (`PreToolUse` + `PostToolUse` on `Agent\|Task`) | `scripts/hook-codex.mjs` (`PreToolUse`, requires `/hooks` trust) | None (CLI gates via `d3n-swarm`) |
| **Deny / Ask Wire Format** | Deny: `{"decision":"deny","reason":"..."}` · Ask: `{"decision":"force_ask","reason":"..."}` · Pass: empty stdout (`exit 0`) | Deny/Ask: `hookSpecificOutput.permissionDecision = "deny"\|"ask"` · Pass: empty stdout (`exit 0`) | Deny: stderr + `exit 2` (ask falls back to deny) · Pass: empty stdout (`exit 0`) | CLI exit codes (`0`, `2`, `64`, `73`) |
| **Role Binding** | `PostToolUse(invoke_subagent)` writes `.swarm/current/sessions.json`; root maps to `orchestrator` when owner | `PostToolUse(Agent\|Task)` pins `sessionId -> taskId` in `.swarm/current/sessions.json`; `agent_type` / `subagent_type` or `SWARM_ROLE`; root maps to `orchestrator` when owner | `agent_type` / `subagent_type`, `SWARM_ROLE`, or `SWARM_TASK`; root maps to `orchestrator` when owner | Manual via `d3n-swarm` |
| **Model Dispatch** | `models.json` weights/reviewer/orchestrator via `d3n-swarm task start` / `review start` | Same (no static `model:` in exported `.claude/agents/*.md`) | Same (no static `model` in exported `.codex/agents/*.toml`) | Same |

## Live Fixture Capture (`scripts/hook-selftest.mjs`)
Use `node scripts/hook-selftest.mjs --harness claude|codex --repo <dir> --action enable|sanitize|restore` to capture sanitized host payloads into `tests/fixtures/<harness>/`.
