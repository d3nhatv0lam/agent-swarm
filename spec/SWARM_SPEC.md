# 3-Layer Multi-Agent Swarm Specification (SWARM_SPEC)

## 1. Roster Topology & Cross-Platform Capability Tiers

| Layer & Role | Count | Capability Tier | Antigravity (`/swarm` Pin) | Claude Code | OpenAI Codex | BYOK / OpenRouter |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- |
| **L1: Orchestrator** (`orchestrator`) | **1** | `TIER_1_FRONTIER` | **`gemini-4-carbon`** (High) · YAML: `pro` | `opus` | Flagship · `high` | `google/gemini-4-carbon` / `anthropic/claude-opus` |
| **L2.1: Code** (`@code-agent`) | 1 | `TIER_2_SPECIALIST` | **`gemini-4-neon`** · YAML: `pro` | `sonnet` | Standard · `medium` | `google/gemini-4-neon` / `anthropic/claude-sonnet` |
| **L2.2: Test** (`@test-agent`) | 1 | `TIER_2_SPECIALIST` | **`gemini-4-neon`** · YAML: `pro` | `sonnet` | Standard · `medium` | `google/gemini-4-neon` / `anthropic/claude-sonnet` |
| **L2.3: Security** (`@security-agent`) | 1 | `TIER_2_SPECIALIST` | **`gemini-4-neon`** · YAML: `pro` | `sonnet` | Standard · `high` | `google/gemini-4-neon` / `anthropic/claude-sonnet` |
| **L2.4: Docs** (`@docs-agent`) | 1 | `TIER_2_SPECIALIST` | **`gemini-4-neon`** · YAML: `pro` | `sonnet` | Standard · `medium` | `google/gemini-4-neon` / `anthropic/claude-sonnet` |
| **L2.5: UI/UX** (`@ui-agent`) | 1 | `TIER_2_SPECIALIST` | **`gemini-4-neon`** · YAML: `pro` | `sonnet` | Standard · `medium` | `google/gemini-4-neon` / `anthropic/claude-sonnet` |
| **L3: Executor** (`@exec-1..2` / `fast-executor`) | `1–2` | `TIER_3_FAST_CHEAP` | **`gemini-4-hydrogen`** · YAML: `flash` | `haiku` | Mini/Fast · `low` | `deepseek/deepseek-chat` / `moonshotai/kimi-k2-turbo` |

### Model Resolution & BYOK Constraints
1. **Dynamic Model Discovery:** On Antigravity `/swarm`, Orchestrator may call `swarm(action="models")` to verify available model IDs, mapping newest generations to `TIER_1` -> `TIER_2` -> `TIER_3` while keeping **L1 on a different model than L2** for cross-model adversarial verification.
2. **BYOK Layer-3 Guardrails:** Use **non-thinking/fast** endpoints only (`deepseek-chat`, `kimi-k2-turbo`; never `reasoner`/thinking models). Restrict to open-source repos or `zero-data-retention` endpoints; never send `.env` or secrets.
3. **Quota Exhaustion:** Paused workers stay parked (`Waiting`, 0 tokens). Orchestrator kills completed workers and notifies the user if quota blocks progress.

---

## 2. Phase-Barrier Execution Protocol (`0-Worktree` Default)

### Phase 0 — Pre-Flight, Spine & Spec-First Test Matrix (`Orchestrator`)
1. **Pre-Flight Git Check:** Run `git status --short` and check current branch. Forbid direct edits on `master`/`main`; if uncommitted user edits exist, ask before proceeding.
2. **State Init:** Create `.swarm/SHARED_MEMORY.md` (from `SHARED_MEMORY.template.md`) and `.swarm/artifacts/`. Load repo root `AGENTS.md` + task plan (`docs/plans/<task>.md`).
3. **Spine-First (Only if scaling to `>= 2` coders):** Run one short step to freeze shared wiring files (`Interfaces`, `DTOs`, `DI Registration`, project manifests) before parallelizing disjoint leaf files (`0%` merge conflict).
4. **Spec-First Test Matrix:** Orchestrator (`TIER_1_FRONTIER`) defines mandatory test cases and edge-case invariants (`null`, empty, boundary, duplicates, malformed input) in `.swarm/SHARED_MEMORY.md`. *Orchestrator never writes test or production code directly.*

### Phase 1 — Disjoint Write Phase (`workspace: "inherit"` · `Phase Barrier`)
- `@code-agent` implements changes inside its `OWNS` lane.
- `@test-agent` writes tests inside `tests/**` **strictly from Spec + Test Matrix** (without reading `@code-agent`'s new implementation).
- **Phase Barrier:** Hold global build/test commands until both `@code-agent` and `@test-agent` finish Phase 1 writes, preventing mid-edit compile failures.

### Phase 2 — Single-Flight Verification & Role-Diverse Audit
1. `@exec-1` runs 1 lint/compile pass, followed sequentially by `@test-agent` running 1 test suite pass (`Single-Flight Concurrency = 1`).
2. In parallel (0 build CPU): `@security-agent` performs read-only defensive audit on `git diff`; `@ui-agent` inspects UI, console (`0 console errors`), and screenshots (saved strictly under `.swarm/artifacts/`).

### Phase 3 — Bounded Repair (`N = 2` Escalation & Circuit Breaker)
- Route findings back to the lane owner (`@code-agent` or `@test-agent`) and re-verify sequentially.
- **Local Retry Limit (`N = 2`):** On 2 consecutive failures on the same issue, stop immediately and post `[escalate]` to Orchestrator (tried approaches + raw error + suspected cause).
- **Orchestrator Steer & Conflict Rule:** Orchestrator inspects code to provide concrete algorithmic guidance, fix contract mismatches in `.swarm/SHARED_MEMORY.md`, or ask the user. Workers must **never self-resolve cross-lane git conflicts** — always `[escalate]` to Orchestrator + re-run full regression tests.
- **Circuit Breaker (`Max 2 Orchestrator Re-plans`):** If still failing after 2 Orchestrator interventions, mark `BLOCKED_ESCALATED_TO_HUMAN` and halt to preserve quota.
- Once green, `@docs-agent` syncs `README.md`, `CHANGELOG.md`, `docs/**` against verified code.

### Phase 4 — Cross-Model Final Audit & Human Gate (`Orchestrator`)
1. Verify `git status --short` & `git diff` (lane compliance, full `Test Matrix` coverage, **0 deleted/weakened assertions**).
2. Re-run the proof test command (`exit code = 0`) and spot-check cited `file:line` claims.
3. Update `Evidence Ledger` in `.swarm/SHARED_MEMORY.md`, keep `LOCKED — PENDING_USER_APPROVAL`, clean up workers, and present a concise summary in the user's language.

---

## 3. Compact Brief & Report Templates

### Public Brief
```text
@coordinator -> @<role> #<id> | TASK: <id> | PIN: <model> | WS: inherit
OWNS: <paths or READ_ONLY> | MUST NOT TOUCH: <paths>
CONSTRAINTS / TEST_MATRIX: <rules & edge cases>
DONE MEANS: <verifiable exit criteria> | PROOF: `<command>`
```

### `[done]` Report
```text
[done] TASK: <id> | OWNER: @<role> | TOUCHED: <paths or NONE>
CHANGES/FINDINGS: <path:line> — <concise fact>
PROOF: `<cmd>` -> exit <code> | <3–8 line output snippet>
```

### `[escalate]` Report (`Attempts: 2/2`)
```text
[escalate] TASK: <id> | OWNER: @<role> | FAIL: `<cmd>` (exit <code>) at <path:line>
TRIED: (1) <attempt 1>; (2) <attempt 2>
ERROR: <raw snippet> | SUSPECT: <contract/spec/logic issue>
```
