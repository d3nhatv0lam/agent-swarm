# Agent Swarm v2 — Multi-Harness 3-Layer Orchestration Bundle (`agent-swarm`)

Language-agnostic, zero-dependency multi-agent orchestration bundle for **Google Antigravity**, **Claude Code**, and **OpenAI Codex CLI**. Implements a **3-Layer Dynamic Swarm** (`Orchestrator` · `Specialist Sub-agents` · `Fast Executor`), 2-tier Spec-First TDD, `N = 2` escalation + circuit breaker, PID-based `run-locked` single-flight build protection, ecosystem presets (`dotnet`, `node`, `python`, `rust`, `go`, `jvm`), and honest per-harness `PreToolUse` safety gates.

## 1. Prerequisites
- **`Node.js >= 22`** on `PATH` (enforced by hook runners, `scripts/run-locked.mjs`, and `scripts/sync-adapters.mjs`).
- **`Git`** initialized in the target repository (`0` extra worktrees created by default).

---

## 2. Installation by Harness

### A. Google Antigravity

#### Option 1 — Per-Repository (Git-Tracked Team Setup)
Copy this repository's bundle files into:
```text
<repo-root>/.agents/plugins/agent-swarm/
```
Add `.swarm/` to `<repo-root>/.gitignore`. Existing root `AGENTS.md` and `.agents/rules/` remain untouched.

#### Option 2 — Global Machine Setup
Copy the bundle into:
```text
~/.gemini/config/plugins/agent-swarm/
```
Toggle on/off under **Customizations → Plugins** *(do not enable per-repo and global copies with the same `name` simultaneously)*.

#### Spawning Modes on Antigravity
- **Enforced Mode (Default):** Ask the main agent to execute a plan using the `agent-swarm` subagents (`invoke_subagent`). Both `PreToolUse` hooks (`hook-agy.mjs`) and `agents/*.md` tool allowlists fire mechanically inside every worker conversation.
- **Trusted Mode (`/swarm`, Optional):** Invoke `/swarm Execute docs/plans/<task>.md` when you want the live Swarm UI board and per-worker model pins. **Important:** Antigravity does not fire plugin hooks inside `/swarm` worker turns; protection in `/swarm` relies on `scripts/run-locked.mjs` and the Orchestrator's Phase-4 `git diff` audit (see [`spec/HARNESS_MATRIX.md`](spec/HARNESS_MATRIX.md)).

### B. Claude Code
1. Install the bundle at `.agents/plugins/agent-swarm/` and add one reference line to `CLAUDE.md` (or root `AGENTS.md`):
   `For multi-agent swarm runs, read and follow .agents/plugins/agent-swarm/rules/AGENTS.md.`
2. Export native `.claude/agents/*.md` (`invoke_subagent → Task`) and merge the `PreToolUse` hook into `.claude/settings.json` (non-destructive, idempotent):
   ```bash
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target claude --out .
   ```

### C. OpenAI Codex CLI
1. Install the bundle at `.agents/plugins/agent-swarm/` and reference `.agents/plugins/agent-swarm/rules/AGENTS.md` in root `AGENTS.md`.
2. Export `.codex/agents/*.toml` (`sandbox_mode = "read-only"` on read-only roles) and merge `.codex/hooks.json`:
   ```bash
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target codex --out .
   ```
3. **Trust Hook Config:** Inside Codex CLI, run `/hooks` once to approve `.codex/hooks.json`.

*(Experimental BYOK routing table: `node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target byok --experimental --out .`)*

---

## 3. Ecosystem Presets, Single-Flight Lock & `.NET` (CTU) Example

### Auto-Detect Presets (`presets/*.json`)
Orchestrator runs preset detection in Phase 0 (merges multiple presets for polyglot repos such as `.NET + Node`):
```bash
node .agents/plugins/agent-swarm/scripts/detect-presets.mjs --repo . --write
```
While `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`, heavy build/test commands matched by active presets must be serialized through `run-locked.mjs`:
```bash
node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- dotnet test --no-build --disable-build-servers
```

### Example `.NET` / Avalonia Lane Mapping (`CTU-Scheduler` Style)
`.swarm/roles.json` (written by Orchestrator; session IDs in Mode A or `roles` map with `SWARM_ROLE` in Mode B):
```json
{
  "sessions": {
    "<code-conv-id>": {
      "role": "code-agent",
      "owns": ["src/CTU.Core/**", "src/CTU.App/**"],
      "mustNotTouch": ["tests/**", "docs/**", "README.md", "CHANGELOG.md"]
    },
    "<test-conv-id>": {
      "role": "test-agent",
      "owns": ["tests/CTU.Tests/**"],
      "mustNotTouch": ["src/**", "docs/**"]
    },
    "<ui-conv-id>": { "role": "ui-agent" },
    "<sec-conv-id>": { "role": "security-agent" },
    "<exec-conv-id>": { "role": "fast-executor" }
  }
}
```

---

## 4. Standard Workflow & Honest Guarantees
1. **Plan First:** Create `docs/plans/<YYYY-MM-DD-task>.md` with clear lanes, contracts, and edge cases.
2. **Execute (`Status: ACTIVE`):** Orchestrator detects presets, writes `.swarm/SHARED_MEMORY.md` (`Status: ACTIVE` + Dynamic Roster Rationale) and `.swarm/roles.json`, runs Phase 1 disjoint writes, then Phase 2 `run-locked` verification + conditional `security-agent` / `ui-agent` audits.
3. **Close & Human Gate (`Status: CLOSED`):** Orchestrator audits `git diff`, re-runs proof tests via `run-locked.mjs`, flips `Status: CLOSED` (restoring normal single-agent workspace behavior), and halts at `Deployment: LOCKED — PENDING_USER_APPROVAL`. **Law #5 (`git push`, merge, publish, deploy) remains blocked 24/7.**

See [`spec/TOOL_POLICY.md`](spec/TOOL_POLICY.md) and [`spec/HARNESS_MATRIX.md`](spec/HARNESS_MATRIX.md) for the exact breakdown of **Hard Mechanical** vs **Best-Effort Heuristic** vs **Post-Hoc Audit** guarantees per harness.

## 5. Bundle Self-Test & Validation
```bash
npm test                # node --test (Node >= 22, zero runtime dependencies)
agy plugin validate .   # Antigravity bundle manifest, agents, rules, and hooks check
```
