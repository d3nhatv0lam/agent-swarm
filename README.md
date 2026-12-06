# Agent Swarm — Portable 3-Layer Multi-Agent Bundle (`agent-swarm`)

Self-contained orchestration bundle implementing a **3-Layer Swarm** (`Orchestrator` · `5 Specialist Sub-agents` · `Executor Pool`) with 5 non-negotiable laws, 2-tier Spec-First TDD, `N = 2` escalation + circuit breaker, `0-worktree` + `Single-Flight` hardware protection, and mechanical `PreToolUse` deploy gates.

## 1. Prerequisites
- **`Node.js >= 18`** on `PATH` (required by `hooks.json` and `scripts/sync-adapters.mjs`).
- **`Git`** initialized in the target repository.

## 2. One-Folder Installation

### Option A — Per-Repository (Git-Tracked Team Setup)
Copy the `agent-swarm/` folder to:
```text
<repo-root>/.agents/plugins/agent-swarm/
```
Add `.swarm/` to the repository `.gitignore`. Existing root `AGENTS.md` and `.agents/rules/` remain untouched.

### Option B — Global Machine Setup (Zero-Copy in Google Antigravity)
Copy `agent-swarm/` to:
```text
~/.gemini/config/plugins/agent-swarm/
```
Toggle on/off anytime under **Customizations -> Plugins**. *(Do not enable both Option A and Option B with the same name simultaneously).*

## 3. Cross-Platform Export (Claude Code, OpenAI Codex, BYOK DeepSeek/Kimi)
For harnesses outside Antigravity:
1. Add one reference line to the repo's root `AGENTS.md` (or `CLAUDE.md`):
   `For multi-agent swarm runs, read and follow .agents/plugins/agent-swarm/rules/AGENTS.md.`
2. Generate native agent configs:
   ```bash
   # Claude Code (.claude/agents/*.md -> opus / sonnet / haiku)
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target claude --out .

   # OpenAI Codex (.codex/agents/*.toml -> high / medium / low effort)
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target codex --out .

   # BYOK / OpenRouter (non-thinking deepseek-chat or kimi-k2-turbo for Layer 3)
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target byok --cheap-model deepseek/deepseek-chat --out .
   ```

## 4. Standard Workflow on Any Repository
1. **Plan First:** Run `/plan` or `/grill-me` to create `docs/plans/<YYYY-MM-DD-task>.md` (lanes, contracts, `Test Matrix`). Review and approve the plan.
2. **Run Swarm:**
   ```text
   /swarm Execute the plan in docs/plans/<YYYY-MM-DD-task>.md
   ```
3. **Human Gate:** Orchestrator verifies all diffs and test proofs, updates `.swarm/SHARED_MEMORY.md`, and stops at `LOCKED — PENDING_USER_APPROVAL`.
