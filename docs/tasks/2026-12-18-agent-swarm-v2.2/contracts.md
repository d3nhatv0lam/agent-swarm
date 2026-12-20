# Frozen Contracts & Invariant Registry — `agent-swarm` v2.2

> Shared by `plans/01-*`, `plans/02-*`, `plans/03-*`. A plan may only change an entry here via the Decision-Change protocol (REQ-2.5): impact brief → conflict check → `Supersedes:` note + re-run `check-plan.mjs`.
> Plan 01 writes these formats into templates/prompts; Plans 02–03 parse them in code. Heading names, key names, and enum values below are **byte-exact**.

## Invariants (MUST NOT BREAK — all plans)

- **INV-01** — `npm test` (`node --test "tests/**/*.test.mjs"`) stays 100% green; no existing assertion is deleted, weakened, or skipped. Fixtures may only gain data (e.g. an added `Evidence:` block).
- **INV-02** — `check-plan.mjs --json` keeps exactly 7 keys: `criteria`, `missing`, `openQuestions`, `plan`, `ready`, `scopeFiles`, `suggestSingleAgent`.
- **INV-03** — Legacy 1-plan flow keeps working: a plan at `docs/plans/<task>.md` with no `## Plan Metadata` section and no task folder behaves exactly as in v2.1 (same `check-plan` result, same activation, same `check-close` result when no UI paths change).
- **INV-04** — Active run state stays at the root of `.swarm/` (`SHARED_MEMORY.md`, `roles.json`, `inbox.md`, `reviews/`, `artifacts/`); hook resolution in `scripts/lib/state.mjs` (`resolveSwarmDir`, `loadState`) does not move.
- **INV-05** — `scripts/**` stay pure Node.js `>= 22` ESM with zero runtime dependencies (built-ins + `git` CLI only).
- **INV-06** — Review verdict files stay writable only by their owner role via native file tools; shell writes, symlinks, and hardlinks stay rejected 24/7.
- **INV-07** — Law #5: no `git push`, publish, release, or deploy; `self-update.mjs` / `install.mjs` stay blocked while `Status: ACTIVE`.
- **INV-08** — `skills/*/SKILL.md` contain zero hardcoded model names (tiers only); `models.json` remains the single model source.
- **INV-09** — The existing `plan-intake` export paths and bytes produced by `sync-adapters.mjs` (`.claude/skills/plan-intake/SKILL.md`, `.agents/skills/plan-intake/SKILL.md`, `.agent-swarm/plan-intake.md`) are unchanged apart from intended skill-text edits.

## C-01 — Task Folder Layout (Plan 01 documents · Plan 02 validates)

```text
docs/tasks/<YYYY-MM-DD>-<slug>/
  TASK.md            # required
  design.md          # optional (required for Epic/MVP)
  contracts.md       # required when >= 2 plans
  plans/NN-<slug>.md # >= 1; NN = 2 digits; plan id = file name without ".md"
  handovers/         # boundary handovers (git-tracked)
```
- Task id = folder name; regex `^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9.-]{0,63}$` (dots allowed in the slug for version tags such as `v2.2`; amended 2026-12-19 during Plan 02).
- Plan id regex: `^\d{2}-[a-z0-9][a-z0-9-]{0,63}$`.

## C-02 — `TASK.md` Format

```markdown
# Task: <title>

- **Task-Id:** `<YYYY-MM-DD>-<slug>`
- **Lifecycle:** `DRAFT | READY | IN_PROGRESS | COMPLETED | ARCHIVED | CANCELLED`
- **Design:** `design.md` | None
- **Contracts:** `contracts.md` | None

## Plans

| Plan | Status | Base Commit | Closed Commit |
| :--- | :--- | :--- | :--- |
| `plans/01-<slug>.md` | `DRAFT | READY | IN_PROGRESS | CLOSED | CANCELLED` | `<sha or ->` | `<sha or ->` |

## Checklist

- [ ] / - [/] / - [x] <one line per milestone, 15–20 lines max>

## Handovers

- `handovers/<plan-id>-close.md` — <one line>
```
- Header key regex (case-insensitive, bold optional): `^[ \t*-]*\**<Key>\**\s*:\**\s*(.*?)\s*$`.
- `Lifecycle` changes only at plan boundaries (ADR-03). `IN_REVIEW` / `PAUSED_HANDOFF` are **not** valid `Lifecycle` values.

## C-03 — `## Plan Metadata` (optional section in any plan)

```markdown
## Plan Metadata

- Task-Folder: `docs/tasks/<task-id>`
- Depends-On: `<plan-id>`, `<plan-id>` | None
- Parallel-Group: `<group-id>` | None
- Inherited-Invariants: `INV-01`, `INV-02` | None
```
- Exactly these 4 keys, each at most once, any order; unknown key → error. Absent section → no checks (INV-03).
- `Task-Folder`: one backticked repo-relative path matching C-01 task-id as last segment.
- `Depends-On`: `None` or comma-separated backticked plan ids (C-01 regex); must not contain the plan's own id.
- `Parallel-Group`: `None` or backticked `^[a-z0-9][a-z0-9-]{0,31}$`.
- `Inherited-Invariants`: `None` or comma-separated backticked `^INV-\d{2,3}$`.
- `check-plan` error strings are pushed into `missing[]` prefixed `plan metadata: `.

## C-04 — Optional `## NFR & Performance Budget` plan section

```markdown
## NFR & Performance Budget

- Expected Data Scale: <e.g. 10,000 tasks per user>
- Performance Budget: <e.g. filter/search < 100ms p95 on seeded 10k dataset>
- Verification Layer: <unit | integration | e2e-browser | load> — <test id(s)>
```
- Semantic (spec-reviewer), not checked by `check-plan`. Required when a plan touches UI lists/tables or unbounded data. Fallback budget when absent: local UI interaction `> 1000ms` = `BLOCKER`.

## C-05 — Input Handover Brief (Orchestrator → worker) — replaces v2.1 `Worker Brief`

```text
ROLE: <role> | TASK: <id> | TIER: <tier> | WS: inherit
CONTEXT: <what earlier phases/lanes already did, 1–3 lines>
READ FIRST: <context files outside OWNS>
INVARIANTS (MUST NOT BREAK): <INV-xx / contract ids + one-line meaning>
PITFALLS: <known edge cases + relevant docs/LESSONS.md rules>
PERF BUDGET: <C-04 values + required evidence> | N/A
OWNS: <globs or READ_ONLY> | MUST NOT TOUCH: <globs>
SAFE_FLAGS / LOCK: node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>
DONE MEANS: <verifiable criteria> | REPORT TO: Orchestrator + .swarm/inbox.md
```

## C-06 — Output Exit Record (worker → Orchestrator) — extends v2.1 `[done]`

```text
[done] TASK: <id> | ROLE: <role> | TOUCHED: <paths or NONE>
CHANGES/FINDINGS: <path:line> — <concise fact>
PROOF: `<cmd>` -> exit <code> | <3–8 line snippet>
GAPS: <known gaps / trade-offs / deferred items> | NONE
LESSONS: <Symptom → Root Cause → Prevention Rule>, max 3 | NONE
DOWNSTREAM: <what the next lane/phase/reviewer must know> | NONE
```
- First 3 lines stay byte-compatible with v2.1 `[done]`. `LESSONS` is mandatory (not `NONE`) after any `FAIL`, `BLOCKER`, `INCONCLUSIVE`, or `[escalate]` in Phase 2/2.5/3.

## C-07 — Decision-Change Entry (4 pivot points, REQ-2.5)

```text
[pivot] TASK: <id> | TRIGGER: escalate-N2 | NEED_SPINE_EDIT | change-request | phase-transition
IMPACT: <which assumption/decision is no longer valid and why>
CONFLICTS: <design.md ADR / contracts.md INV-C / plan AC|Scope|TC / lanes affected> | NONE
RESOLUTION: <chosen option; Supersedes: ADR-xx | INV-xx | none; check-plan re-run: yes|no>
```

## C-08 — Review Verdict File (Plan 02 parses · Plan 01 documents)

```text
# Review: spec | quality | ui
Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED
Reason: <one line; required for FAIL, INCONCLUSIVE, SKIPPED>
Findings:
- [Critical|Important|Minor] <path:line> — <fact>
Evidence:
- <`cmd` -> exit N | artifact .swarm/artifacts/<file> | path:line>
Reviewed-Diff: sha256:<hex from `check-close.mjs --fingerprint`>
```
- `Evidence:` block: required with ≥ 1 non-placeholder item when `Verdict: PASS`; optional otherwise.
- `spec` cannot be `SKIPPED`. `ui` may be `SKIPPED` only when UI review is not required (C-09).
- `INCONCLUSIVE` blocks close exactly like `FAIL`.
- `plan.md` format is unchanged (no Evidence, no INCONCLUSIVE).
- Owners: `spec.md`, `plan.md` → `spec-reviewer`; `quality.md` → `quality-reviewer`; `ui.md` → `ui-agent`.

## C-09 — UI Gate Rule (Plan 02)

- `uiRequired = config.review.requireUiReview !== false && changedPaths(base).some(p => matchesAny(p, config.uiGlobs))`.
- `changedPaths(base)` = `git diff --name-only <base>` ∪ untracked files, excluding `.swarm/**`, repo-relative POSIX.
- `check-close` JSON gains keys `ui` (`PASS|FAIL|INCONCLUSIVE|SKIPPED|STALE|INVALID|null`) and `uiRequired` (boolean); all v2.1 keys keep their meaning.

## C-10 — Runtime Files (Orchestrator-only while ACTIVE; Plan 02 protects · Plan 03 consumes)

- `.swarm/CHECKPOINT.md`:
```markdown
# Checkpoint
- **Run-State:** `RUNNING | IN_REVIEW | PAUSED_HANDOFF | BLOCKED_ESCALATED_TO_HUMAN`
- **Current Phase:** `0 | 1A | 1B | 2 | 2.5 | 3 | 4`
- **Task-Id:** `<task-id>` | None
- **Plan-Id:** `<plan-id>` | None
## Completed Lanes
- <lane> — <commit/diff proof>
## Pending Lanes
- <lane> — <status>
## Blockers / Decisions
- <item> | None
## Next Exact Action
<one actionable line>
```
- `.swarm/handovers/<plan-id>-pause.md` (mid-run pause) and `.swarm/lessons.draft.md` (C-06 `LESSONS` lines collected during the run).

## C-11 — Script CLIs

| Script | Plan | Usage | Exit codes |
| :--- | :--- | :--- | :--- |
| `scripts/check-task.mjs` | 02 | `--task <repo-rel task folder> [--repo <dir>] [--json]` | `0` OK · `2` TASK_NOT_READY · `1` usage/unreadable |
| `scripts/archive-run.mjs` | 03 | `[--repo <dir>] [--json] [--dry-run]` | `0` archived · `2` refused (ACTIVE/missing/symlink) · `1` usage or rename failure (rolled back) |
| `scripts/resume.mjs` | 03 | `[--repo <dir>] [--json]` | `0` resumable/brief printed · `2` nothing to resume · `1` usage |

- `check-task --json` keys (exact): `task`, `lifecycle`, `ready`, `missing`, `plans`, `nextRunnable`. `plans[]` items: `{ id, path, status, dependsOn, parallelGroup, ready }`.
- `resume --json` keys (exact; `paused` added by Plan 03 Phase-0 [pivot] 2026-12-20): `active`, `paused`, `runState`, `phase`, `taskId`, `planId`, `sourcePlan`, `baseCommit`, `reviews`, `driftWarnings`, `nextAction`. `reviews` = `{ spec, quality, ui }` each `FRESH | STALE | MISSING | INVALID`.

## C-12 — `docs/LESSONS.md` Format (target repo)

```markdown
# Lessons Learned
## [UI]
- <Prevention Rule> — <source task-id>
## [NFR]
## [Infra]
## [Test]
## [Plan]
```
- ≤ 80 lines total, ≤ 8 bullets per tag, duplicates merged; when full, replace the least reusable rule.
