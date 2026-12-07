# Swarm Shared Memory & Evidence Ledger (`SHARED_MEMORY`)

> Per-repo runtime state at `.swarm/SHARED_MEMORY.md` (gitignored). Keep entries in concise English.
> Swarm enforcement hooks are active **only** while `- **Status:** \`ACTIVE\`` is present below; Orchestrator flips it to `CLOSED` at Phase 4 completion.

## 1. Lifecycle Status, Presets & Repo Commands
- **Status:** `ACTIVE`
- **Swarm Title:** `<filled by Orchestrator>`
- **Spawning Mode:** `<Enforced (invoke_subagent / Task) | Trusted (/swarm) | Mode B (SWARM_ROLE)>`
- **Working Branch:** `<non-main/master>`
- **Source Plan:** `<e.g. docs/plans/YYYY-MM-DD-task.md>`
- **Active Presets:** `<from detect-presets.mjs -> .swarm/swarm.config.json>`
- **Locked Runner:** `node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>`
- **Repo Commands:** Lint: `<cmd>` | Build: `<cmd>` | Test: `<cmd>`

## 2. Dynamic Roster Rationale (`D11`)
- **Core (Always):** `code-agent`, `test-agent`, `fast-executor`
- **Conditional `security-agent`:** `<INCLUDED | SKIPPED — reason (input boundaries / auth / I/O / deps)>`
- **Conditional `ui-agent`:** `<INCLUDED | SKIPPED — reason (matches preset uiGlobs)>`
- **Conditional `docs-agent`:** `<INCLUDED | SKIPPED — reason (docs scope / CLI / public API changes)>`

## 3. Coordination & `.swarm/inbox.md` Protocol (`D1` · `D6` · `D9`)
- Orchestrator registers worker sessions in `.swarm/roles.json` (`sessions.<sessionId> = { role, owns, mustNotTouch }`, or `roles.<role>` for `SWARM_ROLE` Mode B).
- `.swarm/SHARED_MEMORY.md`, `.swarm/roles.json`, and `.swarm/swarm.config.json` are **Orchestrator-only**.
- Workers append concise `[done]` or `[escalate]` blocks to `.swarm/inbox.md` (and return them directly to Orchestrator) and store temporary captures exclusively under `.swarm/artifacts/`.

## 4. Shared Contracts & Spine Files
- `<Exact function signatures, DTOs, interfaces>`

## 5. Spec-First Test Matrix (`TIER_1_FRONTIER` Authored)
`test-agent` must implement all cases below in Phase 1 before reading `code-agent` drafts (keep 100% of existing assertions):
- [ ] `TC-01 (Happy Path):` `<input -> expected>`
- [ ] `TC-02 (Boundary / Edge):` `<empty / boundary / duplicate -> expected>`
- [ ] `TC-03 (Invalid / Security):` `<malformed / untrusted -> safe handling>`

## 6. Single-Owner Task Matrix (`0-Worktree` · `workspace: inherit`)

| Task | Owner | Tier | OWNS | MUST NOT TOUCH | Phase | Retries (`<=2`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| `T-CODE` | `code-agent` | `TIER_2_SPECIALIST` | `src/**` | `tests/**`, `docs/**`, `README.md`, `CHANGELOG.md` | `PENDING` | `0/2` |
| `T-TEST` | `test-agent` | `TIER_2_SPECIALIST` | `tests/**` | `src/**`, `docs/**` | `PENDING` | `0/2` |
| `T-EXEC` | `fast-executor` | `TIER_3_FAST_CHEAP` | `READ_ONLY` (`run-locked`) | All repo file edits | `PENDING` | `0/2` |
| `T-SEC` | `security-agent` | `TIER_2_SPECIALIST` | `READ_ONLY` | All repo file edits | `OPTIONAL` | `0/2` |
| `T-UI` | `ui-agent` | `TIER_2_SPECIALIST` | `READ_ONLY` (`.swarm/artifacts/**`) | All repo file edits | `OPTIONAL` | `0/2` |
| `T-DOCS` | `docs-agent` | `TIER_2_SPECIALIST` | `README.md`, `CHANGELOG.md`, `docs/**` | `src/**`, `tests/**` | `OPTIONAL` | `0/2` |

## 7. Evidence Ledger

| Task | Role | Proof Command | Exit | Key Evidence (`file:line` & snippet) | L1 Sign-off |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `-` | `-` | `-` | `-` | `<pending>` | `PENDING` |

## 8. Human Release Gate (Law #5)
- **Verification:** `NOT_READY`
- **Deployment:** `LOCKED — PENDING_USER_APPROVAL`
