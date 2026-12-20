# Plan: v3.0 Plan 04 — Test-first: `verify`, red-first evidence, AC↔test mapping, `task brief`

> Status: READY rev 3 (2026-12-20, re-pinned to the P3 close commit `fdf7065`). Started without a `[plan-audit]` (user decision). Rev 3 adds: the TC-05 known-red exception (AC-7), task order kept by the orchestrator instead of `deps` (Scope), close on the P2 bundle (§8), and the three findings P3 deferred to P4 (AC-8).
> Validate: `d3n-swarm plan check docs/specs/2026-12-20-agent-swarm-v3.0/plans/04-test-first` (P3).
>
> Read first:
> - `../../spec.md` §P4
> - `../../design.md` (Verification Layer, Security)
> - `../../contracts.md` (INV-01…07, C-03, C-04, C-05)
> - `../../contracts/{cli.md, run.schema.json, config.schema.json, plan.schema.json, constitution.json}`
> - ADR-0007, ADR-0013 (amendment), ADR-0015, ADR-0016, ADR-0019
> - `../02-permissions-tasks/plan.md` and the committed P2 code (signatures in Contracts §1)
> - `../03-plan-schema/plan.md` (testGlobs, softened R-004, R-009, the `seedClosable` draft handover)
> - `docs/LESSONS.md`
>
> Bootstrap: this plan runs on the installed **P2** bundle. The self-update after P3 was skipped because P5 was ACTIVE.
> - That core has no `verify` command, so the orchestrator runs the suite itself.
> - The orchestrator checks red-first by hand: it runs each new test file once in a throwaway `git worktree add --detach` at base.
> - These gates bind every run that starts after P4's close + self-update (P6, and P5 if it runs after P4).
>
> Routing: ADR-0016. agy workers have no shell.

## Plan Metadata
- Spec-Folder: `docs/specs/2026-12-20-agent-swarm-v3.0`
- Depends-On: `03-plan-schema`
- Inherited-Invariants: INV-01 … INV-07

## Objective
Make "done" mean "the CLI saw it green" (R-001), and make builders start only against tests proven red at base (R-002, R-007). Every AC must be tested (R-003). Workers get generated briefs instead of hand-written boilerplate (fixes REFACTOR-NOTES C.8).

User-visible outcome:
- `d3n-swarm verify [--red]` records evidence in `run.verify`.
- `task start`, `task done` and `close` refuse without that evidence.
- `d3n-swarm task brief <id>` prints everything a worker needs.

## Acceptance Criteria

- [ ] **AC-1** (P4-AC1; R-001, R-032, R-035) — **`verify --token <t> [--json]`**
  - **Checks, in order** (`loadActive`, `guards.mjs:41`; `assertPlanUnchanged`, `guards.mjs:58`):
    1. `E_NO_RUN`
    2. `E_NOT_OWNER`
    3. `E_PAUSED`
    4. `E_PLAN_CHANGED`
    5. a `config.json` that fails `config.schema.json` → `E_PLAN_INVALID`, the same mapping as `start` (`start.mjs:117-180`)
    6. a second concurrent `verify` → `E_LOCK_BUSY` (exit 73)
  - **Single flight:**
    - The lock is `withRunLockAsync({...paths, lockFile: join(paths.currentDir, "verify.lock")}, fn)`.
    - `verify.lock` is separate from `run.lock`, so `status`, `abort` and `task fail` are not blocked during a long run.
    - `writeRun` still takes `run.lock` for the final write.
  - **Run:**
    1. `fpBefore = contentFp(repoRoot, {excludeDirs: [swarmDir, specDir, "docs/LESSONS.md"]})` — the same exclusions as `review start` after P3.
    2. `proc.runArgv(run.verifyCmd, {cwd: repoRoot, timeoutMs: timeoutSec*1000, logFile: join(currentDir, "orchestrator", "verify-green.log")})`.
    3. `fpAfter` is computed the same way.
  - **Timeout:** `timeoutSec = config.verify.timeoutSec ?? schemas["config.schema.json"].properties.verify.properties.timeoutSec.default` (900).
  - **Record:** `ok = exit === 0 && !timedOut && fpBefore === fpAfter`. The entry `{at, mode: "green", exit, ok, timedOut, contentFp: fpBefore}` replaces any earlier green entry. `run.verify` holds at most one entry per mode.
  - **Write:** read-modify-write via `readRun` + `writeRun(paths, next, rev, {bundleRoot})`, retried up to 3 times on `E_STALE_REV`.
  - **Output:** `{ok: true, mode: "green", pass: ok, exit, timedOut, treeChanged, contentFp, log}`, exit 0. A failing suite is a recorded result, not a refusal; `pass` carries the verdict (cli.md row).
- [ ] **AC-2** (P4-AC2; R-002) — **`verify --red --token <t>`**
  - **Checks:** the same as AC-1. In addition, `config.verify.testFile` must be present with exactly one element equal to `"{file}"`, else `E_USAGE` (exit 64; fail closed).
  - **File selection:**
    - `changed` = `changedPaths(repoRoot, run.base)` minus paths under `swarmDir` and `specDir`.
    - `testGlobs` = `loadTestGlobs(paths)` (P3 `plancheck.mjs`).
    - `splitTestFiles(changed, testGlobs, exists)` → `{runnable, support, deleted}`. **Runnable** = a test-glob path that exists and also matches `**/*.test.*` or `**/*.spec.*`. **Support** = the other existing test-glob paths (helpers, fixtures).
    - **Red-checked** = the runnable files that contain a word-bounded plan AC id (the AC-3 scan). Runnable files without an AC reference are maintenance edits: copied as support, not red-checked.
  - **Temporary worktree:**
    - `tmp = fs.mkdtempSync(join(os.tmpdir(), "d3n-swarm-red-"))`, `wt = join(tmp, "wt")`.
    - `git(repoRoot, ["worktree", "add", "--detach", wt, run.base])` through `git.mjs`, with the INV-03 hardening.
    - Copy every runnable and support file from `repoRoot` into `wt`. Only `lstat` regular files are copied. The destination's `realpath(dirname)` must stay inside `realpath(wt)`; anything else goes to `details.skipped` and makes `ok` false.
    - Delete each `deleted` path in `wt`.
  - **Runs:** for each red-checked file, sorted, run `testFile` with `"{file}"` replaced by `"./" + rel`, with `cwd: wt` and the same timeout. Output is appended to `verify-red.log`. Exit 0 without a timeout → the file is **vacuous**.
  - **Cleanup in `finally`:** `git worktree remove --force wt`, then `rmSync(tmp)`; if either fails, `git worktree prune`.
  - **Record:** `{at, mode: "red", exit: vacuous.length, ok, timedOut: any, contentFp: fpBefore, files: redChecked}` replaces the earlier red entry, where `ok = vacuous=[] && missing=[] && skipped=[]`.
  - **Result:** vacuous files → exit 2 `E_VACUOUS_TEST`, `details: {files: vacuous, missing, skipped, log}`; else missing ACs → `E_AC_UNTESTED` (AC-3); else, if only `skipped` is non-empty, `{ok: true, mode: "red", pass: false, files, skipped, log}` with exit 0; else `{ok: true, mode: "red", pass: true, files, log}`. The record is written in every case.
- [ ] **AC-3** (P4-AC3; R-003) — **AC coverage.**
  - `acIds` = the `acs[].id` of `snapshotPlan(snapshot)` (`guards.mjs:11`).
  - `unreferencedAcs(acIds, runnable, readCapped)` returns every id with no `new RegExp("\\b" + id + "\\b")` match in any runnable file. A file over 1 MB is unreadable and contributes nothing.
  - No runnable files at all → every id is missing.
  - `verify --red` refuses as in AC-2. `close` adds the failure `{code: "E_AC_UNTESTED", rule: "R-003", missing}`, reusing the `changed` list `close` already gets from `diffGate` (`close.mjs:120`).
- [ ] **AC-4** (P4-AC4; R-001) — **Green evidence.**
  - `checkGreen(run, currentFp)` returns `null` only if the green entry exists, has `ok: true`, and has `contentFp === currentFp`. Otherwise `E_NO_EVIDENCE` with `details.reason` = `MISSING`, `NOT_OK` or `STALE` (plus, for `STALE`, `expected` = the entry's `contentFp` and `actual` = the current one).
  - `task done` of a builder task with ≥1 glob: a new check 9, after P2's `E_OUT_OF_SCOPE` (`task.mjs:171-174`). It computes `contentFp` once.
  - `close`: new failures after `E_REVIEW_INVALID` (`close.mjs:125-172`) and before P3's `E_NO_LESSONS`. It reuses the single `contentFp` (`close.mjs:156-162`), computing it unconditionally now.
  - `task done` of a `test-agent` task, or of a task with no globs, is exempt.
  - **Deferred P2 finding:** the `ui` review kind is derived from `changed` minus `specDir` paths (`close.mjs:126-135` today tests `changed` unfiltered).
  - **Evidence lifetime (review round 1):**
    - `plan amend`, and a `resume` that rebases `base` to HEAD, set `run.verify` to `[]` together with `reviews`: evidence belongs to one plan, one `verifyCmd` and one base.
    - The final write of `verify` compares the fresh run with the run it verified: a different `planFp` or `verifyCmd` → `E_PLAN_CHANGED`; a different `base` → `E_HEAD_MOVED`. Nothing is recorded.
    - A `plan.snapshot.json` that yields no plan or no AC ids (missing, corrupt, over 1 MB) → `E_STATE_CORRUPT` in `verify`, builder `task start`, `task brief` and `close`. The plan schema requires at least one AC, so an empty list is always a damaged snapshot.
    - The timeout passed to `setTimeout` is capped at 2^31−1 ms.
- [ ] **AC-5** (P4-AC5; R-007) — **Red evidence.** In `task start` of a builder task with ≥1 glob, a new check 10 after P2's `E_MODEL_NOT_ALLOWED` (`task.mjs:105-115`). It also applies to the re-dispatch of a `running` task.
  - `checkRed(run, redCheckedNow)` returns `E_RED_REQUIRED` with `details.reason`:
    - `MISSING` — no red entry;
    - `NOT_OK` — the entry has `ok: false`;
    - `FILES_CHANGED` — `entry.files` ≠ the sorted `redCheckedNow` (`details.added`, `details.removed`);
    - `TEST_TASK_RUNNING` — some `test-agent` task has `state === "running"`.
  - This adds one `changedPaths` (2 git spawns) to builder `task start`.
- [ ] **AC-6** (P4-AC6) — **`task brief <id> [--json]`** (anyone; no token)
  - **Checks:** `E_NO_RUN`, `E_STATE_CORRUPT`, unknown id → `E_USAGE` (`findTask`, `guards.mjs:130`). It works while PAUSED and never writes (`rev` unchanged).
  - **Output:** `{ok: true, task, role, weight, state, deps, globs, acs: [{id, ears}], contracts: [repo-relative], redTests, redStatus, exitRecord, rules}`.
    - `acs` = the task's `acs` from the snapshot `plan.json`, or every plan AC when the task lists none.
    - `contracts` = the plan `contracts` joined to `specDirOf(run)` (`perm.mjs:33`).
    - `redTests` = the files of the latest red entry when `ok`, filtered to files referencing one of the task's AC ids (all red files when the task lists no ACs). `redStatus` is `ok`, `missing` or `failed`.
    - `exitRecord` = `relativeTo(join(currentDir, "tasks", id, "exit.md"), repoRoot)`.
    - `rules` = `["R-001", "R-004", "R-011", "R-020", "R-021"]` for builders and `["R-002", "R-003", "R-004", "R-011", "R-020", "R-021"]` for `test-agent`.
  - **Human output:** one markdown section per field.
  - **Cost:** 1 git spawn (`resolveRun`).
- [ ] **AC-7** — **Failure scenarios and NFR** (`tests/v3/p4/scenarios.test.mjs`, `tests/v3/p4/perf.test.mjs`): TC-07 and the NFR section pass on Linux.
  - `task done` ≤ 5 git spawns: `resolveRun` 1 + `head` 1 + `changedPaths` 2 + `listFiles` 1.
  - `close` ≤ 5 git spawns (unchanged; it is at the cap today, so `E_AC_UNTESTED` and `E_NO_EVIDENCE` add none).
  - The full test suite passes, with only the §6 edits.
  - **Known-red exception:** `tests/guardrails-v22.test.mjs` TC-05 is red at base and stays red until `v3-p5` is merged after this plan closes (P3 handover, pivot option A). It is not a P4 failure and must not be edited here. Every other test must pass.
- [ ] **AC-8** (P3 deferred findings) — **`close` handover and lessons robustness**, all in `close.mjs`:
  - The final handover text (outcome lines + draft) is written and fsynced to the tmp file **before** `archiveRun`, and renamed over the draft after it. A failed tmp write → `E_ARCHIVE_FAILED`, `details.reason: "handover write failed"`, no `details.archived`; `current/` and the draft are intact, so `close` can be retried. If `archiveRun` fails, the tmp file is removed and its error is rethrown. If the final rename fails after the archive → the same code and reason with `details.archived` and `details.pending` (repo-relative tmp path, kept for manual recovery).
  - A draft whose final text would exceed `MAX_FILE_BYTES` (UTF-8 bytes) → `E_NO_LESSONS` with reason `NO_HANDOVER`, because `isClosed` could never read it.
  - `docs/LESSONS.md` counts as changed for R-009 only if it is in `changed` **and** is an existing regular file (`lstat`). Deleting it → `NO_LESSONS_CHANGE`, unless the `Lessons: none — <reason>` line is present.

## Scope / Lanes
- `scripts/lib/proc.mjs` (new), `scripts/lib/evidence.mjs` (new), `scripts/lib/lock.mjs` (`withRunLockAsync`), `scripts/lib/cmd/common.mjs` (`FIX_HINTS`), `scripts/swarm.mjs` (`verify`, `task brief`) — code-agent (lane `core`, Phase 1A spine)
- `scripts/lib/cmd/verify.mjs` (new) — code-agent (lane `verify`)
- `scripts/lib/cmd/task.mjs`, `scripts/lib/cmd/close.mjs`, `scripts/lib/cmd/amend.mjs`, `scripts/lib/cmd/owner.mjs` — code-agent (lane `gates`)
- `scripts/lib/cmd/brief.mjs` (new) — code-agent (lane `brief`)
- `tests/v3/**` — test-agent (first, red-first). Never touch `tests/v3/guard.test.mjs` or `tests/v3/p5/**`: they belong to P5.
- **Order:** `t-tests` → `t-core` → `t-verify`, `t-gates`, `t-brief`. `plan.json` has no `deps` on purpose: a `done` task is frozen, and every task stays `running` until all reviews PASS. The orchestrator keeps the order and checks by hand that each reviewer model differs from every builder model (the CLI compares only `done` builders).

## Contracts

### 1. Frozen inputs
**API used (as committed at `0e20435`, plus P3):**
- `run.mjs`: `resolveRun(cwd, opts)` (`:112`), `readRun(paths, {bundleRoot})` (`:133`), `writeRun(paths, next, expectedRev, {bundleRoot})` (`:149`).
- `git.mjs`: `git(repoRoot, args, opts)` (`:64`), `changedPaths` (`:163`), `hashFileChunked` (`:182`), `contentFp(repoRoot, {excludeDirs, spawn, fs})` (`:204`).
- `lock.mjs`: `withRunLock(paths, fn, opts)` (`:45`), keyed only on `paths.lockFile`; `isPidAlive` is imported from `run-locked.mjs` (`lock.mjs:5`) until P6.
- `cmd/guards.mjs`: `snapshotPlan` (`:11`), `loadActive` (`:41`), `assertPlanUnchanged` (`:58`), `diffGate` (`:115`), `findTask` (`:130`).
- `perm.mjs`: `specDirOf` (`:33`).
- `cmd/common.mjs`: `MAX_FILE_BYTES` (`:5`), `RULE_OF` (`:39`), `SwarmError` (`:67`), `fail` (`:77`), `parseFlags` (`:81`, with `allowEmpty: ["--token"]` as P3 made uniform), `exitFor` (`:160`), `envelope` (`:186`), `readJsonCapped` (`:214`), `FIX_HINTS` (`:304`).
- snapshot shape `{planJson, planMd, contracts, planFp}` with `planJson` raw text (`start.mjs:405-406`).
- command signature `async (args, ctx) => ({exitCode, result})`; `ctx.spawn` → `gitOpts` (`task.mjs:78`); routing `swarm.mjs` `runTask` (`:15`, accepts `start|done|fail`) and `COMMANDS` (`:57`).
- **P3:** `plancheck.mjs` `loadTestGlobs`, `DEFAULT_TEST_GLOBS`; builder = role ≠ `test-agent`; softened R-004 (builder globs may use wildcards, never test-shaped; test paths attributed only to test tasks); `close` failure order ending in `E_NO_LESSONS`; `seedClosable` writes a draft handover.
- **Frozen contract files:** `contracts/run.schema.json:261-305` (the `verify` entry: `at`, `mode`, `exit`, `ok`, `contentFp` required; `timedOut` and `files` optional); `contracts/config.schema.json` `verify.timeoutSec` (`:28`, default 900), `verify.testFile` (`:33`, `"{file}"`), `testGlobs` (`:50`).
- **Existing code:** `glob.mjs` `matchesAny` (`:46`); `schema.mjs` `loadSchemas` (`:277`), whose defaults are read from the bundled schema (no duplicated constants).
- `tests/v3/seams.test.mjs:55-74` forbids `child_process` in `swarm.mjs`, `cmd/**`, `run`, `lock`, `schema`, `human`, `guard-v3`: non-git spawns go through the new `proc.mjs`.

**Supersedes** (record in the handover):
- **"each test file" (spec P4-AC2):** only runnable files (`*.test.*`, `*.spec.*`) that reference a plan AC id are red-checked. Other changed test-glob files are copied as support. Reason: plans that edit or prune existing tests (P6 deletes and rewrites many legacy assertions) would otherwise be flagged vacuous for deletion-only edits (limit L3), blocking every builder. R-003 still forces every AC into some red-checked file.
- **`run.verify`:** keeps the latest entry per mode only, bounding `run.json` (≤ 64 KB).
- **A failing green `verify`** exits 0 with `pass: false` (cli.md row).
- **`{file}`** is substituted as `./<rel>`, so a file name cannot become a runner option.
- The INV-02 / design.md "verify never reads config.json" conflict is resolved upstream: contracts.md INV-02 lists `verify.testFile`, `verify.timeoutSec` and `testGlobs` (cutover).

### 2. Spine exports (Phase 1A; sync unless noted; throw `SwarmError`)
- **`proc.mjs`:** `async runArgv(argv, {cwd, env = process.env, timeoutMs, logFile, append = false})` → `{exit, timedOut}`.
  - It uses `spawn(argv[0], argv.slice(1), {shell: false, cwd, env, detached: posix, stdio: ["ignore", fd, fd]})`.
  - The log fd is opened with `O_WRONLY|O_CREAT|O_NOFOLLOW` plus `O_TRUNC` (green) or `O_APPEND` (red) on POSIX.
  - On timeout it runs `process.kill(-pid, "SIGKILL")` on POSIX, or `child.kill()` on win32, and sets `exit = 124`. A signal exit → `128 + n`. `ENOENT` → `127`.
  - `basename(argv[0])` of `git` or `git.exe` → throws (INV-03).
  - It is the only v3 module besides `git.mjs` that may import `node:child_process`.
- **`evidence.mjs`:** `isBuilder(task)` = `task.role !== "test-agent" && task.globs.length > 0`; `splitTestFiles(changed, testGlobs, exists)`; `redChecked(runnable, acIds, read)`; `latestEntry(run, mode)`; `recordEntry(run, entry)` → the new `verify` array; `checkGreen(run, fp)`; `checkRed(run, redCheckedNow)`; `unreferencedAcs(acIds, files, read)`; `readCapped(repoRoot, rel)` → string, or `null` when over 1 MB or not regular.
- **`lock.mjs`:** `async withRunLockAsync(paths, fn)`, sharing the acquire and release code of `withRunLock`.
- **`cmd/common.mjs` `FIX_HINTS`** gains `E_NO_EVIDENCE` → `d3n-swarm verify --token …`; `E_RED_REQUIRED` → `d3n-swarm verify --red --token …`; `E_VACUOUS_TEST` → "make the listed tests fail at base"; `E_AC_UNTESTED` → "reference the listed AC ids in a new test".
- **`swarm.mjs`:** `COMMANDS.verify` → `cmd/verify.mjs` `run`; `runTask` accepts `brief` → `cmd/brief.mjs` `run`.

### 3. Check order (appended to P2/P3 lists; nothing reordered)
- `task start`: … → 9 `E_MODEL_NOT_ALLOWED` → **10 `E_RED_REQUIRED`** (builders with globs).
- `task done`: … → 8 `E_OUT_OF_SCOPE` → **9 `E_NO_EVIDENCE`** (builders with globs).
- `close` failures: `E_NOT_OWNER`, `E_PAUSED`, `E_TASKS_OPEN`, `E_HEAD_MOVED`, `E_PLAN_CHANGED`, `E_OUT_OF_SCOPE`, `E_REVIEW_INVALID` → **`E_NO_EVIDENCE`** → **`E_AC_UNTESTED`** → `E_NO_LESSONS` (P3, last). All failures are listed; the first is the top-level code.

### 4. Security
- argv only, never a shell; copies are regular files only, contained by `realpath`; the temp dir is outside the repo and removed in `finally`; the log is opened with `O_NOFOLLOW`; `proc.mjs` refuses `git`.
- Test code from the repo is executed by design: `verify` exists to run it. Smudge filters run during `worktree add`; they are repo code, the same trust level as the tests.

### 5. Documented limits (R-002 granularity)
- **L1:** granularity is per file. A file holding one vacuous test and one red test passes.
- **L2:** the base worktree has only tracked files at base plus the changed test-glob files. A failure caused by missing untracked dependencies (for example `node_modules`) counts as red.
- **L3:** a red-checked modified test file whose edit passes at base is flagged vacuous; put new AC tests in new files.
- **L4:** win32 has no process-group kill, and `.cmd` launchers (`npm`) cannot be spawned without a shell, so use `node` or an absolute executable.
- **L5:** green evidence is bound to the whole tree, so concurrent builders reach `done` only on a jointly green tree.
- **L6:** verify logs are uncapped (shortcut: cap the size if a runaway log is ever seen).

### 6. Allowed existing-test edits
Pinned to the P3 close commit `fdf7065`. Only these edits are allowed.

| # | Location | Allowed edit |
|---|---|---|
| E1 | `tests/v3/helpers.mjs` | Append `makeTestFirstRepo(t, opts)`: `makeTempRepo` (`helpers.mjs:85`) with plan tasks `t-test` (test-agent, `["tests/**"]`) and `t-1` (code-agent, `["src/**"]`, deps `["t-test"]`), and a `.swarm/config.json` `{schema, verify: {test: [execPath, "--test"], testFile: [execPath, "--test", "{file}"], timeoutSec: 60}}` written before `start`. Append `seedRed` and `seedGreen`, which go through the real CLI. Extend `seedClosable` (`helpers.mjs:258`) to run, in order: test task start → write `tests/seed.test.mjs` (references every plan AC; asserts that `src/app.js` exports `version` 2) → test task done → `verify --red` → builder start → write `src/app.js` with version 2 → `verify` → builder done; then P2's review steps and P3's draft handover. |
| E2 | Each P1–P3 test that expects a builder `task start`, a builder `task done` or a passing `close` | Swap `makeTempRepo(` for `makeTestFirstRepo(` (same options), or insert one `seedRed` or `seedGreen` call immediately before the call. |
| E3 | `tests/v3/cli.test.mjs` "AC-7 / TC-03, TC-06: close collects ordered failures" (`:664`, list at `:678`) | Insert `"E_NO_EVIDENCE", "E_AC_UNTESTED"` before P3's trailing `"E_NO_LESSONS"`. |
| E4 | P1/P2 NFR "<= 5 git spawns" tests (`tests/v3/perf-p2.test.mjs`, `tests/v3/cli.test.mjs:931`) | Seeding happens outside `measure()`; the bound is unchanged. |
| E5 | "handover write failure" cases: `tests/v3/cli.test.mjs:736-764` and `tests/v3/p3/close-lessons.test.mjs:142-169` | Assert the AC-8 behaviour: no `details.archived`, `currentDir` still exists, draft untouched. |
| E6 | Eleven tests that E2 cannot adapt (they index `tasks[0]`, build `run.json` by hand, or order their tasks builder-first). Lines at `fdf7065`: `state.test.mjs:121-165`; `scenarios-p2.test.mjs:25-68`, `:71-99`, `:130-200`, `:202-259`; `tasks-reviews-amend.test.mjs:56-168`, `:249-286`, `:347-397`, `:461-575`, `:577-727`, `:730-874` | Change only the setup (fixture plan, added test-agent task, config, seed calls, an AC id inside a fixture test) and how an assertion finds its subject (`tasks.find` by id instead of `tasks[0]`; a count, list or file map that now also includes the seeded task or `src/app.js`). Every P1–P3 behaviour each test checks stays asserted: same codes, exit codes, states, hashes. No test is deleted, skipped or split. |

### 7. Deferred findings folded in
- P2 handover: `close.mjs:126-135` `uiGlobs` over unfiltered `changed` → AC-4; close at the 5/5 spawn cap → AC-7 (no new spawn).
- The P1 handover has no row for P4.
- P3 handover: handover write after the archive, the near-1 MB draft, and the deleted `docs/LESSONS.md` → AC-8.

### 8. Closing protocol (ADR-0019)
This run closes on the **P2** bundle, which refuses `close` when `handover.md` exists and treats `docs/LESSONS.md` as out of scope. So the orchestrator closes first, then, with the run idle, appends `## Pitfalls & Lessons` to the written `plans/04-test-first/handover.md` and adds Prevention Rules to `docs/LESSONS.md`; both go into the same commit. Self-update + install wait until no run is active in either checkout (P5).

## Test Matrix
- **TC-01 (null/empty):** no `config.json` → green uses the schema timeout, `--red` → `E_USAGE`; `testFile` without `"{file}"` → `E_USAGE`; zero runnable files → `E_AC_UNTESTED` listing all ACs; `brief` of a task with no `acs` → all ACs; an empty `run.verify` → `E_NO_EVIDENCE(MISSING)` and `E_RED_REQUIRED(MISSING)`.
- **TC-02 (boundaries):** `AC-1` does not match `AC-10`; `P4-AC-1` does match `AC-1`; a test exits 0 at exactly the timeout → `timedOut`, not vacuous; a file of exactly 1 MB is scanned, 1 MB + 1 byte is unreadable; a test-agent task `done` and no test task `running` → `task start` passes; a modified legacy test without AC ids that passes at base → not red-checked, not vacuous.
- **TC-03 (concurrency / duplicate):** two `verify` processes → the second gets 73; `task fail` during a long verify succeeds and verify's final write retries on `E_STALE_REV`; two red runs → one red entry; an AC-referencing test file added after a red run → `FILES_CHANGED`.
- **TC-04 (scale):** 2,000 changed paths with 200 runnable files × 15 ACs → AC scan ≤ 200 ms; red worktree setup and teardown on a 2,000-file repo ≤ 3 s (excluding test runs).
- **TC-05 (malformed / untrusted):** a symlinked test file → skipped, `ok: false`; a committed symlinked `tests` directory at base → the copy is refused by containment; a test file named `-x.test.mjs` → passed as `./-x.test.mjs`; `verifyCmd: ["git", …]` → refused by `proc.mjs`; the log path pre-created as a symlink → open fails; `config.json` invalid → `E_PLAN_INVALID`.
- **TC-06 (I/O / recovery):** a test runner crash mid-red → the worktree is removed and `git worktree list` shows only the main one; timeout → the grandchild process is killed (pid file, Linux); a verify that writes an untracked file → `treeChanged`, `pass: false`; `abort` during verify → verify's final write gets `E_NO_RUN`, and the archive is intact.
- **TC-07 (AC-7 scenarios):** (a) a builder starts before red → `E_RED_REQUIRED`, then after red it starts; (b) a vacuous test → `E_VACUOUS_TEST`, entry recorded with `ok: false`; (c) an unreferenced AC → refused at red and at close; (d) a green run, then a builder edit → `E_NO_EVIDENCE(STALE)`, re-verify → `done`; (e) test task `running` → `TEST_TASK_RUNNING`; (f) `brief` while PAUSED, without a token, leaves `rev` unchanged; (g) a `uiGlobs` match only inside the spec folder → no `ui` kind required.
- **TC-09 (AC-8):** tmp write fails (injected `fs`) → `current/` and draft intact, and a second `close` succeeds; archive rename fails → no `.handover.md.tmp-*` left; final rename fails after the archive → `details.archived` and `details.pending`, whose file starts with `Outcome: closed`; a draft whose final text is exactly 1 MB closes and `spec status` reports CLOSED, 1 byte more → `NO_HANDOVER`; deleted `docs/LESSONS.md` → `NO_LESSONS_CHANGE`.
- **TC-08:** git-spawn counts for `task start` (builder ≤ 3), `task done` ≤ 5, `close` ≤ 5, `brief` 1.

## NFR & Performance Budget
- Scale: ≤ 20 tasks, ≤ 15 ACs, ≤ 2,000 changed paths, ≤ 200 runnable test files.
- Budget, excluding child test time: green `verify` overhead ≤ 1.5 s at 2,000 files; red setup and teardown ≤ 3 s; `brief` ≤ 300 ms; non-verify commands keep ≤ 500 ms p95 and ≤ 5 git spawns.
- Verification layer: integration through the spawned CLI against temp repos (no mocked git); unit tests of `evidence.mjs`; timing assertions on Linux only.

## Out of Scope
- Mutation testing / test intent (reviewer judgment, PLAN-DRAFT §5b.5).
- Writing `config.json` (P6-AC8 human-run writer).
- Prompt changes that teach `verify` and `brief` (P6-AC2).
- Per-test (sub-file) red granularity; Windows process-group kill.
- Merging `v3-p5` (after this plan closes and is committed).

## Open Questions
None.
