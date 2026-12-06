# Swarm Shared Memory & Evidence Ledger (SHARED_MEMORY)

> Per-repo runtime state at `.swarm/SHARED_MEMORY.md` (gitignored). Keep entries in concise English.

## 1. Active Spec & Repo Commands
- **Swarm Title:** `<filled by Orchestrator>`
- **Working Branch:** `<non-main/master>`
- **Source Plan:** `<e.g. docs/plans/YYYY-MM-DD-task.md>`
- **Repo Commands:** Lint: `<cmd>` | Build: `<cmd>` | Test: `<cmd>`

## 2. Shared Contracts & Spine Files
- `<Exact function signatures, DTOs, interfaces>`

## 3. Spec-First Test Matrix (`TIER_1_FRONTIER` Authored)
`@test-agent` must implement all cases below in Phase 1 before reading `@code-agent` code (keep 100% of existing assertions):
- [ ] `TC-01 (Happy Path):` `<input -> expected>`
- [ ] `TC-02 (Boundary / Edge):` `<empty / boundary / duplicate -> expected>`
- [ ] `TC-03 (Invalid / Security):` `<malformed / untrusted -> safe handling>`

## 4. Single-Owner Task Matrix (`0-Worktree` · `workspace: inherit`)

| Task | Owner | Tier | OWNS | MUST NOT TOUCH | Phase | Retries (`<=2`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| `T-CODE` | `@code-agent` | `TIER_2` | `src/**` | `tests/**`, `docs/**`, `README.md`, `CHANGELOG.md` | `PENDING` | `0/2` |
| `T-TEST` | `@test-agent` | `TIER_2` | `tests/**` | `src/**`, `docs/**` | `PENDING` | `0/2` |
| `T-SEC` | `@security-agent` | `TIER_2` | `READ_ONLY` | All file writes | `PENDING` | `0/2` |
| `T-UI` | `@ui-agent` | `TIER_2` | `READ_ONLY` (`.swarm/artifacts/`) | All repo writes | `PENDING` | `0/2` |
| `T-DOCS` | `@docs-agent` | `TIER_2` | `README.md`, `CHANGELOG.md`, `docs/**` | `src/**`, `tests/**` | `PENDING` | `0/2` |
| `T-EXEC` | `@exec-1` | `TIER_3` | `READ_ONLY` (`--check`) | Code/test edits | `PENDING` | `0/2` |

## 5. Evidence Ledger

| Task | Agent | Proof Command | Exit | Key Evidence (`file:line` & snippet) | L1 Sign-off |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `-` | `-` | `-` | `-` | `<pending>` | `PENDING` |

## 6. Human Release Gate (Law #5)
- **Verification:** `NOT_READY`
- **Deployment:** `LOCKED — PENDING_USER_APPROVAL`
