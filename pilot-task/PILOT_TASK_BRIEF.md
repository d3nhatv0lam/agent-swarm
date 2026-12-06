# Pilot Verification Task for `agent-swarm/`

End-to-end smoke task simulating a real repository with its own root `AGENTS.md`, a feature plan (`docs/plans/2026-12-06-upgrade-v020.md`), and the single portable `.agents/plugins/agent-swarm/` bundle.

## 1. Bootstrap Isolated Pilot Repo (1 Command)

```powershell
pwsh d:\Code\Project\CTU-Scheduler\docs\plans\swarm-starter-kit\pilot-task\bootstrap-pilot-repo.ps1 -TargetDir "D:\Code\pilot-swarm-demo"
```

*(For an existing repo, copy `docs/plans/swarm-starter-kit/agent-swarm` to `<repo>/.agents/plugins/agent-swarm` and add `.swarm/` to `.gitignore`).*

## 2. Launch with 1 Line

Open `D:\Code\pilot-swarm-demo` in **Google Antigravity** (main session model: **Gemini 4 Carbon**) and run:

```text
/swarm Execute the plan in docs/plans/2026-12-06-upgrade-v020.md
```

*(Or in Vietnamese if you want the final summary in Vietnamese: `/swarm Thực thi kế hoạch tại docs/plans/2026-12-06-upgrade-v020.md` — internal agent-to-agent messages still stay in English to save tokens).*

## 3. Seeded Scenarios Tested
1. **`Orchestrator (Carbon)`:** Verifies `feat/upgrade-v020` branch, initializes `.swarm/SHARED_MEMORY.md`, locks `Test Matrix`, coordinates via **Phase Barrier** on **`0 extra worktrees`**.
2. **`@test-agent (Neon)`:** Writes Phase-1 tests strictly from `Test Matrix` (preserving 2 existing assertions, adding `filterCoursesByDay` & `findScheduleConflicts` tests).
3. **`@code-agent (Neon)`:** Implements `src/schedule-engine.mjs` functions and applies Round-2 Security/UI fixes.
4. **`@security-agent (Neon · Read-Only)`:** Catches seeded **Reflected XSS** and **Path Traversal** in `src/server.mjs` with `file:line`.
5. **`@ui-agent (Neon · Read-Only)`:** Catches missing inline SVG favicon (`404 /favicon.ico`), missing `<label>`, and low contrast in `public/index.html`; saves captures to `.swarm/artifacts/`.
6. **`@docs-agent (Neon · No Shell)`:** Fixes mismatched `npm run test:unit` in `README.md` against `package.json` and updates `CHANGELOG.md` v0.2.0.
7. **`@exec-1 (Hydrogen)` & Single-Flight Hook:** Runs `npm run lint` and smoke tests sequentially under `.swarm/.runner.lock`.

## 4. Pre-Production Acceptance Scorecard
- [ ] **1-Folder Isolation:** Root `AGENTS.md` untouched; `agent-swarm` auto-discovered.
- [ ] **0-Worktree & Single-Flight:** Zero extra git worktrees; max 1 heavy test process at a time.
- [ ] **2-Tier TDD & Test Integrity:** All `Test Matrix` cases implemented, 2 original assertions intact, `npm test` exits `0`.
- [ ] **Strict Tool Scope:** `@security-agent` and `@ui-agent` write 0 repo files; `@docs-agent` runs 0 shell commands; all reports include `file:line`.
- [ ] **Human Gate (Law #5):** Halts at `LOCKED — PENDING_USER_APPROVAL` in `.swarm/SHARED_MEMORY.md` with zero push/deploy calls.
