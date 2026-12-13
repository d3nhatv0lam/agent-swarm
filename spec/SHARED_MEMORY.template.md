# Swarm Shared Memory & Evidence Ledger (`SHARED_MEMORY`)

> Per-repo runtime state at `.swarm/SHARED_MEMORY.md` (gitignored). Keep entries in concise English.
> Swarm enforcement hooks fire **only** while the lifecycle line below is set to `ACTIVE`; Orchestrator transitions it to `CLOSED` after Phase 4 `check-close.mjs` passes.

## 1. Lifecycle Status, Presets & Repo Commands
- **Status:** `ACTIVE`
- **Swarm Title:** `<filled by Orchestrator>`
- **Spawning Mode:** `<Enforced (invoke_subagent / Task) | Trusted (/swarm) | Generic (AGENTS.md) | Mode B (SWARM_ROLE)>`
- **Working Branch:** `<non-main/master>`
- **Source Plan:** `<e.g. docs/plans/YYYY-MM-DD-task.md>`
- **Base Commit:** `<git rev-parse HEAD sha>`
- **Active Presets:** `<from detect-presets.mjs -> .swarm/swarm.config.json>`
- **Locked Runner:** `node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>`
- **Review & Close Gate:** `node <bundle>/scripts/check-close.mjs --repo . [--fingerprint | --json]`
- **Repo Commands:** Lint: `<cmd>` | Build: `<cmd>` | Test: `<cmd>`

## 2. Dynamic Roster Rationale (`D11` · `E5` · `E6`)
- **Core (Always):** `code-agent`, `test-agent`, `fast-executor`, `spec-reviewer`
- **Phase 2.5 `quality-reviewer`:** `<INCLUDED | SKIPPED — non-test/non-doc diff vs Base Commit < 30 lines and <= 2 files>`
- **Conditional `security-agent`:** `<INCLUDED | SKIPPED — reason (input boundaries / auth / I/O / deps)>`
- **Conditional `ui-agent`:** `<INCLUDED | SKIPPED — reason (matches preset uiGlobs)>`
- **Conditional `docs-agent`:** `<INCLUDED | SKIPPED — reason (docs scope / CLI / public API changes; runs before Phase 2.5 reviews)>`

## 3. Coordination & `.swarm/inbox.md` Protocol (`D1` · `D6` · `D9` · `E9` · `E15`)
- Orchestrator registers distinct worker/reviewer sessions in `.swarm/roles.json` (`sessions.<sessionId> = { role, owns, mustNotTouch }`, or `roles.<role>` for `SWARM_ROLE` Mode B). Self-promotion to reviewer roles and dual writer+reviewer sessions are denied; active sessions are non-removable and role-immutable.
- `.swarm/SHARED_MEMORY.md`, `.swarm/roles.json`, and `.swarm/swarm.config.json` are **Orchestrator-only**.
- `.swarm/reviews/spec.md` and `.swarm/reviews/quality.md` are writable **exclusively** by `spec-reviewer` and `quality-reviewer` (Orchestrator is read-only).
- Workers and reviewers append concise `[done]` or `[escalate]` blocks to `.swarm/inbox.md` (and return them directly to Orchestrator) and store temporary captures exclusively under `.swarm/artifacts/`.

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
| `T-DOCS` | `docs-agent` | `TIER_2_SPECIALIST` | `README.md`, `CHANGELOG.md`, `docs/**` | `src/**`, `tests/**` | `OPTIONAL` *(pre-review)* | `0/2` |
| `T-REV-SPEC` | `spec-reviewer` | `TIER_2_REVIEWER` | `.swarm/reviews/spec.md` | All repo & state files, `.swarm/reviews/quality.md` | `PENDING` | `0/2` |
| `T-REV-QUAL` | `quality-reviewer` | `TIER_2_REVIEWER` | `.swarm/reviews/quality.md` | All repo & state files, `.swarm/reviews/spec.md` | `PENDING` | `0/2` |

## 7. Evidence Ledger

| Task | Role | Proof Command | Exit | Key Evidence (`file:line` & snippet) | L1 Sign-off |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `-` | `-` | `-` | `-` | `<pending>` | `PENDING` |

## 8. Human Release Gate (Law #5)
- **Verification:** `NOT_READY`
- **Deployment:** `LOCKED — PENDING_USER_APPROVAL`
