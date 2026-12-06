# 3-Layer Agent Swarm Rules (Auto-Merged Plugin Rules)

## 1. Conditional Activation Gate
- **INACTIVE by default** for standard Q&A, 1–2 file edits, `/plan`, `/grill-me`, or `/boost` — run as a single agent to save quota.
- **ACTIVE immediately** whenever `/swarm` is invoked or the user explicitly requests multi-agent swarm execution. When active, enforce the fixed 3-layer roster (`@code-agent`, `@test-agent`, `@security-agent`, `@docs-agent`, `@ui-agent`, `@exec-1..2`) unless overridden by the user.
- **Language Hygiene:** Keep all internal board posts, briefs, and `.swarm/SHARED_MEMORY.md` entries in **concise English** to minimize token usage. Match the user's language in final user-facing replies.

## 2. Mandatory Shared Context (Law #4 & Prompt Cache Prefix)
Every swarm member MUST read and align on:
1. **Repo Root Rules:** Root `AGENTS.md` and `.agents/rules/*` (source of repo architecture, conventions, and build/test commands).
2. **Task Plan & Live State:** Active `docs/plans/<task>.md` (if specified) and `.swarm/SHARED_MEMORY.md` (initialized by Orchestrator from `SHARED_MEMORY.template.md`).
3. **Swarm Spec & Tool Policy:** `.agents/plugins/agent-swarm/spec/SWARM_SPEC.md` and `.agents/plugins/agent-swarm/spec/TOOL_POLICY.md` *(or under `~/.gemini/config/plugins/agent-swarm/spec/` if installed globally)*.

## 3. Five Non-Negotiable Laws & Hardware Guards
1. **Single Owner per Task:** Exactly 1 sub-agent owns each task and `OWNS` path set. Never edit `MUST NOT TOUCH` paths.
2. **Strict Tool Scope:** Use only tools granted to your role. Never bypass restrictions via shell or modify `**/agent-swarm/**`.
3. **Verifiable Proof & Test Integrity:** Every `[done]` report requires 1-based `path/to/file:line`, executed command, `exit code`, and raw output snippet. **Never delete, weaken, or skip existing test assertions.**
4. **Hardware & Conflict Guards (`0-Worktree` · `Single-Flight` · `Phase Barrier`):**
   - Default to `workspace: "inherit"` (`0` extra git worktrees) to avoid duplicating `bin/`, `obj/`, `artifacts/`, `node_modules/`.
   - Enforce **Phase Barrier** (separate Write Phase from Build/Test Phase) and **Single-Flight** (at most 1 heavy build/test process at a time; use `--no-restore --disable-build-servers` on `.NET`, `--maxWorkers=2` on JS).
   - **Local Retry Cap (`N = 2`):** After 2 consecutive failed attempts on the same error, stop and post `[escalate]` to Orchestrator. Never guess a 3rd time.
5. **No Auto-Deploy (Human Gate):** Never run `git push`, merge PRs, publish packages, or deploy. Orchestrator records verified evidence in `.swarm/SHARED_MEMORY.md` and halts at `LOCKED — PENDING_USER_APPROVAL`.
