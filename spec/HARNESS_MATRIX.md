# Multi-Harness Enforcement Matrix & Tier Architecture (`HARNESS_MATRIX` v2.1)

This document records the **Tier 1 / Tier 2 harness architecture (`E1`, `E11`)**, which capabilities are **mechanically enforced by runtime hooks** versus **executed manually via CLI scripts**, and which payload contracts remain **`UNVERIFIED`** pending live host capture (`E2`, `E12`).

## 1. Harness Tiers & Adapter Matrix (`E1` · `E2` · `E3` · `E7` · `E11` · `E12`)

- **Tier 1 — Full Native Agents, `PreToolUse` Hooks, Reviewers & `plan-intake`:**
  - **Antigravity** (native plugin bundle; **Enforced Mode** via `invoke_subagent`, plus optional **Trusted Mode** via `/swarm` where Coordinator is hooked and worker turns are unhooked).
  - **Claude Code** (`node scripts/sync-adapters.mjs --target claude` → `.claude/agents/*.md`, `.claude/skills/plan-intake/SKILL.md`, `.claude/settings.json`). **Hook payloads & enforcement VERIFIED on live host (2026-12-19, Claude Code CLI 2.1.353; `tests/fixtures/claude/live-probe-2026-12-19.jsonl` asserted by `tests/claude-contract.test.mjs`). Full swarm pilot still pending.**
  - **OpenAI Codex CLI** (`node scripts/sync-adapters.mjs --target codex` → `.codex/agents/*.toml`, `.agents/skills/plan-intake/SKILL.md`, `.codex/hooks.json`). **Unit-tested & doc-contract tested; live host payload `UNVERIFIED` (`E2`, `E12`).**
- **Tier 2 — Generic `AGENTS.md` (`node scripts/sync-adapters.mjs --target generic` — Best-Effort, No Hooks):**
  - Supports Cursor, Gemini CLI, OpenCode, Windsurf, Aider, and any `AGENTS.md`-aware coding agent (`E1`, `E11`).
  - Merges a `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` block into repo `AGENTS.md` (never overwriting user content outside markers; idempotent on re-run) and exports `.agent-swarm/roles/*.md` (9 roles) plus `.agent-swarm/plan-intake.md` with rewritten bundle paths. All gates run manually via CLI scripts.

| Capability / Assumption | Antigravity (**Tier 1 — Enforced**: `invoke_subagent`) | Antigravity (**Tier 1 — Trusted**: `/swarm`) | Claude Code (**Tier 1 — hooks VERIFIED live**) | OpenAI Codex CLI (**Tier 1 — `UNVERIFIED`**) | Generic `AGENTS.md` (**Tier 2 — No Hooks**) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Contract Verification Status** | **VERIFIED** (live CLI + Desktop fixtures in `tests/fixtures/agy/`) | **VERIFIED** (`tests/fixtures/agy/desktop-probe-swarm.jsonl`) | **VERIFIED** (live CLI fixture `tests/fixtures/claude/live-probe-2026-12-19.jsonl`; live denials observed for Law #5 `git push` in the root session and Law #2 review-verdict forgery inside a subagent; doc-sourced samples kept in `tests/fixtures/claude/doc-sourced-contracts.json`) | **UNIT-TESTED / `UNVERIFIED` on live host** (`tests/fixtures/codex/doc-sourced-contracts.json`; capture via `scripts/hook-selftest.mjs --harness codex`) | **VERIFIED** deterministic marker merge & CLI scripts (no hook protocol assumed) |
| **Hook Registration** | Root `hooks.json` (`PreToolUse` + `PostToolUse` on `invoke_subagent`) → `scripts/hook-agy.mjs` | Coordinator hooked; **worker turns NOT hooked** | `.claude/settings.json` (merged) → `scripts/hook-claude.mjs` | `.codex/hooks.json` (merged, requires `/hooks` trust) → `scripts/hook-codex.mjs` | **None** (manual CLI scripts) |
| **Pass-Through / Deny Wire Format (`D2`)** | Pass: empty stdout (`exit 0`, `{}` = DENY!; `PostToolUse` always `PASS`) · Deny: `{"decision":"deny","reason":"..."}` | Coordinator only | Pass: empty stdout (`exit 0`) · Deny: `hookSpecificOutput.permissionDecision = "deny"` | Pass: empty stdout (`exit 0`) · Deny: reason on `stderr`, `exit 2` | N/A (CLI exit codes `0` / `2` / `1`) |
| **Per-Worker Session & Subagent Identity (`D6`)** | `conversationId` (root: `rootConversationId`); `isSubagent: conversationId !== rootConversationId`; `PostToolUse(invoke_subagent)` auto-binds `TypeName` in read-only `.swarm/.hook-sessions.json`; root fallback: `roles.defaultMainRole` | None in worker turns | `agentId = agent_id ?? subagent_id ?? subagents/agent-*.jsonl`; `agentType = agent_type ?? subagent_type`; synthetic `${rootSessionId}#role:${agentType}` when `agentId` absent; unmapped `isSubagent` locked `readOnly`; root fallback: `roles.defaultMainRole` (`SWARM_ROLE` Mode B) | Same `agentId` / `agentType` / `subagents/agent-*.jsonl` / `${rootSessionId}#role:${agentType}` / unmapped `isSubagent` `readOnly` lock & `roles.defaultMainRole` (`SWARM_ROLE` Mode B) | N/A |
| **`plan-intake` Skill (`E3`)** | `skills/plan-intake/SKILL.md` (delegates interview to `/grill-me` when present) | Same as Antigravity Enforced | `.claude/skills/plan-intake/SKILL.md` (bundle paths rewritten) | `.agents/skills/plan-intake/SKILL.md` (bundle paths rewritten) | `.agent-swarm/plan-intake.md` (referenced from `AGENTS.md` marker block) |
| **Reviewer Roles & Model Diversity (`E5`, `E7`)** | `agents/{spec,quality}-reviewer.md` · `TIER_2_REVIEWER` (`agy.subagentModel`: `flash`, overridable via `roleOverrides` e.g. `inherit`, `R2`) | `agy.swarmPin` distinct from `TIER_2_SPECIALIST` | `.claude/agents/{spec,quality}-reviewer.md` (`TIER_2_REVIEWER` ≠ `TIER_2_SPECIALIST` in `models.json`; tools: `Read, Glob, Grep, Write, Bash`) | `.codex/agents/{spec,quality}_reviewer.toml` (`sandbox_mode = "read-only"`, distinct `TIER_2_REVIEWER` `effort = "high"`) | `.agent-swarm/roles/{spec,quality}-reviewer.md` |

---

## 2. Per-Gate Enforcement Matrix (Hard Hook vs Manual Script)

| Gate / Invariant | Antigravity (**Enforced**) | Antigravity (`/swarm` **Trusted**) | Claude Code (**Tier 1** — hooks VERIFIED live) | Codex CLI (**Tier 1** — `UNVERIFIED` live, after `/hooks`) | Generic `AGENTS.md` (**Tier 2**) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 0 Two-Stage Plan Gate (`E4`, `plan.requireAudit`)** | **Hard Hook** (denies `Status: ACTIVE` if `Source Plan` fails `check-plan`/`globsOverlap`, escapes repo, or lacks `.swarm/reviews/plan.md` `PASS` + `Reviewed-Plan` when `plan.requireAudit: true` on multi-agent plans) + `check-plan.mjs [--fingerprint]` | **Hard Hook** on Coordinator `SHARED_MEMORY.md` write + `check-plan.mjs` | **Hard Hook** + `check-plan.mjs` | **Hard Hook** + `check-plan.mjs` | **Manual CLI** (`check-plan.mjs --plan <path> --json` / `--fingerprint`, exit `0` / `2`) |
| **Phase 0 `Base Commit` Pin (`E14`)** | **Hard Hook** (denies `Status: ACTIVE` without immutable hex commit SHA; blocks mid-run mutation) | **Hard Hook** on Coordinator `SHARED_MEMORY.md` write | **Hard Hook** | **Hard Hook** | **Manual CLI** (`check-close.mjs` rejects missing/invalid `Base Commit`) |
| **Soft Single-Agent Size Gate (`E10`)** | **Soft Advisory** (`SUGGEST_SINGLE_AGENT` → Orchestrator asks user) | **Soft Advisory** | **Soft Advisory** | **Soft Advisory** | **Soft Advisory** (`check-plan.mjs` output) |
| **Per-Lane `owns` / `mustNotTouch`, Linked Worktrees & `commandAllowlist` (Law #1, #2)** | **Hard Hook** (file tools + symlink/junction realpath + linked-worktree `resolveSwarmDir` / `effectiveSwarmRels`; quote-aware heuristic on shell) + native `tools:` | **Advisory Brief** + Phase-4 `git diff <baseCommit>` audit | **Hard Hook** + `.claude/agents/*.md` `tools:` | **Hard Hook** + `.codex/agents/*.toml` `sandbox_mode = "read-only"` | **Advisory** (`.agent-swarm/roles/*.md` + `scripts/worktree.mjs` + manual `git diff` audit) |
| **Dependency & Lockfile Mutation Guard (`#6`)** | **Hard Hook while `ACTIVE`** (blocks mutating `node`/`dotnet`/`rust`/`python`/`go` installs; allows frozen installs or explicit opt-in) | Coordinator only; `/swarm` workers unhooked | **Hard Hook while `ACTIVE`** | **Hard Hook while `ACTIVE`** | **Advisory** (`AGENTS.md` + Phase-4 `git diff` audit) |
| **Single-Flight Build/Test Lock (Law #4)** | **Hard Hook** (denies unwrapped heavy cmds) + **Hard OS Lock** (`run-locked.mjs`) | **Manual Wrapper** + **Hard OS Lock** (`run-locked.mjs`) | **Hard Hook** + **Hard OS Lock** | **Hard Hook** + **Hard OS Lock** | **Manual Wrapper** + **Hard OS Lock** (`run-locked.mjs`) |
| **Review Verdict & `.hook-sessions.json` Anti-Forgery (`E9`)** | **Hard Hook 24/7** (`.swarm/.hook-sessions.json` read-only for all agents; `.swarm/reviews/{spec,quality,plan}.md` locked to matching reviewer across `repoRoot` & linked-worktree `swarmDir`; shell writes & symlinks/hardlinks rejected) | Coordinator blocked by hook; `/swarm` workers unhooked (post-hoc audit) | **Hard Hook 24/7** | **Hard Hook 24/7** *(Note: Codex `read-only` sandbox may require write approval or returning verdict artifact if live sandbox blocks `.swarm/reviews/*`, `R3`)* | **Advisory** (`AGENTS.md` + `check-close.mjs` anti-symlink/hardlink check) |
| **Reviewer No-Self-Promotion & Host-Bound Identity (`E15`)** | **Hard Hook 24/7** (`PostToolUse(invoke_subagent)` locks `TypeName` in `.hook-sessions.json`; blocks caller self-assignment, `defaultMainRole` reviewer, `#role:<tag>` mismatch, dual writer+reviewer role, active session deletion/mutation, & shell writes) | Coordinator blocked from self-assignment; `/swarm` workers unhooked | **Hard Hook 24/7** (`agent_type` locks role before `roles.sessions`; `#role:<tag>` mismatch blocked) | **Hard Hook 24/7** (`agent_type` locks role before `roles.sessions`; `#role:<tag>` mismatch blocked) | **Best-Effort Advisory** (no session hook) |
| **Phase 2.5/4 Diff Fingerprint & Close Gate (`E8`, `E14`)** | **Hard Hook** (denies `Status: CLOSED` / deactivation unless `checkClose`, `Base Commit` E6 thresholds, & `sha256` diff/staged/untracked fingerprint pass) + `check-close.mjs` | **Hard Hook** on Coordinator `SHARED_MEMORY.md` write + `check-close.mjs` | **Hard Hook** + `check-close.mjs` | **Hard Hook** + `check-close.mjs` | **Manual CLI** (`node <bundle>/scripts/check-close.mjs --repo . --fingerprint` & `--json`, exit `0` / `2`) |
| **Law #5 Human Release Gate (`git push`, publish, deploy)** | **Hard Hook 24/7** (even when idle) | **Hard Hook** on Coordinator; **Advisory** on `/swarm` workers | **Hard Hook 24/7** | **Hard Hook 24/7** | **Advisory** (`AGENTS.md` Law #5) |

---

## 3. `models.json` Per-Harness Key Routing (`E7`, `R2`)

[`models.json`](../models.json) maps the four capability tiers (`TIER_1_FRONTIER`, `TIER_2_SPECIALIST`, `TIER_2_REVIEWER`, `TIER_3_FAST_CHEAP`) plus optional `roleOverrides` across harnesses. Each harness exporter/runtime reads **only its own key** and ignores all other keys; per-repository overrides live in `.swarm/swarm.config.json` under `models.tiers.<TIER>.<harness>` and `models.roleOverrides.<role>.<harness>` (colliding reviewer/specialist overrides emit a non-blocking warning).

| `models.json` Key | Consumer | Value Schema | Diversity Mechanism (`TIER_2_REVIEWER` ≠ `TIER_2_SPECIALIST`) |
| :--- | :--- | :--- | :--- |
| `agy` | Antigravity runtime & `scripts/install.mjs` | `{ "subagentModel": "pro" \| "flash" \| "inherit", "swarmPin": "<model-id>" }` | Distinct `subagentModel` (Enforced Mode) and distinct `swarmPin` (`/swarm` Trusted Mode). |
| `claude` | `scripts/sync-adapters.mjs --target claude` | `"<model-alias>"` string written to `.claude/agents/*.md` frontmatter | Distinct alias between `TIER_2_REVIEWER` and `TIER_2_SPECIALIST`. |
| `codex` | `scripts/sync-adapters.mjs --target codex` | `{ "model": null \| "<model-id>", "effort": "low" \| "medium" \| "high" }` written to `.codex/agents/*.toml` | Distinct `effort` (`high` vs `medium`) or distinct explicit `model`. |
| `byok` | `scripts/sync-adapters.mjs --target byok --experimental` | `"<provider>/<model>"` string written to experimental BYOK routing output | Distinct provider/model string between `TIER_2_REVIEWER` and `TIER_2_SPECIALIST`. |

---

## 4. Live Payload Self-Test (`E12`) & Mode B Protocol (`D9`)

### Capturing Live Claude / Codex Fixtures (`scripts/hook-selftest.mjs`)
Contributors with Claude Code or Codex CLI access can verify and capture sanitized live hook fixtures without exposing local paths or credentials:
1. `node scripts/hook-selftest.mjs --harness claude|codex --repo <dir> --action enable` (backs up existing hook config, installs `hook-probe.mjs`, and prints the 4-step scripted tool-call prompt).
2. Run the 4 scripted tool calls in a fresh session (on Codex CLI, run `/hooks` first to approve `.codex/hooks.json`).
3. `node scripts/hook-selftest.mjs --harness claude|codex --repo <dir> --action sanitize` (redacts `<REPO>`, `<HOME>`, tokens/keys, `pid`/`ppid`, and non-whitelisted env into `tests/fixtures/<harness>/`, while explicitly preserving `agent_type` / `subagent_type` via `PRESERVED_SUBAGENT_KEYS` and sanitized `subagents/agent-<ID>.jsonl` transcript markers so subagent identity contracts remain testable).
4. `node scripts/hook-selftest.mjs --harness claude|codex --repo <dir> --action restore` (restores original hook config). Keep Claude/Codex labelled **`UNVERIFIED`** until a live fixture is committed and asserted in `tests/`.

### Mode B — Mixed-Harness Protocol (`D9`)
*(Unchanged from v2.0; out of scope for v2.1 live verification.)*
1. **Single Orchestrator:** Exactly **one** Orchestrator owns `.swarm/SHARED_MEMORY.md`, `.swarm/roles.json`, and `.swarm/swarm.config.json`.
2. **Role Identification via `SWARM_ROLE`:** Launch external worker terminals with `SWARM_ROLE=<role-name>` and lane globs under `roles.<role>` in `.swarm/roles.json` (`resolveRole()` locks canonical `readOnly`, `owns`, and `commandAllowlist` on reviewer roles, and `policy-core` denies `SWARM_ROLE` writer/reviewer conflicts).
3. **Coordination & Serialization:** Workers read `.swarm/SHARED_MEMORY.md`, append `[done]` / `[escalate]` reports to `.swarm/inbox.md`, and wrap heavy builds/tests in `node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>`.
