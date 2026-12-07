# Multi-Harness Enforcement Matrix & Mode B Protocol (`HARNESS_MATRIX`)

This document records what each supported host harness **actually enforces** versus what remains heuristic or pending live payload verification.

## 1. Mode A — Single-Harness Orchestration

| Capability / Assumption | Antigravity (**Enforced Mode**: `invoke_subagent`) | Antigravity (**Trusted Mode**: `/swarm`) | Claude Code (`sync-adapters --target claude`) | OpenAI Codex CLI (`sync-adapters --target codex`) |
| :--- | :--- | :--- | :--- | :--- |
| **Contract Verification Status** | **VERIFIED** (real CLI + Desktop fixtures in `tests/fixtures/agy/`) | **VERIFIED** (`tests/fixtures/agy/desktop-probe-swarm.jsonl`) | **Adapter Unit-Tested; Payload Shape UNVERIFIED on live host** (`PROBE_GUIDE.md`) | **Adapter Unit-Tested; Payload Shape UNVERIFIED on live host** (`PROBE_GUIDE.md`) |
| **Hook Registration** | Root `hooks.json` → `scripts/hook-agy.mjs` | Coordinator hooked; **worker turns NOT hooked** | `.claude/settings.json` (merged) → `scripts/hook-claude.mjs` | `.codex/hooks.json` (merged, requires `/hooks` trust) → `scripts/hook-codex.mjs` |
| **Pass-Through Output (`D2`)** | Empty stdout, exit `0` *(Note: `{}` is treated as DENY by Antigravity!)* | N/A on workers | Empty stdout, exit `0` | Empty stdout, exit `0` |
| **Deny Output** | `{"decision":"deny","reason":"..."}` (exit `0`) | Coordinator only | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}` | Reason on `stderr`, exit `2` |
| **Per-Worker Role ID (`D6`)** | `payload.conversationId` matches `invoke_subagent` ID (`Q-A4` verified) | None in worker hook | `payload.agent_id ?? payload.session_id` (`Q-A6` pending live probe; `SWARM_ROLE` fallback ready) | `payload.agent_id ?? payload.session_id` (`Q-A6` pending live probe; `SWARM_ROLE` fallback ready) |
| **Native Tool / Sandbox Restriction** | `agents/*.md` YAML `tools:` allowlist | Prompt brief only | `.claude/agents/*.md` `tools:` allowlist (`invoke_subagent → Task`) | `.codex/agents/*.toml` `sandbox_mode = "read-only"` on read-only roles |
| **Model Tier Mapping (`D12`)** | `models.json` → `agy.subagentModel` (`pro` / `flash`) | `models.json` → `agy.swarmPin` (validated via `swarm(models)`) | `models.json` → `claude` | `models.json` → `codex.{model, effort}` |
| **Single-Flight Lock (`D4`)** | Hard (`run-locked.mjs` + hook routing) | `run-locked.mjs` wrapper (brief-driven) | Hard (`run-locked.mjs` + hook routing) | Hard (`run-locked.mjs` + hook routing once `/hooks` trusted) |

---

## 2. Mode B — Mixed-Harness Protocol (`D9`)

Mode B allows a human or a single Orchestrator in one harness (e.g., Antigravity or Claude Code) to coordinate specialist workers running in separate terminal sessions across different harnesses (e.g., a Codex CLI `code-agent` alongside an Antigravity `ui-agent`).

### Invariants
1. **Single Orchestrator:** Exactly **one** Orchestrator owns `.swarm/SHARED_MEMORY.md`, `.swarm/roles.json`, and `.swarm/swarm.config.json` for the duration of the run.
2. **Role Identification via Environment (`SWARM_ROLE`):**
   - Launch each external worker process with `SWARM_ROLE=<role-name>` set in its environment (e.g., `SWARM_ROLE=code-agent` or `$env:SWARM_ROLE = "test-agent"`).
   - Define lane globs under the `roles` key of `.swarm/roles.json`:
     ```json
     {
       "sessions": {},
       "roles": {
         "code-agent": { "owns": ["src/**"], "mustNotTouch": ["tests/**", "docs/**"] },
         "test-agent": { "owns": ["tests/**"], "mustNotTouch": ["src/**"] }
       }
     }
     ```
   - `resolveRole()` automatically merges `agents/<role>.md` defaults + `roles.json.roles[SWARM_ROLE]`.
3. **Append-Only Coordination Log (`.swarm/inbox.md`):**
   - Every worker reads its assignment and `Spec-First Test Matrix` from `.swarm/SHARED_MEMORY.md` and appends `[done]` or `[escalate]` blocks to `.swarm/inbox.md` (explicitly whitelisted across all lanes).
4. **Cross-Harness Hardware Serialization:**
   - Every heavy build/test command in any harness runs through `node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>`, sharing `<repoRoot>/.swarm/.runner.lock` via OS-level PID liveness checks.
