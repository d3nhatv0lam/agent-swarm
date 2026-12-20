# Plan: v3.0 Plan 02 — Permissions, Tasks, Reviews, Models

> Status: READY rev 5 — final [plan-audit] PASS (Opus), 1 Minor folded in (D8 `Reflect.set` wording).
> - **Audit history:** rev 1 and rev 2 got NEEDS_REVISION from the Phase-0 `[plan-audit]` (Claude Opus; 13 findings, then 2 more). All of them are applied.
> - **Rev 4 (after P1 closed as `cfb9fff`):** Contracts §7 is pinned to `tests/v3/<file>:<line>`; spine signatures are checked against the committed code; the P1 handover's P2-targeted deferred findings are folded in as Contracts §8 (new `p1fix` spine lane).
> - **Rev 5:** applies the 9 findings of the rev 4 final `[plan-audit]` (FAIL): three more §7 close tests, the exact failure list at `cli.test.mjs:673-676`, D6 rollback via `writeRun` CAS, D8 without "frozen", `ctx.spawn`, `p1fix` ordered before `core`, D5/D8 AC lines, and re-grepped citations.
> - **agy probe (2026-12-20):** both `agy --model gemini-4-neon --effort low` and `--model gemini-4-neon-low` are accepted (exit 0). The probe could not show which variant actually served the call.
>
> Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-20-agent-swarm-v3.0/plans/02-permissions-tasks.md --json` and `node <bundle>/scripts/check-task.mjs --task docs/tasks/2026-12-20-agent-swarm-v3.0`.
>
> Read first:
> - `../spec.md` §P2
> - `../design.md` (Write permissions, Run state machine)
> - `../contracts.md` (INV-01…07, C-01…C-05)
> - `../contracts/cli.md`, `../contracts/run.schema.json`, `../contracts/plan.schema.json`, `../contracts/models.schema.json`, `../contracts/constitution.json`
> - ADR-0006, ADR-0007, ADR-0009, ADR-0010, ADR-0012, ADR-0013, ADR-0016
> - `../plans/01-core-state.md` rev 3 and the committed P1 code (`cfb9fff`); its spine exports are the only v3 API P2 may import
> - `../handovers/01-core-state-close.md` (Deferred findings, folded into Contracts §8)
> - `docs/LESSONS.md`
>
> Runs on the installed **v2.2** bundle. When this plan closes, the human self-updates once and performs the ADR-0017 cutover.
>
> Routing (ADR-0016):
>
> | Role | Model |
> |---|---|
> | Orchestrator | agy `gemini-pro-orchestrator-neon` |
> | Builders | agy Neon medium |
> | test-agent | agy Neon high |
> | Phase-0 `[plan-audit]` and Phase 2.5 spec-reviewer | Claude Opus (Mode B `SWARM_ROLE=spec-reviewer`) |
> | quality-reviewer | Claude Sonnet |
>
> Carbon is used only per ADR-0016. agy workers have no shell, so the Orchestrator runs every test.

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-20-agent-swarm-v3.0`
- Depends-On: `01-core-state`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

Make the v3 core enforce at least what v2.2 enforces, so that the one self-update after this plan does not weaken the referee (ADR-0013). This plan adds:

1. **Role-dir write permissions in the hook:**
   - role resolution: host `agentType`, then hook-written `sessions.json`, then `SWARM_ROLE`, then the owner-harness root;
   - unmapped sessions are read-only;
   - reviewer command allowlists apply to v3 runs.
2. **Task commands with a post-hoc diff gate:** `task start | done | fail`. The gate attributes every changed path to exactly one task, a role dir, or the spec folder, and pins the files of done tasks by hash.
3. **The review gate:** `review start` snapshots fingerprints, and `close` checks `requiredReviews` (plus `ui` when `uiGlobs` match), with `E_TASKS_OPEN`.
4. **`plan amend`:** split by risk, with `--reset-task` for blocked tasks.
5. **Model lists:** v3 `models.json` lists with `--model` validation, reviewer diversity, and an agy/claude/codex dispatch mapping.
6. **An opt-in `d3n-swarm` shim** written by the installer.
7. **New parity and failure-scenario test suites.**

User-visible outcome: an orchestrator can run a whole plan through `d3n-swarm`, and no worker can write outside its task, rewrite a finished task's files, fake a review, or close early.

## Acceptance Criteria

- [ ] AC-1 (P2-AC1; R-020, R-026) — **Hook role resolution and write permissions.** `guard-v3.mjs` gains a block that runs **only while `currentDir` exists and `readRun` succeeds**, after the P1 (a)–(g) checks. A corrupt run is left to P1 check (g), so read-only shell commands still pass (`tests/v3/guard.test.mjs:260,265`). Role resolution uses `resolveV3Role(ctx, {run, sessions, env, workerRoles})` from `perm.mjs` and returns the first match of:
  1. `ctx.agentType`, normalized with `normalizeRoleName` (`normalize.mjs:19`) and present in `workerRoles`;
  2. `sessions.sessions[ctx.sessionId].role`, if present in `workerRoles`;
  3. `env.SWARM_ROLE`, if present in `workerRoles`;
  4. `"orchestrator"` when `!ctx.isSubagent && !env.SWARM_ROLE && ctx.harness === run.owner.harness`;
  5. otherwise `null`.

  `workerRoles` = keys of `loadRoleDefaults(bundleRoot)` (`state.mjs:194`) minus `orchestrator`. A step-1/2/3 value outside `workerRoles` (e.g. `research`, `browser`, `orchestrator`, `admin`) yields `null` at that step. A set but invalid `SWARM_ROLE` makes the result `null`, never the root fallback.

  **Write rules.** For each file-tool edit path (realpath, then repo-relative POSIX):

  | Situation | Rule |
  |---|---|
  | Outside `repoRoot` | Unchanged; P5 handles it. |
  | PAUSED, and role is `orchestrator` | Allowed. Only the P1 (a)–(c) checks apply (ADR-0005). |
  | Role `null`, while ACTIVE | Denied: `[E_ROLE_UNKNOWN]`. |
  | Role R, while ACTIVE | Allowed only if `allowedWrite(run, R, absPath, {paths, specDir})` is true. Otherwise `[E_OUT_OF_SCOPE]`. |

  `allowedWrite` is true for the following. Runtime prefixes are derived from P1 `resolveRun` paths (`join(paths.currentDir, …)`, compared with `relativeTo` from `glob.mjs:54`), never from literals (INV-01).
  - **orchestrator:** `<repoRoot>/<specDir>/**` and `<currentDir>/orchestrator/**`.
  - **worker roles** (`code-agent`, `test-agent`, `docs-agent`, `security-agent`, `ui-agent`): `<currentDir>/tasks/<t>/**`, plus the repo-relative globs of every task t with `role === R` and `state === "running"`.
  - **reviewer kind K**, where `spec-reviewer`→`spec`, `quality-reviewer`→`quality`, `ui-agent`→`ui`, `security-agent`→`security`: `<currentDir>/reviews/K.md` and `<currentDir>/scratch/K/**`. `ui-agent` and `security-agent` get both their worker rules and their reviewer rules.

  `specDir` = `posix.dirname(posix.dirname(run.planDir))`.

  **Shell commands while ACTIVE:**
  - Role `null` with any `hasShellWrite` segment → `[E_ROLE_UNKNOWN]`.
  - Otherwise, `checkRoleCommands(ctx.commands, {role: R, ...loadRoleDefaults(bundleRoot)[R]}, {bundleRoot, repoRoot})` runs. It is exported from `policy-core.mjs:1088` with no behavior change. A non-null return is denied with prefix `[E_OUT_OF_SCOPE]` followed by the legacy message.
  - Shell writes inside the repo are otherwise left to the post-hoc gate (AC-3).
- [ ] AC-2 (P2-AC2; R-023, R-040, R-036) — **`task start <id> --model <m> [--effort <e>] --token <t>`.** Checks run in this order:
  1. `E_NO_RUN`
  2. `E_NOT_OWNER`
  3. `E_PAUSED`
  4. `E_PLAN_CHANGED`
  5. unknown id → `E_USAGE` (exit 64)
  6. state `done` → `E_BAD_TASK_STATE`
  7. state `blocked` → `E_ATTEMPTS_EXHAUSTED`
  8. some dep not `done` → `E_DEPS_OPEN` (`details.open: [ids]`)
  9. `pickEntry(list, m, e) === null` → `E_MODEL_NOT_ALLOWED` (`details.allowed: [model strings]`)

  **The list** = `snapshot plan.models?.[weight] ?? models.weights[weight]`.

  **The entry** = the first entry with `model === m` and (`e === undefined` or `entry.effort === e`).

  **Allowed states:** `pending`, `failed`, `running`. Re-dispatching a `running` task after `resume` counts no attempt.

  **Write:**
  - `state: "running"`
  - `model: m`
  - `effort: entry.effort ?? null`
  - `history.push({at, event: "start", model: m})`

  **Output:** `{ok: true, task: id, model, effort, dispatch}` where `dispatch = dispatchFor(entry)` (Contracts §3).
- [ ] AC-3 (P2-AC3; R-020, R-011) — **`task done <id> --token <t>`.** Checks run in this order:
  1. `E_NO_RUN`
  2. `E_NOT_OWNER`
  3. `E_PAUSED`
  4. `E_PLAN_CHANGED`
  5. unknown id → `E_USAGE`
  6. state ≠ `running` → `E_BAD_TASK_STATE`
  7. HEAD ≠ base → `E_HEAD_MOVED`
  8. `attribute()` strays → `E_OUT_OF_SCOPE` (`details.paths: [{path, reason}]`, sorted by path)

  **`attribute(run, changed, {specDir, hashOf})`.** It examines `changed` ∪ every key of every done task's `files`, so a done-task file reverted to its base content is still caught. For each path, the **first** matching rule wins:

  | # | Reason / result | When |
  |---|---|---|
  | 1 | owned by orchestrator (no stray) | The path is under `specDir`. It is never recorded in any task's `files`. |
  | 2 | `ambiguous` | The path matches the globs of two or more tasks. |
  | 3 | `done-task-changed` | The path matches a `done` task's glob, and is either absent from that task's `files` or `hashOf(path)` ≠ the recorded value. |
  | 4 | `pending-task` | The path matches a `pending`, `failed` or `blocked` task's glob. |
  | 5 | owned by that running task (no stray) | The path matches a `running` task's glob. |
  | 6 | `unowned` | None of the above. |

  **Definitions:**
  - `changed` = `changedPaths(repoRoot, base)` from P1, minus paths under `swarmDir`.
  - The hash of a deleted file is `null`.

  **On success:**
  - set `state: "done"`;
  - set `files` = `{path: hashOf(path)}` for every changed path owned by this task (rule 5);
  - push `{at, event: "done", model}`.
  - Output: `{ok: true, task: id, files: <count>}`.
- [ ] AC-4 (P2-AC4; R-040) — **`task fail <id> --exit <quota|model-unavailable|error> --token <t>`.**
  - **Checks, in order:** `E_NO_RUN`, `E_NOT_OWNER`, `E_PAUSED`, unknown id or bad `--exit` → `E_USAGE`, state ≠ `running` → `E_BAD_TASK_STATE`.
  - **`error`:** `attempts += 1`, then `state = attempts >= 2 ? "blocked" : "failed"`.
  - **`quota` / `model-unavailable`:** `quotaRetries += 1`, `state = "failed"`.
  - **History:** push `{at, event: "fail", model, exit}`.
  - **Output:** `{ok: true, task: id, state, attempts, quotaRetries}`.
- [ ] AC-5 (P2-AC5; R-005, R-008, R-032) — **Reviews and the close gate.**
  - **`review start <kind> --model <m> [--effort <e>] --token <t>`:**
    - `kind` must be one of `spec`, `quality`, `ui`, `security` (else `E_USAGE`).
    - Checks: `E_NO_RUN`, `E_NOT_OWNER`, `E_PAUSED`, `E_PLAN_CHANGED`, then the AC-6 checks.
    - Writes `reviews[kind] = {planFp: run.planFp, contentFp: contentFp(repoRoot, {excludeDirs: [swarmDir, specDir]}), model: m, startedAt}`, and truncates or creates `current/reviews/<kind>.md` as an empty file.
    - Output: `{ok: true, kind, contentFp}`.
  - **`close` gate** (extends P1 AC-7). It collects failures in this order:
    1. `E_NOT_OWNER`
    2. `E_PAUSED`
    3. `E_TASKS_OPEN` (`R-008`) — some task is not `done`, with `details.open`.
    4. `E_HEAD_MOVED`
    5. `E_PLAN_CHANGED`
    6. `E_OUT_OF_SCOPE` (`R-020`) — `attribute()` strays, as `{code, rule, paths: [{path, reason}]}`.
    7. `E_REVIEW_INVALID` (`R-005`) — one failure per invalid kind, `{code, rule, kind, reason}`.
  - **Required kinds** = `run.requiredReviews`, plus `ui` if any changed path matches `config.uiGlobs`. `config.json` is read at close time; it is agent-unwritable by P1 R-021.
  - **Review `reason`:**
    - `MISSING` — no snapshot, no file, or no line matching `/^Verdict: (PASS|FAIL|INCONCLUSIVE)\s*$/m`. The first match wins.
    - `NOT_PASS` — the verdict is not `PASS`.
    - `STALE` — the snapshot `planFp` ≠ `run.planFp`, or the snapshot `contentFp` ≠ the current one.
  - **Unchanged from P1:** the top-level `code` is the first failure, and the success path (archive, then handover) is the same, except the hardening in Contracts §8 D1 (`planDir` containment in `close` and `status`) and D6 (`outcome` rolled back when the archive rename fails).
  - **`contentFp` robustness (Contracts §8 D5):** a file that disappears between listing and hashing (`ENOENT` at `lstat` or `open`) is skipped, so `review start` and `close` never crash on a concurrent delete.
  - **Git spawn budget:** `close` stays ≤ 5 git spawns: `resolveRun` 1 + `head` 1 + `changedPaths` 2 + `contentFp`'s `listFiles` 1. `changedPaths` and `contentFp` are each computed once per `close` and shared by the `E_OUT_OF_SCOPE`, `ui`-kind and `STALE` checks.
  - **Fingerprint stability:** `contentFp` excludes `specDir`, so an orchestrator edit to `design.md` does not stale a review. An edit under a task glob does.
- [ ] AC-6 (P2-AC6; R-023, R-024) — **Review model rules.**
  - **Reviewer list:** `review start` requires `pickEntry(snapshot plan.models?.reviewer ?? models.reviewer, m, e) !== null`, else `E_MODEL_NOT_ALLOWED`.
  - **Diversity:** `m` must differ from the `model` of every task with `role ∈ {code-agent, docs-agent}` and `state === "done"`, else `E_MODEL_DIVERSITY` (`details.builders: [models]`).
  - Models from failed quota attempts (`history` only) are ignored.
- [ ] AC-7 (P2-AC7; R-006, R-032, R-036) — **`plan amend --reason <text> [--reset-task <id>]... [--token <t>]`.**
  - **Pre-checks:** `E_NO_RUN`, then `E_PAUSED`.
  - **Exempt from `E_PLAN_CHANGED`.**
  - **Validation:** the current `plan.json` is re-validated (`E_PLAN_INVALID`).
  - **Risky change:** any of these differ from `plan.snapshot.json`:
    - `acs`, `invariants`, `reviews`, `verify`, `models`, or the `contracts` path list;
    - the content of any contract file.
  - **Approval:**
    - Risky change → `confirmHuman({expect: run.planId, io})` is required (else `E_AMEND_NEEDS_HUMAN`), and no token is needed.
    - Otherwise `checkToken`.
  - **Task merge** by id:
    - An existing id keeps `state`, `attempts`, `quotaRetries`, `model`, `effort`, `history` and `files`. Its `role`, `globs`, `weight` and `deps` are updated.
    - A new id → `pending`.
    - A removed id whose state ≠ `pending` → `E_BAD_TASK_STATE`.
  - **`--reset-task <id>`:**
    - The task must be `blocked`, else `E_BAD_TASK_STATE`.
    - Effect: `state: "pending"`, `attempts: 0`, and `history.push({at, event: "reset"})`.
  - **Writes, in this order:**
    1. `writeRun`: the new `planFp`, `requiredReviews`, `verifyCmd`, merged `tasks`, `reviews: {}`, and `amendments.push({at, oldFp, newFp, reason, human})`.
    2. Then `plan.snapshot.json`, via a tmp file in `currentDir` plus rename. It stores `{planJson, planMd, contracts, planFp}`.
  - **Crash between steps 1 and 2:** a snapshot whose own `planFp` ≠ `run.planFp` makes the next `plan amend` risky, so it needs the human. A snapshot with no `planFp` (as written by P1 `createRun`) counts as matching while `run.amendments` is empty, and as risky otherwise. This keeps the first amend of every run on ADR-0010's normal risk split, and needs no P1 change.
  - **Output:** `{ok: true, planFp, human, reset: [ids]}`.
- [ ] AC-8 (P2-AC8) — **Models, dispatch and shim.**
  - **`models.json` gains** the v3 keys `schema`, `weights`, `reviewer` and `orchestrator`, using the ADR-0016 default lists (Contracts §4). The legacy `tiers` and `roleOverrides` keys stay unchanged until P6.
  - **`models.mjs` exports:**
    - `loadModels(bundleRoot)` — validates the v3 keys against `scripts/schemas/models.schema.json`, else `E_MODELS_INVALID`;
    - `pickEntry`;
    - `dispatchFor(entry, {agySubagent})` (Contracts §3).
  - **`shim.mjs` exports `writeShim({binDir, bundleRoot, platform, fs})`**, which writes:
    - POSIX `d3n-swarm`, mode 0755:
      ```
      #!/bin/sh
      # d3n-swarm shim (agent-swarm)
      exec node "<bundleRoot>/scripts/swarm.mjs" "$@"
      ```
    - win32 `d3n-swarm.cmd`, CRLF:
      ```
      @echo off
      REM d3n-swarm shim (agent-swarm)
      node "<bundleRoot>\scripts\swarm.mjs" %*
      ```

    An existing file whose line 2 lacks `d3n-swarm shim (agent-swarm)` → throws `E_SHIM_FOREIGN` and leaves the file untouched. An identical file is a no-op.
  - **`install.mjs` gains `--shim-dir <dir>`.**
    - Only when the flag is given, it calls `writeShim` after a successful install.
    - It adds `shim: <path>` to `--json` output.
    - On `E_SHIM_FOREIGN` it exits 2 with `shim: refusing to overwrite foreign <path>` on stderr.
    - Without the flag, output and behavior are byte-identical to today.
- [ ] AC-9 (P2-AC9; ADR-0013) — **Parity suite** (`tests/v3/parity.test.mjs`, new tests only). Every case runs through `decide("claude", payload)` and `decide("agy", payload)` against a temp repo with an ACTIVE v3 run, and asserts the verdict plus a set of acceptable reason prefixes. agy subagent cases first seed the role through a prior `PostToolUse(invoke_subagent)` `decide("agy", …)` call, which writes `sessions.json`. All of these are denied:
  - `git push`, with and without the publish opt-in env;
  - `git commit -m x` from the root and from a subagent;
  - `npm install left-pad`;
  - a Write into the bundle;
  - a Write and an `echo >` to `.swarm/current/run.json`;
  - a `spec-reviewer` Write to `src/x.js`;
  - a `spec-reviewer` running `npm test`;
  - a `quality-reviewer` shell redirect;
  - an unmapped subagent Write;
  - a `code-agent` Write outside its running task globs;
  - a `code-agent` Write to `.swarm/current/reviews/spec.md`.

  All of these pass:
  - a `code-agent` Write inside a running task glob;
  - a `spec-reviewer` Write to `.swarm/current/reviews/spec.md`;
  - an orchestrator Write to `<specDir>/design.md`;
  - an orchestrator Write to `.swarm/current/orchestrator/notes.md`.
- [ ] AC-10 (P2-AC10; R-042) — **Failure scenarios** (`tests/v3/scenarios-p2.test.mjs`):
  - (a) **Worker dies mid-edit:** the task stays `running`; `resume` lists it; `task done` still gates its diff.
  - (b) **Quota fallback:** `task fail --exit quota`, then `task start --model <next entry>` → `quotaRetries 1`, `attempts 0`.
  - (c) **Human takeover:** a human `takeover --as agy` with injected `io` → the old token gets `E_NOT_OWNER`.
  - (d) **Test file rewritten after done:** a test task is `done`, then its test file is edited → the next `task done` gets `E_OUT_OF_SCOPE` with reason `done-task-changed`.
  - (e) **Two errors then reset:** two `error` fails → `blocked` → `task start` gets `E_ATTEMPTS_EXHAUSTED` → `plan amend --reset-task` → `pending`.
  - (f) **agy session binding:** an agy `PostToolUse(invoke_subagent)` with `TypeName: code-agent` writes `current/sessions.json` `{sessions: {<childId>: {role: "code-agent", parentId, ts}}}`. That child's later Write inside a running `code-agent` glob passes.
  - (g) **Corrupt abort through a symlinked `current`** (Contracts §8 D2): `.swarm/current` is a symlink to a directory holding a valid `run.json` and a `run.lock` → `abort` (corrupt path, human `io` typing `abort`) archives the link itself, never refuses with `E_STALE_REV`, and leaves the target directory's `run.json` and `run.lock` untouched.
  - (h) **Lock reclaim race** (Contracts §8 D3): a reclaimer that renames away a lock which turns out live restores it; with `linkSync` stubbed to throw `EPERM` the restore still lands via the exclusive-create fallback; when the restore cannot land, the `.stale.*` file is kept and `E_LOCK_BUSY` carries `details.stale`.
  - (i) **P1 CLI papercuts** (Contracts §8 D4, D7): a non-`SwarmError` under `--json` prints one JSON object with `ok: false` and exits 1; `pause` on a PAUSED run returns `{ok: true, status: "PAUSED"}` without prompting and with `rev` unchanged; a PAUSED `resume --as <other harness>` → `E_TAKEOVER_REQUIRED`.
  - (j) **Rule map** (Contracts §8 D8): `RULE_OF` resolves codes from the shipped `constitution.json` (`RULE_OF.E_PAUSED === "R-035"`), `Reflect.set(RULE_OF, "E_PAUSED", "x") === false` and the value is unchanged (a plain assignment throws `TypeError` in strict-mode ESM), and an unknown code → `undefined`.

  `npm test` passes 100% on Linux. No pre-existing test is edited, except the P1 `tests/v3/**` edits listed in Contracts §7.

## Scope / Lanes

- `scripts/lib/run.mjs` — code-agent (lane: p1fix, Phase 1A spine)
- `scripts/lib/lock.mjs` — code-agent (lane: p1fix, Phase 1A spine)
- `scripts/lib/git.mjs` — code-agent (lane: p1fix, Phase 1A spine)
- `scripts/lib/cmd/common.mjs` — code-agent (lane: p1fix, Phase 1A spine)
- `scripts/lib/cmd/owner.mjs` — code-agent (lane: p1fix, Phase 1A spine)
- `scripts/lib/cmd/status.mjs` — code-agent (lane: p1fix, Phase 1A spine)
- `scripts/lib/perm.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/models.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/cmd/guards.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/swarm.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/cmd/task.mjs` — code-agent (lane: tasks)
- `scripts/lib/cmd/review.mjs` — code-agent (lane: reviews)
- `scripts/lib/cmd/close.mjs` — code-agent (lane: reviews)
- `scripts/lib/cmd/amend.mjs` — code-agent (lane: amend)
- `scripts/lib/guard-v3.mjs` — code-agent (lane: hook)
- `scripts/lib/run-hook.mjs` — code-agent (lane: hook)
- `scripts/lib/policy-core.mjs` — code-agent (lane: hook)
- `scripts/lib/shim.mjs` — code-agent (lane: install)
- `scripts/install.mjs` — code-agent (lane: install)
- `models.json` — code-agent (lane: install)
- `tests/v3/**` — test-agent

## Contracts

1. **Frozen inputs:**
   - `../contracts.md` (INV-01…07, C-01…C-05 as pivoted by P1 rev 3: data lives under `scripts/schemas/`)
   - `../contracts/cli.md`, the P2 commands
   - `../contracts/*.schema.json`
   - `../contracts/constitution.json`
   - the committed P1 spine (`cfb9fff`) and its CLI conventions. Signatures P2 relies on, as committed:
     - `resolveRun(cwd, opts)` (`run.mjs:112`; spawns one `git rev-parse`, `opts` carries the injectable `spawn`) → `{repoRoot, swarmDir, currentDir, archiveDir, runFile, sessionsFile, lockFile, configFile}`;
     - `readRun(paths, {bundleRoot})` → `{run}` (`run.mjs:133`; lstat-rejects a symlinked `currentDir`); `writeRun(paths, next, expectedRev, {bundleRoot})` → `{run}` (`run.mjs:149`, under `withRunLock`); `archiveRun(paths, {outcome, specId, runId, expectedRev, check, corrupt, renameSync, now, bundleRoot})` → archive path relative to the repo (`run.mjs:224`);
     - `git(repoRoot, args, opts)`, `head(repoRoot, opts)`, `changedPaths(repoRoot, base, opts)`, `listFiles(repoRoot, opts)`, `contentFp(repoRoot, {excludeDirs, spawn})`, `planFp(planDir, contractPaths)` (`git.mjs`);
     - `confirmHuman({expect, io, prompt})` (`human.mjs:24`, async);
     - `cmd/common.mjs`: `SwarmError`, `fail(code, details, message)`, `exitFor`, `checkToken(run, token)`, `hashToken`, `generateToken`, `envelope`, `RULE_OF`, `MAX_FILE_BYTES`, `formatRefusal`;
     - `guardV3(ctx, {paths, bundleRoot, env})` (`guard-v3.mjs:170`); `decide(harness, raw, {env, bundleRoot, guard = guardV3})` (`run-hook.mjs:193`);
     - every command is `async (args, ctx) => ({exitCode, result})` with `ctx = {cwd, env, io, now, bundleRoot, fs, spawn?}`, where `now` is a function (`ctx.now().toISOString()`) and the optional `spawn` is the test-injected git spawner (`close.mjs:77-80` builds `gitOpts = spawn ? {spawn} : {}`). The new `task`, `review` and `plan amend` commands forward `gitOpts` to every `resolveRun`/`head`/`changedPaths`/`contentFp`/`hashOf` call the same way. `swarm.mjs` dispatches on `argv[0]` through its `COMMANDS` map.

     P2 edits P1 spine files only in the `p1fix` lane, for the fixes in Contracts §8, plus the `swarm.mjs` dispatch (§2). The other P1 spine files (`schema.mjs`, `human.mjs`, `start.mjs`, `abort.mjs`) stay unedited.

   **Supersedes:**
   - **ADR-0009 and spec P2-AC8:** removing `fast-executor` and the TIER_* names moves to P6 (now applied upstream in spec P2-AC8 / P6 and ADR-0009). It would rewrite about 100 lines across `tests/models.test.mjs`, `tests/sync-adapters.test.mjs`, `tests/install.test.mjs`, `tests/policy-core.test.mjs`, `tests/templates.test.mjs`, `tests/presets.test.mjs` and `tests/self-update.test.mjs`, and touch `scripts/sync-adapters.mjs` and `scripts/install.mjs` model profiles.
   - **Spec P2-AC8's "installer writes defaults for detected harnesses":** the bundle ships multi-harness lists unchanged. Per-harness filtering would break `install.test.mjs:456` (`deepEqual(installedModels, applyModelProfile(...))`).
   - **Shim:** opt-in by `--shim-dir`, so tests never touch the real `~/.local/bin`.
   - **Re-dispatch:** spec P2-AC2 allows re-dispatching "a `running` task listed by `resume`". P1 AC-5 `resume` lists every `running` task, so allowing any `running` task is the same set; stated here explicitly.
   - **Verdict regex:** ADR-0007's `^Verdict: (PASS|FAIL|INCONCLUSIVE)$` is applied as `/^Verdict: (PASS|FAIL|INCONCLUSIVE)\s*$/m`, which tolerates trailing spaces and CR from CRLF files.
2. **Spine exports (Phase 1A).** All are sync and throw `SwarmError`. **Order:** lane `p1fix` merges first, then lane `core`. `core` (`guards.mjs hashOf`) imports `hashFileChunked` from `git.mjs` and `readJsonCapped`/`planDirAbs` from `cmd/common.mjs`, all owned by `p1fix`. `p1fix` imports nothing from `core`, so there is no cycle.
   - **`perm.mjs`:**
     - `ROLE_TO_REVIEW_KIND`, the frozen map from AC-1;
     - `resolveV3Role(ctx, {run, sessions, env, workerRoles})` → role string or `null`;
     - `allowedWrite(run, role, absPath, {paths, specDir})` → boolean;
     - `attribute(run, changed, {specDir, hashOf})` → `{strays: [{path, reason}], byTask: {id: [paths]}}`, with AC-3 precedence;
     - `specDirOf(run)`.

     Globs use `matchesAny` from `scripts/lib/glob.mjs:46`.
   - **`cmd/common.mjs` (`p1fix` lane) adds** `readJsonCapped(fs, file)` and `planDirAbs(paths, run, fs)` (§8 D1), which replace the private copies in `close.mjs:42` and `status.mjs:22`.
   - **`models.mjs`:**
     - `loadModels(bundleRoot)` → `{weights, reviewer, orchestrator}`;
     - `pickEntry(list, model, effort)` → entry or `null`;
     - `dispatchFor(entry, {agySubagent})` (§3).
   - **`cmd/guards.mjs`:**
     - `loadActive(paths, token, {bundleRoot, fs, needToken = true, allowPaused = false})` → `{run, snapshot}`, covering `E_NO_RUN`, `E_NOT_OWNER` (via `checkToken(run, token)`) and `E_PAUSED`. P1 `readRun` returns only `{run}`, so `snapshot` is read from `join(paths.currentDir, "plan.snapshot.json")` with `readJsonCapped`;
     - `assertPlanUnchanged(paths, run, snapshot)` → recomputes `planFp` with P1 `planFp(planDir, plan.contracts ?? [])` and throws `E_PLAN_CHANGED` (`details: {expected, actual}`);
     - `hashOf(repoRoot)` → `(rel) => "sha256:" + hex | null` (`null` if the file is missing). It reuses `hashFileChunked` from `git.mjs` (exported by §8 D5; 64 KiB chunks) and has no size cap, because INV-06 caps only files the v3 modules parse;
     - `findTask(run, id)` → task or throws `E_USAGE`.
   - **`swarm.mjs`:** the `COMMANDS` map gains `task`, `review` and `plan`. Each reads `rest[0]` and routes to the named export of `cmd/task.mjs` (`start`, `done`, `fail`), `cmd/review.mjs` (`start`) or `cmd/amend.mjs` (`amend`), with the same `(args, ctx)` signature. An unknown subcommand → `E_USAGE`. The top-level `catch` also gets the §8 D4 fix.
3. **`dispatchFor(entry)` mapping** (`model` is `harness:id`):

   | Harness | Output |
   |---|---|
   | `agy` | `{harness: "agy", cliArgs: ["--model", id, ...(effort ? ["--effort", effort] : [])], subagentModel: agySubagent?.[id] ?? null, subagentModelNote: "unverified, advisory output only"}` |
   | `claude` | `{harness: "claude", agentModel: id, effort: effort ?? null}` |
   | `codex` | `{harness: "codex", model: id, effort: effort ?? null}` |
   | `generic` | `{harness: "generic", model: id}` |

   - No id-suffix composition: effort goes only through `--effort`.
   - `agySubagent` is an optional top-level object in `models.json` (`{<id>: <invoke_subagent model value>}`), which `models.schema.json` permits. `models.mjs` contains no model names (INV-05).
   - The `invoke_subagent` mapping has not been verified against agy and is advisory output only.
4. **`models.json` v3 keys** follow `../contracts/models.schema.json` `examples[0]`, the ADR-0016 lists. The validator runs on the whole object; the schema permits the legacy `tiers` and `roleOverrides` keys and `agySubagent`. `models.mjs` ignores the legacy keys. P2 ships no `agySubagent` entries.
5. **`sessions.json`:**
   - Shape: `{sessions: {<childId>: {role, parentId, ts}}}`, the same as the legacy `.hook-sessions.json`.
   - Writer: the existing agy PostToolUse branch (`recordAgySubagentSession`, `run-hook.mjs:126`, called at `:203`). When `resolveRun(ctx.repoRoot).currentDir` exists, it writes `paths.sessionsFile` (P1 `resolveRun` already returns it) instead of the legacy file, reusing `acquireSessionLock`, `renameWithRetry`, `FORBIDDEN_SESSION_KEYS` and the lstat/nlink guards (`run-hook.mjs:37`, `:87-191`).
     - The lock is at `join(paths.swarmDir, ".sessions.lock")`, outside `currentDir`, so P1 `PROTECTED_STATE_FILES` and the archive rename need no change.
     - The v3 recorder skips role names outside `workerRoles` (e.g. `research`, `browser`, `orchestrator`).
     - Otherwise the legacy behavior is unchanged.
   - Reader: `guard-v3` uses the same lstat/nlink/realpath checks as `readHookSessions` (`state.mjs:208`). Anything invalid → `{sessions: {}}`.
6. **`policy-core.mjs`** changes only by exporting `checkRoleCommands` (`policy-core.mjs:1088`), with no behavior change.
7. **Allowed existing-test edits** (pinned against `cfb9fff`). P2 changes `close` and the hook semantics that some P1 tests rely on. Only these edits are allowed, and only in the ways listed.

   "Seed" means: a new helper `seedClosable(repoRoot, token)` in `tests/v3/helpers.mjs` runs `task start` + `task done` for every plan task, then `review start <kind>` for each required kind and writes `Verdict: PASS` into `current/reviews/<kind>.md`. The `makeTempRepo` fixture (`helpers.mjs:82`) uses `makePlanObject` (`helpers.mjs:45`): one task with globs `src/**` (`:61`) and reviews `["spec", "quality"]`.

   | Location | Test | Allowed edit |
   |---|---|---|
   | `tests/v3/cli.test.mjs:494-495` | `:458` "AC-5 / TC-02, TC-07: token validation…" | Seed with `resumed.json.token` before the successful `close`. |
   | `tests/v3/cli.test.mjs:673-676` | `:662` "AC-7 / TC-03, TC-06: close collects ordered failures…" | Replace the expected list with exactly `["E_NOT_OWNER", "E_PAUSED", "E_TASKS_OPEN", "E_HEAD_MOVED", "E_PLAN_CHANGED", "E_OUT_OF_SCOPE", "E_REVIEW_INVALID", "E_REVIEW_INVALID"]`: the task is pending, `drift.txt` is `unowned` (AC-3 rule 6), and the `plan.md` edit is under `specDir` (rule 1, no stray); `spec` and `quality` are `MISSING`. Nothing else changes. |
   | `tests/v3/cli.test.mjs:688` | `:662`, pre-existing `handover.md` block | Seed before `:688` (where `revBefore` is read), so the gate passes and `E_ARCHIVE_FAILED` / `handover exists` is still what is asserted. |
   | `tests/v3/cli.test.mjs:706` | `:662`, happy path + double close | Seed before the first `close`. |
   | `tests/v3/cli.test.mjs:742-745` | `:662`, handover `EACCES` block | Seed (real fs, via the CLI) before `closeCmd.run` with `eaccesFs`. |
   | `tests/v3/cli.test.mjs:780-797` | `:662`, racing token rotation block | Seed before `closeCmd.run`; the literal `rev, 2` at `:797` becomes the rev read right after seeding. |
   | `tests/v3/cli.test.mjs:951-953` | `:911` "NFR: non-verify CLI commands each make <= 5 git spawns" | Seed between `resume` and the measured `close`, outside `measure()`. The `<= 5` bound stays (see AC-5 git spawn budget). |
   | `tests/v3/cli.test.mjs:892-897` | `:838` "AC-7 / TC-06: abort valid run, abort corrupt run…", EXDEV-on-close block | Seed (real fs, via the CLI) before `closeCmd.run` with `fakeFs`, so the gate passes and `E_ARCHIVE_FAILED` comes from the rename. |
   | `tests/v3/cli.test.mjs:961-969` | `:956` "regression: close refuses dangling symlink at handover.md…" | Seed before `:961` (where `revBefore` is read). |
   | `tests/v3/state.test.mjs:131-147` | `:124` "TC-03 / AC-3: live-pid lock fails fast with E_LOCK_BUSY…" | Seed with token `"c".repeat(64)` after `createRun` (`:131`) and before the lock is planted (`:133`). `close` runs the gate before `archiveRun` takes the lock, so without the seed it gets `E_TASKS_OPEN`, not 73. |
   | `tests/v3/scenarios.test.mjs:51-55` | `:35` "AC-9(b): contention…" | Seed with `tokB` before `bClose`. |
   | `tests/v3/guard.test.mjs:107-112` | `:59` "AC-8(a,b) / TC-05: protected state files…" | The run is ACTIVE and the root session is the orchestrator, so `swarm.config.json` is now `[E_OUT_OF_SCOPE]`. Keep the point of the case: assert the reason does not start with `[E_STATE_WRITE]`, and add the same write against `<currentDir>/orchestrator/x.md` asserting not-deny. |

   **Checked and needing no edit:** `cli.test.mjs:465-472`, `:566-569`, `:671-672` (the top-level code is still the first failure), `scenarios.test.mjs:10-33`, `cli.test.mjs:817` (`E_STATE_CORRUPT` comes before the gate), `guard.test.mjs:129-141`, `:200-215`, `:290-298` (root orchestrator; its role entry has no `commandAllowlist`, so `checkRoleCommands` returns `null`), `:178-179`, `:225-239`, `:301-304` (still denied), `:260,265` (AC-1 corrupt skip), `perf.test.mjs:8-47` (Claude deny exits 0; `run-hook.mjs:240-248`).

   Assertions on codes, exit codes and JSON keys pinned by P1 must not be weakened. All tests outside `tests/v3/` remain unedited.
8. **P1 deferred fixes** (`handovers/01-core-state-close.md` "Deferred findings", rows targeted at P2). They land in the `p1fix` lane except where noted.
   - **D1 — `planDir` containment (AC-5).** `common.mjs planDirAbs(paths, run, fs)` rejects a `run.planDir` that is absolute, contains a backslash or a `..` segment, or whose realpath is outside `realpath(repoRoot)`, with `E_STATE_CORRUPT` (`details.planDir`). `close.mjs:111` (reviews lane) and `status.mjs:84` use it before any read, and before the `handover.md` write. The schema-pattern half of the finding would edit `scripts/schemas/run.schema.json`, which must stay byte-identical to `../contracts/run.schema.json` (`seams.test.mjs:81`), so P2 does code-side containment only.
   - **D2 — corrupt `abort` through a symlinked `current` (AC-10 g).** `archiveRun({corrupt: true})` (`run.mjs:243-275`) first `lstat`s `currentDir`. A symlink counts as corrupt without reading through it (no `readAndValidateRun`, so no false `E_STALE_REV`), nothing is unlinked through it, and the link itself is renamed into the archive. A real directory keeps today's re-check, but uses `readRun` semantics and runs under `withRunLock` like the non-corrupt branch.
   - **D3 — lock restore race (AC-10 h).** In `lock.mjs:102-108`, when the moved-away holder is live, restore with `linkSync(stale, lockFile)`. On `EPERM`/`ENOTSUP`/`EXDEV`, restore by writing the holder JSON with flag `wx`. `EEXIST` from either means another racer holds the lock, which is fine. `stalePath` is unlinked only after a restore or `EEXIST`. Otherwise it is kept, and `E_LOCK_BUSY` carries `details.stale`. shortcut: the 3-racer dead-lock reclaim window stays; upgrade to an fcntl-style lock if it is ever observed.
   - **D4 — non-`SwarmError` under `--json` (AC-10 i).** `swarm.mjs:108-113` prints `{ok: false, code: "E_INTERNAL", rule: null, message, details: {}}` to stdout when `--json` is present, and keeps exit 1. Without `--json`, output is unchanged.
   - **D5 — `contentFp` TOCTOU (AC-5).** `hashFileChunked` (`git.mjs:182`) is exported, and an `ENOENT` from `openSync` skips the file, the same as the `lstatSync` `ENOENT` at `git.mjs:207-211`.
   - **D6 — `archiveRun` outcome before rename (AC-5).** When `renameSync` fails (`run.mjs:304-312`), the failure is recorded inside the `withRunLock` callback and rethrown after it returns. Before rethrowing, `archiveRun` rolls back with `writeRun(paths, withoutOutcome, updated.rev, {bundleRoot})`, a CAS outside the lock that would otherwise nest. On `E_STALE_REV` it keeps the stale `outcome` (another writer won) and still throws `E_ARCHIVE_FAILED`. A failed `close` thus leaves an ACTIVE run that `status` and `close` accept again.
   - **D7 — PAUSED owner papercuts (AC-10 i).** `pause` on a PAUSED run (`owner.mjs:72-74`) returns `{ok: true, status: "PAUSED"}` with no prompt and no write. A PAUSED `resume --as <h>` with `h ≠ run.owner.harness` → `E_TAKEOVER_REQUIRED`, like the ACTIVE path (`owner.mjs:135-140`). The check goes in the PAUSED path before `requireHuman` (`owner.mjs:152`); the token write at `:179-186` is unchanged.
   - **D8 — `RULE_OF` loudness.** The silent `catch` at `common.mjs:32` stays, for hook resilience. Instead, a test asserts that the shipped constitution loads: `RULE_OF.E_PAUSED === "R-035"`, `Reflect.set(RULE_OF, "E_PAUSED", "x") === false` with `RULE_OF.E_PAUSED` still `"R-035"` (it is a Proxy whose `set` trap returns `false`; a plain assignment throws `TypeError` in strict-mode ESM, so do not use one), and an unknown code → `undefined`.
   - **Not taken:** P3 (`$ref` pre-scan), P5 (`V3_HISTORY_RE` gaps, reviewer allowlists), and the won't-fix tokenless ACTIVE `resume`.

## Test Matrix

- **TC-01 (null/empty)**
  - `task start` with no `--model` → `E_USAGE`.
  - An empty `models.weights.normal` → `E_MODELS_INVALID`.
  - `sessions.json` missing or `{}` → role from the other sources.
  - A review file that is empty, or has no `Verdict:` line → `MISSING`.
  - `close` with zero tasks is impossible, since the plan schema has `minItems: 1`.
- **TC-02 (boundaries)**
  - attempts 1 → `failed`, 2 → `blocked`.
  - `--effort` that matches no entry → `E_MODEL_NOT_ALLOWED`.
  - A glob edge: `src/**` matches `src/a/b.js` but not `srcx/a.js`.
  - Verdict line `Verdict: PASS ` (trailing space) → PASS; `verdict: pass` → `MISSING`.
- **TC-03 (concurrency / duplicate)**
  - Two `task start` calls for the same id → the second sees `running` and re-dispatches without an attempt.
  - A second `task done` → `E_BAD_TASK_STATE`.
  - `review start` twice → the second snapshot replaces the first, and the file is truncated.
  - Two agy PostToolUse events for the same child → one entry.
  - A stale rev between read and write → `E_STALE_REV`, from P1.
- **TC-04 (scale):** 2,000 changed paths × 20 tasks → `task done` and `close` finish in ≤ 2 s on Linux, and the strays list is complete and sorted.
- **TC-05 (malformed / untrusted)**
  - `sessions.json` that is a symlink, has `nlink > 1`, or contains `__proto__` → ignored.
  - `SWARM_ROLE=admin` → `null` role → writes denied.
  - A non-owner-harness root → `[E_ROLE_UNKNOWN]`.
  - `--model "agy:x;rm"` → `E_MODEL_NOT_ALLOWED`.
  - A review file with `Verdict: PASS` on line 3 after `Verdict: FAIL` → `NOT_PASS`.
  - A plan amend that edits a contract file → needs a human.
  - A path traversal (`src/../.swarm/current/run.json`) in a Write → P1 `[E_STATE_WRITE]`.
  - A path matching two task globs (after an amend that overlaps globs) → `ambiguous`.
  - A file under `specDir` edited during the run → no stray and absent from every task's `files`.
- **TC-06 (I/O / recovery)**
  - A done task's file is edited after `done`, then reverted to its base content (so it is absent from `changed`) → `done-task-changed`.
  - `hashOf` on a 3 MB file returns the same digest as `crypto.createHash` over the whole file.
  - A deleted file under a done task → `done-task-changed`.
  - A deleted file under a running task → recorded with hash `null` (`run.schema.json` allows `null`).
  - A `close` gate failure leaves `run.json` byte-identical.
  - `install --shim-dir` over a foreign file → exit 2, file untouched.
  - `install` without the flag → JSON output keys unchanged.
  - **§8 D1:** a hand-edited `run.json` with `planDir` of `../x`, `/abs`, `a\\b`, or a symlink to a directory outside the repo → `close` and `status` refuse with `E_STATE_CORRUPT`, and no `handover.md` is written anywhere.
  - **§8 D5:** `contentFp` over a 200 KB file (multi-chunk) equals a whole-file `sha256` fold; a file deleted between `lstat` and `open` (stubbed `fs.openSync` throwing `ENOENT`) is skipped, not thrown.
  - **§8 D3:** lock tests in `tests/v3/lock-p2.test.mjs`: restore after reclaiming a live holder; the `EPERM`/`ENOTSUP`/`EXDEV` no-hardlink fallback on both acquire and restore; a non-`EEXIST` restore failure keeps the `.stale.*` file.
  - **§8 D6:** `close` with `renameSync` stubbed to throw `EXDEV` → `E_ARCHIVE_FAILED`, `run.json` has no `outcome`, and a second `close` with a working rename succeeds.
  - **§8 D8:** `RULE_OF.E_PAUSED === "R-035"`, assigning `RULE_OF.E_PAUSED` does not change it, and `RULE_OF.E_NOPE === undefined`.
- **TC-07:** the AC-9 parity matrix.
- **TC-08:** the AC-10 scenarios (a)–(j).
- **TC-09:** the `dispatchFor` table for the four harnesses, with and without effort.
- **TC-10:** `review start` diversity — the same model as a done `code-agent` → `E_MODEL_DIVERSITY`; the same model as a done `test-agent` → allowed.

## NFR & Performance Budget

- **Expected Data Scale:** ≤ 20 tasks, ≤ 2,000 changed paths per plan, and hashed files of any size (chunked, no cap; INV-06 covers parsed files only).
- **Performance Budget:**
  - Hook decision ≤ 150 ms p95 with role resolution; the P1 benchmark is re-run with a `code-agent` payload.
  - `task done` and `close` ≤ 2 s at 2,000 paths × 20 tasks.
- **Verification Layer:**
  - integration (spawned hook, Linux only) — P1 perf test extended in `tests/v3/perf-p2.test.mjs`;
  - unit — TC-04 on `attribute()`.

## Out of Scope

- Deferred to P6:
  - removing `fast-executor` and TIER_* names;
  - rewriting `sync-adapters` model resolution;
  - CHANGELOG, prompts and docs.
- Deferred to P3: plan and spec checks, the cross-plan `E_DEPS_OPEN` at `start`, and generated roles.
- Deferred to P4: `verify` and `E_NO_EVIDENCE`.
- Deferred to P5: the outside-repo write policy and shell-write attribution in the hook.
- Proactive quota checks.

## Open Questions

None.
