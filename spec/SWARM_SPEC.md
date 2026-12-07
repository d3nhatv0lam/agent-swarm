# 3-Layer Multi-Agent Swarm Specification (`SWARM_SPEC` v2)

## 1. Roster Topology, Dynamic Selection & Tier Mapping

All concrete model IDs live exclusively in [`models.json`](../models.json) (overridable per repository in `.swarm/swarm.config.json`). Agents and specs reference capability tiers only, preserving **Layer-1 ≠ Layer-2** model diversity for adversarial final verification.

| Layer & Role | Spawn Policy (`D11`) | Capability Tier | Write Scope |
| :--- | :--- | :--- | :--- |
| **L1: Orchestrator** (`orchestrator`) | **Always (`1`)** | `TIER_1_FRONTIER` | `.swarm/{SHARED_MEMORY.md,roles.json,swarm.config.json,inbox.md,artifacts/**}` |
| **L2.1: Code** (`code-agent`) | **Always (`>=1`)** | `TIER_2_SPECIALIST` | Assigned production/UI `owns` globs |
| **L2.2: Test** (`test-agent`) | **Always (`1`)** | `TIER_2_SPECIALIST` | `tests/**`, `**/*.test.*`, `**/*.spec.*` |
| **L2.3: Security** (`security-agent`) | **Conditional:** input boundaries, auth, I/O, or deps | `TIER_2_SPECIALIST` | `READ_ONLY` (`.swarm/{artifacts/**,inbox.md}`) |
| **L2.4: Docs** (`docs-agent`) | **Conditional:** docs scope, CLI flags, or public API changes | `TIER_2_SPECIALIST` | `README.md`, `CHANGELOG.md`, `docs/**` (No shell) |
| **L2.5: UI/UX** (`ui-agent`) | **Conditional:** diff/plan matches active preset `uiGlobs` | `TIER_2_SPECIALIST` | `READ_ONLY` (`.swarm/{artifacts/**,inbox.md}`) |
| **L3: Executor** (`fast-executor`) | **Always (`1–2`)** | `TIER_3_FAST_CHEAP` | `READ_ONLY` (`--check` / `run-locked` lint & build) |

### Spawning Modes (`D1` & `D9`)
1. **Enforced Mode (Default — Mode A):**
   - **Antigravity:** Orchestrator invokes workers via `invoke_subagent(TypeName="<role>")` using the tier's `agy.subagentModel` from `models.json`, records `sessions[conversationId] = { role, owns, mustNotTouch }` in `.swarm/roles.json`, and coordinates via subagent returns + `.swarm/inbox.md`.
   - **Claude Code / Codex CLI:** Export native agents and `PreToolUse` hooks with `scripts/sync-adapters.mjs --target claude|codex`; spawn via `Task` (Claude) or native Codex subagents.
2. **Trusted Mode (`/swarm`, Optional on Antigravity):**
   - Activated when the user explicitly requests `/swarm`. Orchestrator validates `agy.swarmPin` entries from `models.json` via `swarm(action="models")` (substituting a same-tier model with a warning if unavailable). Because Antigravity does not run plugin hooks inside `/swarm` worker turns, lane compliance is verified post-hoc by Orchestrator `git diff` audit while `run-locked.mjs` enforces single-flight execution.
3. **Cross-Harness Protocol (Mode B):**
   - Exactly 1 Orchestrator owns `.swarm/SHARED_MEMORY.md` and `.swarm/roles.json`. External harness workers export `SWARM_ROLE=<role>`, read `.swarm/SHARED_MEMORY.md`, append reports to `.swarm/inbox.md`, and serialize builds through `scripts/run-locked.mjs`.

---

## 2. Phase-Barrier Execution Protocol (`0-Worktree` Default)

### Phase 0 — Pre-Flight, Presets & Spec-First Test Matrix (`Orchestrator`)
1. **Git Check:** Run `git status --short` and verify a non-`main`/`master` working branch; ask the user if uncommitted changes exist.
2. **Preset Detection (`D5`):** Run `node <bundle>/scripts/detect-presets.mjs --repo <repoRoot> --write` to detect ecosystem presets (`dotnet`, `node`, `python`, `rust`, `go`, `jvm`) and write `.swarm/swarm.config.json`.
3. **State & Role Registry Init (`D3`, `D6`):** Create `.swarm/SHARED_MEMORY.md` with `- **Status:** \`ACTIVE\``, record the **Dynamic Roster Rationale**, create `.swarm/inbox.md` and `.swarm/artifacts/`, and write `.swarm/roles.json`.
4. **Spine-First & Spec-First Test Matrix:** Freeze shared interfaces/DTOs first if `>= 2` coders are needed, and author the mandatory `Spec-First Test Matrix` (`null`, empty, boundary, duplicate, malformed/untrusted inputs) in `.swarm/SHARED_MEMORY.md`. *Orchestrator never edits production or test code.*

### Phase 1 — Disjoint Write Phase (`workspace: "inherit"` · `Phase Barrier`)
- `code-agent` edits only its `owns` globs.
- `test-agent` authors tests strictly from the `Spec-First Test Matrix` and contracts without reading `code-agent`'s draft implementation.
- **Phase Barrier:** Heavy preset commands are withheld until both write lanes report completion.

### Phase 2 — Single-Flight Verification & Conditional Audits (`D4`)
1. `fast-executor` runs lint/compile via `node <bundle>/scripts/run-locked.mjs --wait 120 -- <buildCmd>`, followed sequentially by `test-agent` running `node <bundle>/scripts/run-locked.mjs --wait 120 -- <testCmd>` with preset `safeFlags`.
2. In parallel (`0` build lock contention): conditional `security-agent` audits `git diff` using its read-only `commandAllowlist`; conditional `ui-agent` inspects UI/console (`0 console errors`) and stores screenshots under `.swarm/artifacts/`.

### Phase 3 — Bounded Repair (`N = 2` Escalation & Circuit Breaker)
- Route defects back to the owning write role (`code-agent` or `test-agent`) and re-verify under `run-locked.mjs`.
- **Local Retry Limit (`N = 2`):** After 2 consecutive failures on the same issue, stop and write `[escalate]` to Orchestrator / `.swarm/inbox.md`. Never self-resolve cross-lane git conflicts.
- **Circuit Breaker:** Halt at `BLOCKED_ESCALATED_TO_HUMAN` if unresolved after 2 Orchestrator re-plans.
- Once green, conditional `docs-agent` syncs assigned documentation against verified code without shell access.

### Phase 4 — Cross-Model Final Audit, Lifecycle Close & Human Gate (`Orchestrator`)
1. Audit `git status --short` and `git diff` against every role's `owns` / `mustNotTouch`, `Test Matrix` coverage, and **0 deleted/weakened assertions**.
2. Re-run the proof test command via `run-locked.mjs` (`exit code = 0`) and spot-check `file:line` citations.
3. Record verified outputs in `Evidence Ledger`, flip `- **Status:** \`CLOSED\`` in `.swarm/SHARED_MEMORY.md` (returning the repo to normal single-agent mode while keeping `Deployment: LOCKED — PENDING_USER_APPROVAL`), and report in the user's language.

---

## 3. Compact Brief & `.swarm/inbox.md` Templates

### Worker Brief
```text
ROLE: <role> | TASK: <id> | TIER: <tier> | WS: inherit
OWNS: <globs or READ_ONLY> | MUST NOT TOUCH: <globs>
SAFE_FLAGS / LOCK: node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>
DONE MEANS: <verifiable criteria> | REPORT TO: Orchestrator + .swarm/inbox.md
```

### `[done]` Entry
```text
[done] TASK: <id> | ROLE: <role> | TOUCHED: <paths or NONE>
CHANGES/FINDINGS: <path:line> — <concise fact>
PROOF: `<cmd>` -> exit <code> | <3–8 line snippet>
```

### `[escalate]` Entry (`Attempts: 2/2`)
```text
[escalate] TASK: <id> | ROLE: <role> | FAIL: `<cmd>` (exit <code>) at <path:line>
TRIED: (1) <attempt 1>; (2) <attempt 2>
ERROR: <raw snippet> | SUSPECT: <contract/spec/logic issue>
```
