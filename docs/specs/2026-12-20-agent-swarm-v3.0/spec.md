# Spec: agent-swarm v3.0: state core, permissions, plan schema, test-first

> Status: rev 3 (2026-12-20, after P2 closed). Rev 2 applied the Carbon design review (`review-carbon.md`). Rev 3 is the ADR-0017 cutover: P3/P5 file-disjoint split, R-004 softened, P3-AC8 (R-009, ADR-0019), P5-AC7 (ADR-0018), P5-AC8 (PAUSED parity), P6-AC7…AC10, self-update after every plan (ADR-0013 amendment).
> Requirements use EARS. ACs carry ids `P<n>-AC<m>` and become `AC-<m>` in each `plan.json`. Rule ids refer to `contracts/constitution.json`.
> Input: `PLAN-DRAFT.md`. Decisions: `decisions/`. Contracts: `contracts/`.

## Goals

1. A single `run.json` per run, changed only by `d3n-swarm`. Crash and quota death are survivable: `resume` and `takeover` work, and every run has a human `abort` exit.
2. Directory = write permission, backed by a post-hoc diff gate that works on every harness.
3. Close is impossible without fresh, plan-bound reviews and CLI-run test evidence.
4. Cheap models build against red-first tests, generated briefs and JSON-Schema contracts. Weights select the models.
5. About 30 coded `R-xxx` rules replace ~234 prose rule lines. Prompts reference the rule ids.
6. A plan boundary takes about 3–4 steps (`close`, then the human commit) instead of ~19.

## Non-Goals

- Parallel plans in separate worktrees. v3 only keeps the seams ready: `resolveRun`, owner, per-worktree fingerprints and machine-readable globs (PLAN-DRAFT §9).
- Journal or event log, lease or heartbeat, automatic model fallback, `override` (PLAN-DRAFT §6).
- Migrating v2.2 runs or task folders.
- Proactive quota checks in code (ADR-0012).
- Detecting a *deliberately* malicious agent. The threat model is a fallible agent (ADR-0004).

## Success criteria

PLAN-DRAFT §8 table, unchanged.

## Requirements by plan

**Plan DAG:** P1 → P2 → P3 → P4; P2 → P5; P4 + P5 → P6.
- P3 and P5 share `group: "p3-p5"` in `spec.json`: their globs (source and tests) are disjoint, so they may run in either order.
- **Cutover (done after P2, ADR-0017):** this folder moved to `docs/specs/2026-12-20-agent-swarm-v3.0/`; `spec.json` was written; P1 and P2 live in `plans/<id>/plan.md` + `plans/<id>/handover.md` (first line `Outcome: closed`). Plan status is derived from `spec.json` and the handovers (ADR-0014).
- **Self-update cadence (ADR-0013 amendment):** after every plan close and the human commit, Claude runs self-update + install (no symlink or dev-link), so each plan runs on the gates of the plans before it.
- **Closing protocol (every plan, R-009 enforced from P3 on):** the close requires a handover with a non-empty `## Pitfalls & Lessons` section (ADR-0019).
- Model routing: ADR-0016.

### P1 — Core state (`01-core-state`): 9 ACs

- **P1-AC1** (R-031, R-034, R-022)
  - WHEN `start <planDir> --as <h>` runs on a clean, non-default branch, with no current run and the bundle outside the repo, THE SYSTEM SHALL create `current/` containing:
    - `run.json`, valid against `run.schema.json`, with `rev=1` and `base=HEAD`;
    - the plan's task globs, `requiredReviews` and `verifyCmd`, all copied into `run.json`;
    - `plan.snapshot.json`;
    - the role dirs.
  - It SHALL then print `{runId, token}`.
  - `specId` is read from `<planDir>/../../spec.json` when present; otherwise it is the parent folder name of `plans/`.
- **P1-AC2** (R-031, R-034, R-033, R-022)
  - IF a current run exists, the tree is dirty, the branch is the default branch, `plan.json` is schema-invalid, or the bundle lies inside the repo, THEN THE SYSTEM SHALL exit 2 and create nothing.
  - Codes, in that order: `E_RUN_EXISTS`, `E_BAD_BASE`, `E_BAD_BASE`, `E_PLAN_INVALID`, `E_BUNDLE_WRITE`.
- **P1-AC3** (R-030)
  - THE SYSTEM SHALL write `run.json` only by tmp+rename, under a lock whose release checks the holder token.
  - It SHALL reject a write whose `rev` is stale.
  - WHEN `run.json` is unreadable or schema-invalid, every command except `status` and `abort` SHALL exit 2 with `E_STATE_CORRUPT`.
  - `status --json` SHALL report it as `{ok: true, corrupt: true, error}` with exit 0.
- **P1-AC4** (INV-01, INV-03)
  - THE SYSTEM SHALL resolve every runtime path through `resolveRun(cwd)`, and run every git spawn through one hardened helper (INV-03).
  - A test SHALL find no `.swarm/` literal and no direct git spawn outside those two modules.
- **P1-AC5** (R-025)
  - WHEN a mutating command has a missing or wrong `--token`, THE SYSTEM SHALL exit 2 with `E_NOT_OWNER`.
  - WHEN `resume --as <owner harness>` runs on an ACTIVE run, THE SYSTEM SHALL issue a new token; the old token then gets `E_NOT_OWNER`.
  - WHEN `resume --as <other harness>` runs, it SHALL exit 2 with `E_TAKEOVER_REQUIRED`.
- **P1-AC6** (R-012, R-035)
  - IF stdin or stdout is not a TTY, or the typed plan id does not match, THEN `pause`, `abort`, `takeover` and `resume` of a PAUSED run SHALL exit 2 with `E_HUMAN_REQUIRED` and change nothing.
  - WHILE the run is PAUSED, every agent-mutating command SHALL exit 2 with `E_PAUSED`.
  - A human `resume` with HEAD ≠ base SHALL ask whether to set `base=HEAD`. If yes, it SHALL record `rebasedFrom` in `amendments[]` and clear reviews.
- **P1-AC7** (R-013, R-041)
  - WHEN `abort` or a passing `close` runs, THE SYSTEM SHALL rename `current/` to `archive/<specId>/<runId>/`, set `outcome`, and delete nothing.
  - WHEN `run.json` is corrupt, `abort` SHALL rename to `archive/_corrupt/<UTC-ts>/` and leave the file byte-identical.
  - A cross-device rename SHALL fail with `E_ARCHIVE_FAILED` and leave `current/` intact.
- **P1-AC8** (R-021, R-022, R-010, R-011, R-026)
  - THE hook SHALL read only `run.json` and the hook-managed `current/sessions.json`.
  - It SHALL deny agent writes to `.swarm/**` (except the agent's own role dirs), the bundle and host hook configs. This applies **through file tools and shell, while idle, ACTIVE and PAUSED alike**, with codes `E_STATE_WRITE` / `E_BUNDLE_WRITE`.
  - It SHALL keep the v2.2 shell guards (publish block, mutating package installs) and SHALL add a new history guard: while a run exists, `git commit|rebase|reset|merge|…` from any agent session is denied (`E_HEAD_MOVED`). v2.2 never had a worker-commit guard (plan-audit P1 rev 1).
- **P1-AC9** (R-042, NFR)
  - Failure-scenario tests SHALL pass for:
    - the orchestrator dying mid-run, then `resume`;
    - two sessions contending, where the stale token is refused;
    - `abort` of a corrupt run.
  - On Linux, hook decision time SHALL be ≤ 150 ms p95 over 50 spawned runs. The test is skipped elsewhere.

### P2 — Permissions, tasks, reviews, models (`02-permissions-tasks`): 10 ACs

- **P2-AC1** (R-020, R-026)
  - THE hook SHALL map a session to a role in this order:
    1. host `agentType`;
    2. `current/sessions.json`, which the hook itself writes on agy `PostToolUse(invoke_subagent)`;
    3. `SWARM_ROLE` for CLI worker processes;
    4. otherwise, a root session of the owner harness = orchestrator.
  - Unmapped subagents are read-only.
  - WHILE ACTIVE, role R may write:
    - `current/tasks/<t>/**` and the globs of R's `running` tasks;
    - for reviewer kind K: `current/reviews/K.md` and `current/scratch/K/**`;
    - for the orchestrator: its spec folder and `current/orchestrator/**`.
  - Anything else is denied with `E_OUT_OF_SCOPE`.
  - `security-agent` gets a native write tool scoped this way (fixes A.6).
- **P2-AC2** (R-023, R-040, R-036)
  - WHEN `task start <id> --model <m>` runs, THE SYSTEM SHALL require:
    - task deps `done` (`E_DEPS_OPEN`);
    - `m` in the task's weight list (`E_MODEL_NOT_ALLOWED`);
    - state `pending` or `failed` (`E_BAD_TASK_STATE`);
    - attempts < 2 (`E_ATTEMPTS_EXHAUSTED`).
  - Exception: a `running` task listed by `resume` MAY be re-started without incrementing `attempts`.
  - It SHALL record `{model, effort}`.
- **P2-AC3** (R-020, R-011)
  - WHEN `task done <id>` or `close` runs, THE SYSTEM SHALL list paths changed since base (tracked, `--no-renames`, plus untracked; the spec folder included).
  - It SHALL refuse with `E_OUT_OF_SCOPE`, listing every stray path, when a changed path:
    - matches no `running` or `done` task glob, role dir or orchestrator spec folder;
    - matches a `pending` task's glob;
    - is a file recorded by a `done` task whose content hash changed since that task's `done`.
  - `task done` SHALL record `{path: sha256}` for the task's matched files.
  - It SHALL refuse with `E_HEAD_MOVED` if HEAD ≠ base.
- **P2-AC4** (R-040)
  - WHEN `task fail <id> --exit quota|model-unavailable` runs, THE SYSTEM SHALL increment `quotaRetries` only.
  - WHEN `--exit error` runs, it SHALL increment `attempts`; at 2 the task becomes `blocked`.
  - `plan amend --reset-task <id>` SHALL return a blocked task to `pending` with `attempts=0`, logged in its history.
- **P2-AC5** (R-005, R-032)
  - WHEN `review start <kind> --model <m>` runs, THE SYSTEM SHALL record `{planFp, contentFp, model}`. `contentFp` SHALL be unchanged by `git add` and by edits under the spec folder.
  - WHEN `close` runs, THE SYSTEM SHALL refuse with:
    - `E_TASKS_OPEN` unless every task is `done`;
    - `E_PLAN_CHANGED`;
    - `E_REVIEW_INVALID(MISSING|NOT_PASS|STALE)` for each kind in `requiredReviews`. `ui` is added when a changed path matches `config.uiGlobs` (fixes B.2).
  - On success it SHALL write `plans/<id>/handover.md` whose first line is `Outcome: closed`.
- **P2-AC6** (R-023, R-024)
  - `review start` SHALL require `m` to be in the reviewer list (the plan may override it).
  - `m` SHALL differ from the model of every `done` `code-agent` or `docs-agent` task (`E_MODEL_DIVERSITY`).
  - Failed quota attempts are ignored.
- **P2-AC7** (R-006, R-032)
  - WHEN `plan amend --reason` runs, THE SYSTEM SHALL re-snapshot, re-copy task globs, append an amendment and clear reviews.
  - IF any of `acs`, `invariants`, `reviews`, `verify`, `models` or a hash of a referenced contract file changed, THEN it SHALL require the TTY human confirmation, which needs no token (`E_AMEND_NEEDS_HUMAN`).
  - `plan amend` is exempt from `E_PLAN_CHANGED`.
- **P2-AC8**
  - THE SYSTEM SHALL read `models.json` in the `models.schema.json` shape.
  - The agy adapter SHALL map `agy:<id>` + `effort` to both `agy --model/--effort` and the `invoke_subagent` model value.
  - The installer SHALL ship the multi-harness default lists unfiltered. With `--shim-dir <dir>` (opt-in), it SHALL write the `d3n-swarm` shim there and refuse to overwrite a foreign one (`E_SHIM_FOREIGN`).
  - Removing `fast-executor` and the TIER_* keys moves to P6. It touches about 100 assertions in 7 test files plus `sync-adapters`/`install` profiles; until then `models.json` keeps the legacy `tiers`/`roleOverrides` keys next to the v3 keys.
- **P2-AC9** (ADR-0013)
  - A parity suite ported from the v2.2 policy tests SHALL pass against the v3 hook: publish, worker commit, package installs, bundle write, state write via file tools and shell, reviewer read-only, commandAllowlist.
- **P2-AC10**
  - Failure-scenario tests SHALL pass for:
    - a worker dying mid-edit, where `done` still gates its diff;
    - a quota exit followed by `task start` with the next model, not counted;
    - a human `takeover`, after which the old token is refused;
    - a test file edited after its test task was `done`, which is refused.

### P3 — Plan schema (`03-plan-schema`, first plan on the v3 core): 8 ACs

- **P3-AC1** (R-033)
  - `plan check` and `spec check` SHALL validate against the schemas and list, each one separately:
    - every cyclic dependency component, one entry per strongly connected component (fixes B.3);
    - every duplicate id (fixes B.4);
    - every unknown dep and unknown AC reference;
    - every intersecting glob pair (`spec check`: also across plans that share a `group`).
- **P3-AC2** (R-004; softened at the cutover)
  - A **builder** is a task whose role is not `test-agent`.
  - IF a builder glob is itself test-shaped (the glob text, read as a path, matches a `config.testGlobs` pattern, e.g. `tests/**` or `src/a.test.js`), THEN `plan check` and `start` SHALL fail with `E_TEST_GLOB_IN_BUILDER`. Wildcard globs such as `src/**` stay allowed.
  - WHEN `task done` or `close` attributes changed paths, a path matching `config.testGlobs` SHALL be attributed only to `test-agent` tasks; a builder glob never owns it (it is an `E_OUT_OF_SCOPE` stray unless a test task owns it).
  - The default `testGlobs` are `tests/**`, `**/*.test.*` and `**/*.spec.*`.
- **P3-AC3**
  - WHEN `start` runs and a dep plan is not CLOSED, THE SYSTEM SHALL exit 2 with `E_DEPS_OPEN`.
  - 11–15 ACs SHALL warn; more than 15 SHALL fail.
- **P3-AC4** (ADR-0014)
  - `spec status` SHALL derive one status per plan with precedence CLOSED > ACTIVE/PAUSED > INVALID > BLOCKED > READY, and print the computed waves.
- **P3-AC5** (narrowed at the cutover)
  - Agent role exports SHALL be generated from the bundle `agents/*.md` roster only.
  - The `roles.json` / `.hook-sessions.json` removal moved to P5-AC6.
- **P3-AC6**
  - `plan-intake` SHALL emit `plan.json` + `plan.md`, and propose a weight per task with a one-line reason in a single table.
- **P3-AC7** (narrowed at the cutover)
  - `check-plan.mjs`, `check-task.mjs` and `check-close.mjs` SHALL be deleted; G.4 and G.5 are therefore closed by deletion.
  - The `resume.mjs` / `archive-run.mjs` deletion and the removal of `policy-core.mjs`'s legacy markdown-parser imports moved to P5-AC6; deleting the then-orphaned modules moved to P6-AC7.
- **P3-AC8** (R-009, ADR-0019)
  - WHEN `close` runs, THE SYSTEM SHALL refuse with `E_NO_LESSONS` unless:
    1. `plans/<id>/handover.md` exists as a draft (a first line other than `Outcome: closed`) with a non-empty `## Pitfalls & Lessons` section; and
    2. `docs/LESSONS.md` is among the paths changed since base, or the handover contains a line `Lessons: none — <reason>`.
  - `E_NO_LESSONS` SHALL be the last failure in `close`'s list. On success, `close` SHALL prepend `Outcome: closed`, `Run:` and `Base:` to the draft.
  - `docs/LESSONS.md` SHALL be orchestrator-owned (never a stray) and excluded from `contentFp`.

### P4 — Test-first (`04-test-first`): 6 ACs

- **P4-AC1** (R-001)
  - `verify` SHALL spawn `run.verifyCmd` without a shell, within `timeoutSec`.
  - It SHALL record `{mode, exit, ok, timedOut, contentFp}`.
- **P4-AC2** (R-002)
  - WHEN `verify --red` runs, THE SYSTEM SHALL run each test file added or modified since base, alone, in a temporary worktree at base, using `config.verify.testFile` (argv with a `{file}` placeholder).
  - A file that exits 0 there SHALL fail with `E_VACUOUS_TEST`.
  - Granularity is per file (limit documented).
- **P4-AC3** (R-003)
  - IF an AC id of the plan has no word-bounded `\bAC-n\b` reference inside a test file added or modified since base, THEN `verify --red` and `close` SHALL exit 2 with `E_AC_UNTESTED`.
- **P4-AC4** (R-001)
  - `task done` for a builder task, and `close`, SHALL require the latest green `verify` to have `ok: true` at the current contentFp (`E_NO_EVIDENCE`).
- **P4-AC5** (R-007)
  - `task start` of a builder task before a passing `verify --red` SHALL exit 2 with `E_RED_REQUIRED`.
- **P4-AC6**
  - `task brief <id>` SHALL render the task's globs, AC texts, contract paths and red test files.

### P5 — Shell matcher (`05-shell-matcher`): 8 ACs

- **P5-AC1**
  - One "command as typed" matcher module SHALL serve every shell guard and exemption (fixes F.1–F.4, G.2).
- **P5-AC2**
  - The matcher SHALL fail closed on unmodeled constructs.
  - It SHALL stop flagging state-file names in data positions (fixes B.7, B.8, G.9).
- **P5-AC3**
  - Reviewers MAY run `grep`, `git grep`, `cat`, `node --test <file>`, `node <current/scratch/K/*.mjs>` and `d3n-swarm status --json` (fixes A.5, F.8, G.3).
- **P5-AC4**
  - Publish opt-in SHALL be honored only from the hook's own environment at harness start (fixes F.4).
- **P5-AC5**
  - One outside-repo write policy SHALL apply to file tools and shell alike: deny, except harness memory dirs listed in config (fixes C.7, F.9).
- **P5-AC6** (plus the items moved from P3-AC5/AC7 at the cutover)
  - `shell.mjs` SHALL shrink to the new matcher, with a test for every LESSONS `[Plan]` shell case.
  - Every rule the hook still enforces SHALL be decided by the v3 guard through the matcher; the `roles.json`, `.hook-sessions.json`, `SHARED_MEMORY.md` and `CHECKPOINT.md` code paths, `policy-core.mjs`'s imports of the legacy markdown parsers (`lib/plan.mjs`, `lib/review.mjs`, the `state.mjs` markdown helpers), `scripts/resume.mjs` and `scripts/archive-run.mjs` SHALL be gone. Retiring what is left of the v2.2 `evaluate()` path is P6-AC7.
- **P5-AC7** (R-010, ADR-0018)
  - WHERE `config.publish.mode` is `pr-only` (the default when the key is absent and the repo has a remote), THE hook SHALL deny an agent `git push` whose target branch matches `config.publish.protectedBranches` (default `main`, `master`, plus `config.defaultBranch`) or cannot be determined, and every `gh pr merge`, even with the publish opt-in; other publish commands keep the opt-in rule.
  - WHERE the mode is `allow` (the default without a remote), THE hook SHALL apply the opt-in rule alone.
  - WHILE a run exists, every agent publish command SHALL stay denied whatever the mode.
  - IF `config.json` is unreadable or schema-invalid, or the remote lookup fails, THEN the hook SHALL apply `pr-only` with the default branches.
  - Humans pushing from their own terminal are unaffected.
- **P5-AC8** (R-020, R-026, ADR-0005; P2 review findings)
  - WHILE a run is PAUSED, shell writes SHALL follow the same rule as file-tool writes: only the root orchestrator is exempt; any other mapped role is denied `E_OUT_OF_SCOPE` and an unmapped session `E_ROLE_UNKNOWN`.
  - WHILE PAUSED, the root orchestrator SHALL still not write under `current/` outside `current/orchestrator/` (no review-verdict forgery).
  - The plan SHALL document the complete hook write table, including the PAUSED rows missing from the P2 AC-1 table.

### P6 — Leftovers and release (`06-release`): 10 ACs

- **P6-AC1**
  - `sync-adapters` SHALL render `constitution.json` into the managed block of `AGENTS.md` and `CLAUDE.md`.
- **P6-AC2**
  - Prompts SHALL reference `R-xxx` and never restate rules.
  - Rule-sweep DELETE rows and mechanism-only rows SHALL be gone from the prompts.
  - Judgment checklists SHALL live only in reviewer prompts.
  - The orchestrator prompt SHALL hand every human command as a one-line script under `.swarm/cmd/<name>.sh` (orchestrator-writable) instead of printing long commands.
- **P6-AC3**
  - `docs/plans/` → `docs/archive/plans/`.
  - `pilot-task/` → `docs/archive/pilot/`, archived as documentation only (no longer executed or tested).
- **P6-AC4**
  - The remaining REFACTOR-NOTES items SHALL each be fixed or marked won't-fix in the handover: A.3, B.9, C.3, C.6, C.8, D.*, F.5–F.7, F.12, G.6–G.8, plus the P6-targeted P2 deferred findings.
- **P6-AC5** (ADR-0009)
  - `fast-executor`, the TIER_* keys and the legacy `tiers`/`roleOverrides` in `models.json` SHALL be removed, together with their test assertions.
- **P6-AC6**
  - CHANGELOG `[3.0.0]` and `docs/MIGRATION-v3.md` SHALL exist.
  - `package.json` SHALL be `3.0.0`.
  - `npm test` SHALL pass on Linux.
- **P6-AC7** (owner decision at the cutover)
  - THE hook SHALL decide only through the v3 guard; the v2.2 `evaluate(loadState())` path SHALL be retired, and every `scripts/**/*.mjs` SHALL be reachable from a bundle entry point (orphans deleted).
- **P6-AC8** (R-021)
  - A human-run writer SHALL create or update `.swarm/config.json`: TTY + typed confirmation, schema-validated, tmp + rename, existing keys kept, refused while a run exists.
- **P6-AC9** (production update)
  - WHEN self-update replaces the bundle, THE SYSTEM SHALL keep the previous bundle, and `--rollback` SHALL restore it.
- **P6-AC10** (production update)
  - WHEN self-update runs and `.swarm/current` exists, THE SYSTEM SHALL validate the run and plan snapshot against the new bundle's schema versions and refuse with `E_RUN_INCOMPATIBLE` if they are incompatible, leaving the old bundle in place.
