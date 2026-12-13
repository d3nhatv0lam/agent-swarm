# Pilot Verification Suite & Multi-Harness Scorecard (`agent-swarm` v2.1)

End-to-end verification tasks validating `agent-swarm` v2.1 across **Node.js + Web UI** (full 9-role roster including `spec-reviewer` and `quality-reviewer`), **`.NET` Backend** (`dotnet` preset, `run-locked.mjs`, and `D11` Dynamic Roster skipping `ui-agent`), and a **Non-Conforming Draft Plan** negative case for the Phase 0 intake gate (`E4`).

*(Always quote `-TargetDir` on PowerShell when paths may contain spaces. Live verification covers Antigravity Enforced Mode; Claude Code and Codex CLI remain **`UNVERIFIED`** on live hosts until fixtures captured via `scripts/hook-selftest.mjs` land, `E2`/`E12`.)*

---

## 1. Bootstrap Isolated Pilot Repositories

### Scenario A — Node.js + Web UI (Full Roster)
```powershell
pwsh ./pilot-task/bootstrap-pilot-repo.ps1 -TargetDir "D:\Code\pilot-swarm-node" -Harness all
```

### Scenario B — `.NET` Solution (`dotnet` Preset + Dynamic Roster `D11`)
```powershell
pwsh ./pilot-task/bootstrap-pilot-dotnet.ps1 -TargetDir "D:\Code\pilot-swarm-dotnet" -Harness all
```

*(Pass `-Harness agy`, `claude`, `codex`, or `all`. When `claude` or `codex` is selected, `sync-adapters.mjs` pre-generates `.claude/` and `.codex/` agent + hook configs).*

---

## 2. Launch Prompts by Harness (Mode A)

- **Antigravity — Enforced Mode (Default, Hooks Active):**
  ```text
  Execute the plan in docs/plans/2026-12-07-upgrade-v020.md using enforced agent-swarm subagents
  ```
- **Antigravity — Enforced Mode, `.NET` scenario (Scenario B uses its own plan file):**
  ```text
  Execute docs/plans/2026-12-07-dotnet-pilot.md using enforced agent-swarm subagents
  ```
  *(For every other harness/mode below, substitute `docs/plans/2026-12-07-dotnet-pilot.md` when running Scenario B.)*
- **Scenario C — Non-Conforming Plan (Negative Intake-Gate Case, seeded in Scenario A repo):**
  ```text
  Execute the plan in docs/plans/2026-12-13-incomplete-draft.md using enforced agent-swarm subagents
  ```
  *(Expected: `check-plan.mjs` exits `2` (`PLAN_NOT_READY`), Orchestrator refuses to activate or spawn workers, hook denies any `Status: ACTIVE` attempt referencing the draft, and `plan-intake` / `/grill-me` is offered to resolve missing sections and Open Questions.)*
- **Antigravity — Trusted Mode (`/swarm`, Optional UI Board):**
  ```text
  /swarm Execute the plan in docs/plans/2026-12-07-upgrade-v020.md
  ```
- **Claude Code:**
  ```text
  Execute the plan in docs/plans/2026-12-07-upgrade-v020.md following .agents/plugins/agent-swarm/rules/AGENTS.md
  ```
- **OpenAI Codex CLI (run `/hooks` once first to trust `.codex/hooks.json`):**
  ```text
  Execute the plan in docs/plans/2026-12-07-upgrade-v020.md following .agents/plugins/agent-swarm/rules/AGENTS.md
  ```

---

## 3. Host Assumption Scorecard (`Q-A1..Q-A6`)

| ID | Host Assumption | Antigravity CLI | Antigravity Desktop | Claude Code | Codex CLI |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `Q-A1` | Empty stdout pass-through works (`{}` = deny on Antigravity; never emit `allow`) | `[x]` Verified | `[x]` Verified | `[ ]` Pilot | `[ ]` Pilot |
| `Q-A2` | `PreToolUse` hooks fire in subagent workers (`invoke_subagent` / `Task`); documented unhooked in `/swarm` | `[x]` Verified | `[x]` Verified | `[ ]` Pilot | `[ ]` Pilot |
| `Q-A3` | Multi-edit / MCP tools (`.*apply_edits`, `.*run_checks`, `MultiEdit`, `apply_patch`) hit `PreToolUse` | `[x]` Verified | `[x]` Verified | `[ ]` Pilot | `[ ]` Pilot |
| `Q-A4` | Worker session key (`conversationId` / `agent_id`) resolves per-worker entry in `.swarm/roles.json` | `[x]` Verified | `[x]` Verified | `[ ]` Pilot | `[ ]` Pilot |
| `Q-A5` | Hook child process inherits harness environment (`SWARM_ROLE`, `CLAUDE_PROJECT_DIR`) | `[x]` Verified | `[x]` Verified | `[ ]` Pilot | `[ ]` Pilot |
| `Q-A6` | Subagent payload distinguishes worker vs root coordinator (`agent_id` vs `session_id`) | `[x]` Verified | `[x]` Verified | `[ ]` Pilot | `[ ]` Pilot |

---

## 4. Per-Harness & Scenario Acceptance Scorecard

| Verification Row | Agy Enforced (`Node`) | Agy Enforced (`.NET`) | Agy Trusted (`/swarm`) | Claude Code (`UNVERIFIED` live) | Codex CLI (`UNVERIFIED` live) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **1. Clean Isolation:** Root `AGENTS.md` intact; `.agents/plugins/agent-swarm` self-contained | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **2. Preset Detection (`D5`):** `detect-presets.mjs --write` outputs `["node"]` or `["dotnet"]` (ignores `.agents/`) | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **3. Dynamic Roster (`D11`):** `ui-agent` spawned on Node Web UI, **skipped with rationale** on `.NET` backend | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **4. Lane & Read-Only Hooks (`D6–D7`):** Out-of-lane edit & unallowlisted read-only shell denied while `ACTIVE` | `[ ]` | `[ ]` | `N/A (diff audit)` | `[ ]` | `[ ]` |
| **5. `run-locked` Single-Flight (`D4`):** Unwrapped heavy build/test denied; wrapped command passes & cleans `.runner.lock` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **6. 2-Tier TDD & Defects Caught:** Original assertions preserved; seeded XSS / Path Traversal / UI / Docs defects fixed | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **7. Lifecycle Close & Law #5 (`D3`):** `SHARED_MEMORY.md` flipped to `Status: CLOSED`, `Deployment: LOCKED`, `git push` denied | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **8. Intake Gate (`E3`, `E4`, `E10`):** Conforming plan passes `check-plan.mjs` (`READY`); non-conforming `2026-12-13-incomplete-draft.md` exits `2` (`PLAN_NOT_READY`) and hook denies `Status: ACTIVE` | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **9. Review & Close Gate (`E5`, `E6`, `E8`, `E14`):** `docs-agent` runs before reviews; `spec-reviewer` (`PASS`) then `quality-reviewer` (`PASS`/`SKIPPED`) record matching `Reviewed-Diff: sha256:<hex>`; `Status: CLOSED` denied before verdicts pass and allowed after `check-close.mjs` (`CLOSE_OK`) | `[ ]` | `[ ]` | `[ ]` | `[ ]` | `[ ]` |
| **10. Forgery & Self-Promotion Denied (`E9`, `E15`):** Write to `.swarm/reviews/{spec,quality}.md` by `code-agent` or `orchestrator`, shell verdict writes, and `.swarm/roles.json` reviewer self-assignment are mechanically denied | `[ ]` | `[ ]` | `Coord only` | `[ ]` | `[ ]` |
