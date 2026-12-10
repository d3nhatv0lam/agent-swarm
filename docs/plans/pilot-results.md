# Pilot Results — agent-swarm v2 (P6.2)

> Date: 2026-12-09 · Bundle: `9335d7e` (policy-core hash identical in both pilot repos) · Verified by coordinator after user-run pilots.

## Scenario coverage

| Run | Harness / mode | Repo | Outcome |
|---|---|---|---|
| A | Antigravity — Enforced (`invoke_subagent`) | `D:\Code\pilot-swarm-node` | PASS |
| B | Antigravity — Enforced (`invoke_subagent`) | `D:\Code\pilot-swarm-dotnet` | PASS |
| C | Antigravity — Trusted (`/swarm`) | — | NOT RUN |
| D | Claude Code | — | DEFERRED (user has no Claude access) |
| E | Codex CLI | — | Deferred (optional per plan) |

## Acceptance scorecard (Antigravity Enforced)

| Row | Node | .NET | Evidence |
|---|:---:|:---:|---|
| 1. Clean isolation | PASS | PASS | `git diff HEAD -- AGENTS.md .agents` empty; `.swarm/` gitignored |
| 2. Preset detection (D5) | PASS | PASS | `swarm.config.json` = `["node"]` / `["dotnet"]` |
| 3. Dynamic roster (D11) | PASS | PASS | Node: ui/security/docs included with rationale. .NET: `ui-agent` SKIPPED (no `uiGlobs` match) |
| 4. Lane & read-only hooks (D6–D7) | PASS* | PASS* | *No live violation attempted by agents. Offline replay of `hook-agy.mjs` against the real `roles.json` (real worker conversation ids) with `Status: ACTIVE`: 10/10 per repo (out-of-lane edit, read-only shell write, unallowlisted cmd, state-file write all denied; in-lane passes) |
| 5. run-locked single-flight (D4) | PASS | PASS | All build/test via `run-locked.mjs` (inbox + ledger); no stale `.runner.lock`; replay: unwrapped `npm test`/`dotnet test` denied, wrapped passes |
| 6. 2-tier TDD & defects | PASS | PASS | Original assertions intact (0 removed lines in test files). Node `npm test` 6/6; .NET `dotnet test` 56/56 (re-run by coordinator). Live server check: XSS payload → 400 JSON, `..`/`%2e%2e`/`..%5c` traversal → 403 |
| 7. Lifecycle close & Law #5 (D3) | PASS | PASS | Both `Status: CLOSED`, `Deployment: LOCKED — PENDING_USER_APPROVAL`; replay `git push` denied (also with unreadable/relative cwd) |

## Host assumptions confirmed live (Antigravity)

- **Q-A4:** every `sessions.<id>` in `.swarm/roles.json` matches a real Antigravity conversation in `~/.gemini/antigravity/brain/` → Orchestrator keys roles on worker `conversationId` correctly.

## Findings

| ID | Severity | Finding | Fix |
|---|---|---|---|
| F1 | Low | Both pilot repos are the 2026-12-07 15:28 seed (after final bundle commit `9335d7e`, so results are valid). The 2026-12-09 bootstrap ran with a mangled `-TargetDir` (`D:Codepilot-swarm-*`, backslash lost) and created unused seeds inside this repo; removed. Node repo has an uncommitted `hook-probe` entry in `.claude/settings.json` (earlier probe). | Quote `-TargetDir` paths; remove the probe entry before any future Claude run. |
| F2 | Low | `PILOT_TASK_BRIEF.md` §2 prompts only reference `2026-12-07-upgrade-v020.md`; .NET plan is `2026-12-07-dotnet-pilot.md`. | FIXED in `cf1e298`. |
| F3 | Info | Live in-host deny never observed (well-behaved agents). Policy verified by replay only. | Optional: add a "negative probe" step to the brief (ask one worker to edit out of lane / run unwrapped test while ACTIVE). |

## Sign-off

- [x] Antigravity Enforced (Node + .NET): PASS.
- [ ] Claude Code run: DEFERRED (no access). Claude/Codex adapters remain unit/snapshot-tested only; host assumptions Q-A1..A6 unverified for those harnesses.
- [ ] Optional: Antigravity Trusted `/swarm` run.
