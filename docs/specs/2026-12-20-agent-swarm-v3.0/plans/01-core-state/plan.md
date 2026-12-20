# Plan: v3.0 Plan 01 — Core State: `run.json`, lock, `resolveRun`, lifecycle CLI, v3 hook guard

> Status: READY rev 3 (2026-12-20). Phase-0 `[plan-audit]` by Claude Opus gave PASS on rev 3. Rev 1 and rev 2 were NEEDS_REVISION (15 findings, then 10 more), and all of them are applied here.
>
> Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-20-agent-swarm-v3.0/plans/01-core-state.md --json` and `node <bundle>/scripts/check-task.mjs --task docs/tasks/2026-12-20-agent-swarm-v3.0`.
>
> Read first:
> - `../spec.md` §P1
> - `../design.md` (Architecture, Invariants)
> - `../contracts.md` (INV-01…07, C-01…C-05)
> - `../contracts/cli.md`, `../contracts/run.schema.json`, `../contracts/constitution.json`
> - ADR-0003, ADR-0004, ADR-0005, ADR-0013, ADR-0015
> - `docs/LESSONS.md`
>
> Runs on the installed **v2.2** bundle. The new v3 code is exercised only inside temp repos in tests.
>
> Routing (ADR-0016):
>
> | Role | Model |
> |---|---|
> | Orchestrator | agy `gemini-pro-orchestrator-neon` |
> | Builders | agy Neon medium |
> | test-agent | agy Neon high |
> | Phase-0 `[plan-audit]` and Phase 2.5 spec-reviewer | Claude Opus, Mode B with `SWARM_ROLE=spec-reviewer` |
> | quality-reviewer | Claude Sonnet |
>
> Carbon is used only per ADR-0016. agy workers have no shell, so the Orchestrator runs every `node --test` / `npm test`.

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-20-agent-swarm-v3.0`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-06`, `INV-07`

## Objective

Build the v3 state core next to the v2.2 code:
1. A schema-checked `run.json`, written only by the CLI through an atomic, rev-checked, token-locked writer.
2. `resolveRun(cwd)` as the sole owner of the `.swarm` layout.
3. A hardened git helper and an in-process `contentFp`.
4. A small JSON-Schema-subset validator, plus the frozen schemas and constitution shipped under `scripts/schemas/`. `scripts` is already a bundle item, so packaging is unchanged.
5. The `node scripts/swarm.mjs` CLI with `start | status | resume | pause | takeover | abort | close`. `close` runs without the review gate, which is P2.
6. Owner tokens, and human-only commands recognized by TTY plus a typed confirmation.
7. A v3 hook guard wired in front of the legacy `evaluate()`.

v2.2 behavior is unchanged except for the always-on denies listed in AC-8(a)–(d).

User-visible outcome: a v3 run can be started, survives a dead session, can be resumed, taken over, paused, aborted or closed, and cannot be corrupted or rewritten by an agent tool call.

## Acceptance Criteria

- [ ] AC-1 (P1-AC1; R-031, R-034, R-022) — `start`
  - **Command:** `node scripts/swarm.mjs start <planDir> --as <claude|agy|codex|generic> [--json]`.
  - **Preconditions:**
    - clean tree;
    - branch ≠ `config.defaultBranch` (default `main`) and ≠ `master`;
    - no `currentDir`;
    - bundle outside `repoRoot`.
  - **Build:** write the whole C-04 layout into `swarmDir/.current-tmp-<pid>/`, then `renameSync` it to `currentDir`. `EEXIST`/`ENOTEMPTY` → `E_RUN_EXISTS` and the tmp dir is removed.
  - **`run.json` fields, literally:**

    | Field | Value |
    |---|---|
    | `schema` | `"d3n-swarm/run@1"` |
    | `rev` | `1` |
    | `runId` | `<planId>-<UTC YYYYMMDDTHHMMSSZ>` |
    | `specId` | see below |
    | `planId` | `plan.json.id` |
    | `planDir` | repo-relative POSIX path |
    | `planFp` | C-03 |
    | `base` | HEAD as 40-hex |
    | `branch` | current branch |
    | `status` | `"ACTIVE"` |
    | `owner` | `{harness, tokenHash: "sha256:"+hex(sha256(token)), since: <ISO>}` |
    | `createdAt` | ISO timestamp |
    | `tasks` | each plan task mapped to `{id, role, globs, weight, deps: deps ?? [], state: "pending", attempts: 0, quotaRetries: 0, model: null, history: []}` |
    | `reviews` | `{}` |
    | `amendments` | `[]` |
    | `requiredReviews` | `plan.reviews ?? ["spec","quality"]` |
    | `verifyCmd` | `plan.verify?.test ?? config.verify?.test ?? ["npm","test"]` |

  - **`specId`:** `<planDir>/../../spec.json` `id` when that file exists. Otherwise it is the basename of `<planDir>/../..`, which must match `spec.schema.json` `id`, else `E_PLAN_INVALID`.
  - **`plan.snapshot.json`:** `{planJson, planMd, contracts: {path: content}}`.
  - **Output:** `--json` prints `{ok:true, runId, token}`. The token is 32 random bytes, hex-encoded (64 chars), and is written nowhere on disk.
- [ ] AC-2 (P1-AC2) — `start` refusals.
  - On refusal: exit `2`, and nothing is left under `swarmDir` except a pre-existing `config.json` / `archive/`.
  - Checks run in this order:
    1. `currentDir` exists (even with a corrupt `run.json`) → `E_RUN_EXISTS`.
    2. Dirty tree (any `git status --porcelain` line outside `swarmDir`) → `E_BAD_BASE`.
    3. Detached HEAD, `main`, `master` or `config.defaultBranch` → `E_BAD_BASE`.
    4. Any of these → `E_PLAN_INVALID`, with `details.errors[]` as `[{path, message}]`:
       - `planDir` resolves (realpath) outside `repoRoot`;
       - `plan.json` is missing, larger than 1 MB, unparsable, schema-invalid, or has an `id` ≠ the directory basename;
       - `plan.md` is missing;
       - a spec id is invalid;
       - `config.json` is present but schema-invalid.
    5. Bundle root equal to or inside `repoRoot` → `E_BUNDLE_WRITE`.
  - Missing or invalid flags → `E_USAGE`, exit `64`.
- [ ] AC-3 (P1-AC3; R-030) — `run.mjs` and `lock.mjs` implement C-04/C-05 as amended in Contracts §2.
  - **Stale rev:** sequential `writeRun(paths, x, 1)` then `writeRun(paths, y, 1)` → the second throws `E_STALE_REV`.
  - **Live lock:** a lock file held by a live pid → `E_LOCK_BUSY`; at the CLI, exit `73`.
  - **Dead lock:** a lock held by a dead pid on the same host is reclaimed.
  - **Corrupt `run.json`:** unparsable, schema-invalid, larger than 1 MB, or a symlink.
    - Every command except `status`, `abort` and `start` exits `2` with `E_STATE_CORRUPT`; `start` exits with `E_RUN_EXISTS`.
    - `status --json` prints `{ok:true, active:true, corrupt:true, error}` and exits `0`.
- [ ] AC-4 (P1-AC4; INV-01, INV-03; C-01) — Seams and shipped data.
  - **Source scan:** no `.swarm` literal in the INV-01 module list outside `run.mjs`, and no `child_process` import outside `git.mjs`. `lock.mjs` may import `isPidAlive` from `scripts/run-locked.mjs`.
  - **Git hardening:**
    - Every git spawn passes through an injectable spawner. A test asserts its argv contains `-c core.fsmonitor=false` and `-c core.hooksPath=<null device>`, that the env has `GIT_CONFIG_NOSYSTEM=1`, and that `diff`/`log`/`show` argv also have `--no-textconv --no-ext-diff`.
    - A real repo whose `.git/config` sets `core.fsmonitor` to a marker-writing script runs `head`, `branch`, `isClean`, `listFiles` and `changedPaths`, and the marker is absent afterwards.
  - **Schema copies:** `scripts/schemas/{run,plan,spec,models,config}.schema.json` and `scripts/schemas/constitution.json` are byte-identical to the files in `docs/tasks/2026-12-20-agent-swarm-v3.0/contracts/`.
  - **Validator:** `schema.mjs`
    - accepts every `examples[]` entry and the fixtures `tests/v3/fixtures/run.valid.json` and `tests/v3/fixtures/plan-valid/plan.json`;
    - rejects one mutation each of: extra property, wrong `const`, pattern miss, missing `required`, `minItems`, wrong `enum`, `contains` miss.
  - **Token comparison:** a source scan finds `timingSafeEqual` in `cmd/common.mjs`.
- [ ] AC-5 (P1-AC5; R-025) — Owner token.
  - `close` with no `--token`, or with a token that is not 64-hex or does not match → `E_NOT_OWNER`.
  - `resume --as <owner harness> --json` on an ACTIVE run prints `{ok:true, token, running:[ids of running tasks]}`; the previous token then gets `E_NOT_OWNER`.
  - `resume --as <other harness>` on an ACTIVE run → `E_TAKEOVER_REQUIRED` (`rule: "R-025"`).
- [ ] AC-6 (P1-AC6; R-012, R-035) — Human gate (`human.mjs`).
  - **`confirmHuman({expect, io})`:**
    - async; resolves `true` only if `io.isTTY === true` and `await io.readLine(prompt)` returns exactly `expect`;
    - `io = {isTTY, readLine, write}`;
    - the CLI builds `io` from `process.stdin`/`stdout`, with `isTTY = stdin.isTTY && stdout.isTTY`.
  - **`expect`:** `run.planId` for `pause`, `takeover`, `resume` of a PAUSED run, and `abort`; the literal `abort` for `abort` when `run.json` is corrupt.
  - **Refusal:** `E_HUMAN_REQUIRED` (`R-012`), exit `2`, `run.json` byte-identical. The CLI spawned with piped stdio always gets this, so tests use injected `io` for the positive paths.
  - **`pause`:** sets `status:"PAUSED"` and prints `{ok:true, status:"PAUSED"}`. While PAUSED, `close` → `E_PAUSED` (`R-035`).
  - **Human `resume` of a PAUSED run:**
    - HEAD = base → ACTIVE, the token rotates, prints `{ok:true, token, running}`.
    - HEAD ≠ base → `readLine("rebase base to HEAD? [y/N] ")`:
      - `y`: set `base=HEAD`, append `{at, oldFp: planFp, newFp: planFp, reason: "rebase", human: true, rebasedFrom: <old base>}`, set `reviews: {}`, then ACTIVE with a new token.
      - anything else: stays PAUSED, exit `2`, `E_HEAD_MOVED`.
  - **`takeover --as <h>`:** sets `owner.harness`, rotates the token, prints `{ok:true, token}`.
- [ ] AC-7 (P1-AC7; R-013, R-041, R-011, R-032) — Archive and close.
  - **`abort`:**
    - unlinks `run.lock` if present, then renames `currentDir` to `archiveDir/<specId>/<runId>/`, with `outcome:"aborted"` set in the archived `run.json` by a CLI write before the rename;
    - prints `{ok:true, archived:<repo-rel path>}`.
  - **Corrupt `abort`:** renames to `archiveDir/_corrupt/<UTC YYYYMMDDTHHMMSSZ>/`, and `run.json` stays byte-identical.
  - **Rename failure:** archive functions take `{renameSync}` and the command `run()` ctx takes `fs`. An injected `EXDEV` → `E_ARCHIVE_FAILED`. `currentDir` is not renamed and stays a valid, retryable run (it may already carry `outcome`); nothing is written outside it.
  - **`close --token <t>` (P1 gate):**
    - Collects every failure from `E_NOT_OWNER`, `E_PAUSED`, `E_HEAD_MOVED` (HEAD ≠ base) and `E_PLAN_CHANGED` (recomputed `planFp` ≠ `run.planFp`).
    - On failure: top-level `code` = the first in that order, `details.failures = [{code, rule}]`.
    - A pre-existing `handover.md` refuses first, before any write, with `E_ARCHIVE_FAILED` and `details.reason: "handover exists"`.
    - On success:
      1. set `outcome:"closed"`;
      2. archive;
      3. **then** write `<planDir>/handover.md` with lines `Outcome: closed`, `Run: <runId>`, `Base: <sha>`;
      4. print `{ok:true, archived, handover}`.
    - If step 3 fails, the command returns `E_ARCHIVE_FAILED` with `details: {reason: "handover write failed", archived}` so the human can write the handover by hand.
- [ ] AC-8 (P1-AC8; R-021, R-022, R-010, R-011) — v3 hook guard.
  - **Wiring:** `guard-v3.mjs` exports `guardV3(ctx, {paths, bundleRoot, env})` → `PASS` or `{verdict:"deny", reason}`. The order inside `decide()` is pinned in Contracts §4.
  - **Root session:** `!ctx.isSubagent && !env.SWARM_ROLE`.
  - **Always denied, idle or not:**
    - (a) File-tool edits whose realpath is one of:
      - inside `swarmDir/current/` and named `run.json`, `sessions.json`, `plan.snapshot.json` or `run.lock`;
      - `configFile`;
      - inside `archiveDir`.

      Reason prefix `[E_STATE_WRITE]`.
    - (b) Shell segments (`commandEntriesFor` + `expandShellSegments`) with `hasShellWrite`.
      - Tokens are every non-option argument plus redirect targets, after quote removal, resolved against `entry.cwd`. Matching is on the token, never a substring.
      - Deny when a token equals or lies inside `currentDir`, `archiveDir`, one of the (a) files or `configFile`.
      - Also deny when a token equals `swarmDir`, or is a strict ancestor of `swarmDir` other than `repoRoot` itself. So `rm -rf .swarm` is denied, while `git rm -r --cached .` and `cp -r . /tmp/x` pass.
      - Reason prefix `[E_STATE_WRITE]`.
    - (c) Edits or shell writes resolving inside the bundle, or to a `HOOK_CONFIG_FILES` entry resolved against `paths?.repoRoot ?? ctx.repoRoot`. Reason prefix `[E_BUNDLE_WRITE]`.
  - **Denied while `currentDir` exists:**
    - (d) Any segment whose `stripLeadingEnv` text matches `V3_HISTORY_RE = /^git(?:\s+(?:-[cC]\s+\S+|--[\w-]+(?:=\S+)?))*\s+(commit|rebase|reset|cherry-pick|merge|am|revert|pull|switch|checkout)(?=\s|$)/i`, for every agent session including the root. Reason prefix `[E_HEAD_MOVED]`. Humans commit from their own terminal.
    - (d), (e) and (f) inspect `executedText(command).text` when `parsed` (the legacy pattern at `policy-core.mjs:1656-1663`), so quoted data such as `grep "git commit"` is not matched.
    - (e) Every `ALWAYS_RULES` hit, ignoring the publish opt-in.
    - (f) Every `SWARM_RULES` and `findDependencyMutation` hit.
    - (g) If `run.json` is corrupt, every file-tool edit and shell write inside `repoRoot` (`[E_STATE_CORRUPT]`).
  - **Legacy:** v2.2 behavior is otherwise unchanged. Every pre-existing test passes unedited.
  - **Deferred to P2:** the full spec P1-AC8 "`.swarm/**` except own role dirs". Spec P1-AC8 and ADR-0013 are superseded on the worker-commit premise: v2.2 never had such a guard, and (d) is new.
- [ ] AC-9 (P1-AC9; R-042, NFR) — Failure scenarios and performance (`tests/v3/scenarios.test.mjs`, `tests/v3/perf.test.mjs`).
  - (a) **Orchestrator death:** `start`, then a new process runs `resume --as <same>`. The run continues and the old token is refused.
  - (b) **Contention:** B runs `resume` (same harness), then A's `close` → `E_NOT_OWNER`, then B's `close` succeeds.
  - (c) **Corrupt run:** `run.json` corrupt, then `abort` with injected `io` typing `abort` archives it to `_corrupt/`.
  - (d) **Hook p95, Linux only** (`t.skip` elsewhere): 50 spawned `node scripts/hook-claude.mjs` decisions on a Write payload into a temp repo with an ACTIVE v3 run give p95 wall time ≤ 150 ms.
  - `npm test` passes 100% on Linux, and no pre-existing test is edited.

## Scope / Lanes

- `scripts/lib/run.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/lock.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/git.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/schema.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/lib/cmd/common.mjs` — code-agent (lane: core, Phase 1A spine)
- `scripts/schemas/**` — code-agent (lane: core, Phase 1A spine)
- `scripts/swarm.mjs` — code-agent (lane: cli)
- `scripts/lib/cmd/start.mjs` — code-agent (lane: cli)
- `scripts/lib/cmd/status.mjs` — code-agent (lane: cli)
- `scripts/lib/cmd/close.mjs` — code-agent (lane: cli)
- `scripts/lib/cmd/owner.mjs` — code-agent (lane: human)
- `scripts/lib/cmd/abort.mjs` — code-agent (lane: human)
- `scripts/lib/human.mjs` — code-agent (lane: human)
- `scripts/lib/guard-v3.mjs` — code-agent (lane: hook)
- `scripts/lib/run-hook.mjs` — code-agent (lane: hook)
- `scripts/lib/policy-core.mjs` — code-agent (lane: hook)
- `tests/v3/**` — test-agent

## Contracts

1. **Frozen inputs:**
   - `../contracts.md` INV-01…07 and C-01…C-05;
   - `../contracts/cli.md`, for the P1 commands only;
   - `../contracts/*.schema.json`;
   - `../contracts/constitution.json` codes.

   **Supersedes:**
   - C-05 (dead-pid reclaim) supersedes the "never auto-steal" lock rows in `design.md`.
   - AC-8(d) supersedes the "keep the v2.2 worker-commit guard" wording in spec P1-AC8 and ADR-0013; no such guard existed.
   - `E_TAKEOVER_REQUIRED` maps to `R-025`.
2. **Spine exports (Phase 1A).** Phase 1B lanes import only these. Errors are thrown as `SwarmError {code, details}`, exported from `common.mjs`, and never returned as error objects. All spine functions are sync.
   - **`run.mjs`:**
     - `resolveRun(cwd)` → C-04 paths. Throws `E_NO_REPO`.
     - `readRun(paths)` → `{run}`. Throws `E_NO_RUN` or `E_STATE_CORRUPT`; a symlinked `run.json` counts as corrupt.
     - `writeRun(paths, next, expectedRev)` → runs under the lock; throws `E_STALE_REV` or `E_STATE_CORRUPT`.
     - `createRun(paths, run, snapshot)` → tmp dir plus rename, per AC-1.
       - The tmp dir name is `.current-tmp-<pid>-<8 random hex>`.
       - `start` first removes stale `.current-tmp-<pid>-*` dirs whose pid is dead.
     - `archiveRun(paths, {outcome, specId, runId, corrupt, renameSync = fs.renameSync})` → returns the archive path. Unlinks `run.lock` before the rename.
     - `PROTECTED_STATE_FILES = ["run.json", "sessions.json", "plan.snapshot.json", "run.lock"]`.
   - **`lock.mjs`:** `withRunLock(paths, fn)` implements C-05. It fails fast with `E_LOCK_BUSY` and has no wait.
     - It is used **only inside `run.mjs`**: `writeRun` and `archiveRun` take the lock themselves, and Phase-1B code never calls `withRunLock`, so locks never nest.
     - `archiveRun` unlinks the lock as its last step before the rename. Release tolerates `ENOENT`.
     - `createRun` takes no lock; the tmp-dir rename is its mutex.
   - **`git.mjs`:** every function takes `{spawn}` for injection (default: `child_process.spawnSync`).
     - `git(repoRoot, args, opts)`
     - `head(repoRoot)`
     - `branch(repoRoot)` → `null` if detached
     - `isClean(repoRoot, {excludeDirs})`
     - `listFiles(repoRoot)`
     - `changedPaths(repoRoot, base)`
     - `contentFp(repoRoot, {excludeDirs})`
     - `planFp(planDir, contractPaths)` → C-03; reads files with `fs`, no git

     Repo clean/smudge `filter.*` drivers can still run under `git status`. This limit is documented in a code comment and handled in P5.
   - **`schema.mjs`:**
     - `validate(schema, value, {schemas})` → `{ok, errors: [{path, message}]}`. It supports exactly the keyword subset listed in `design.md` §Modules, `anyOf` included, and treats any other keyword as an error, never ignoring it silently.
     - `loadSchemas(bundleRoot)` → reads `scripts/schemas/*.schema.json`, keyed by `$id` (the file name). `RULE_OF` reads `scripts/schemas/constitution.json` separately.
   - **`cmd/common.mjs`:**
     - `SwarmError`
     - `fail(code, details)` → throws
     - `RULE_OF` → code → `R-xxx` or `null`, built from `scripts/schemas/constitution.json` plus the extra mapping in §1
     - `exitFor(code)` → `E_USAGE` 64, `E_LOCK_BUSY` 73, others 2
     - `checkToken(run, token)` → `timingSafeEqual` on the sha256 digests; throws `E_NOT_OWNER`
     - `envelope(result | error)` → `{ok, …}` or `{ok:false, code, rule, message, details}`
3. **CLI conventions:**
   - `scripts/swarm.mjs` dispatches `argv[2]` to `cmd/*.mjs`.
   - Each module exports `async run(args, {cwd, env, io, now, bundleRoot, fs}) → {exitCode, result}`. `cmd/owner.mjs` exports `resume`, `pause` and `takeover`; `abort.mjs` exports `abort`.
   - **`run()` always resolves on a refusal.** It catches `SwarmError` and returns `{exitCode: exitFor(code), result: envelope(err)}`. Only a non-`SwarmError` exception rejects; `swarm.mjs` maps that to exit 1 with the message on stderr.
   - `--json` prints the envelope as one line. Human output is one line per fact; refusals print `<code> (<rule>): <fix command>`.
   - **`status --json` with no run:** `{ok:true, active:false}`.
   - **`status --json` with a run:** `{ok:true, active:true, corrupt:false, status, runId, planId, ownerHarness, base, headMoved, planChanged, tasks:[{id, state, attempts, quotaRetries, model}], reviews}`.
4. **Hook wiring:**
   - `policy-core.mjs` changes only by adding `export` to the existing `firstRuleHit` and `commandEntriesFor`, with no behavior change.
   - `decide(harness, raw, {env, bundleRoot, guard = guardV3})`: the guard is injectable for TC-10.
   - In `run-hook.mjs` `decide()`, after `normalize`, for PreToolUse events, in this order:
     1. `paths = (() => { try { return resolveRun(ctx.repoRoot); } catch { return null; } })()`.
     2. AC-8(c) runs even when `paths` is `null`.
     3. `try { r = guardV3(ctx, {paths, bundleRoot, env}) } catch { r = (paths && fs.existsSync(paths.currentDir)) ? deny("[E_STATE_CORRUPT] guard error") : PASS }`.
     4. A deny returns immediately; otherwise the legacy `evaluate()` runs.
   - The agy `PostToolUse` branch is unchanged.
5. **Package:**
   - Data ships under `scripts/schemas/`, so `package.json` `files` and `BUNDLE_ITEMS` are unchanged (`install.test.mjs:906-908` and `self-update.test.mjs:109-136` stay green). This pivots contracts.md C-01 from `schemas/` to `scripts/schemas/`.
   - `plan.snapshot.json` stores `planJson` and `planMd` as raw strings.
   - `planFp` hashes each contract path string exactly as written in `plan.json`. The path must realpath inside the spec dir, else `E_PLAN_INVALID`.
   - The version stays `2.2.0`, and there are no CHANGELOG edits (P6; `tests/release.test.mjs:42` requires an empty `[Unreleased]`).
6. **Allowed existing-test edits:** None.

## Test Matrix

- TC-01 (null/empty):
  - `start` with an empty `tasks` array, a missing `plan.json`, a missing `plan.md`, or no `--as` → `E_PLAN_INVALID` / `E_USAGE`.
  - `status` with no run → `{ok:true, active:false}`, exit 0.
- TC-02 (boundaries):
  - `run.json` of exactly 1 MB is accepted; 1 MB + 1 byte → `E_STATE_CORRUPT`.
  - The first write moves `rev` from 1 to 2.
  - A 64-hex token is accepted; 63 or 65 hex chars → `E_NOT_OWNER`.
- TC-03 (concurrency / duplicate):
  - Sequential stale `writeRun` → `E_STALE_REV`.
  - Two `start` calls racing on the rename → one `E_RUN_EXISTS`, with no tmp dir left behind.
  - A double `close` → the second gets `E_NO_RUN`.
  - Live-pid lock → exit 73; dead-pid lock → reclaimed.
- TC-04 (scale): a plan with 20 tasks and 15 ACs starts, `run.json` < 64 KB, and `status --json` lists all 20 tasks.
- TC-05 (malformed / untrusted):
  - `plan.json` with an extra key, a bad id, an id ≠ dir name, or a non-array `globs`; a `planDir` outside the repo.
  - A symlinked `run.json` → `E_STATE_CORRUPT`.
  - A fsmonitor marker repo → no execution.
  - **Hook cases:**

    | Case | Expected |
    |---|---|
    | Write to `.swarm/current/run.json` via `../` or a symlink | deny `[E_STATE_WRITE]` |
    | `echo x > .swarm/current/run.json` | deny |
    | `rm -rf .swarm` / `rm -rf .swarm/current` / `mv .swarm/current x` | deny |
    | `cat .swarm/current/run.json` | pass |
    | `echo x > tsconfig.json` | not denied by the guard |
    | Write to `.swarm/swarm.config.json` | not denied by the guard |
- TC-06 (I/O / recovery):
  - `EXDEV` on archive → `currentDir` intact, no handover written.
  - A tmp file left by a crash between write and rename (simulated by a pre-created stray `run.json.tmp-*`) → `readRun` still returns the old valid run.
  - Corrupt `abort`.
  - Human `resume` after a side commit: `y` rebases (amendment fields per AC-6); `n` → `E_HEAD_MOVED`, still PAUSED.
- TC-07 (owner): the AC-5 and AC-9(a,b) sequences.
- TC-08 (human gate):
  - Piped stdio → `E_HUMAN_REQUIRED` for `pause`, `takeover`, `abort` and PAUSED `resume`.
  - Injected `io` with a wrong string → `E_HUMAN_REQUIRED`; with the right string → success.
- TC-09 (guard while a v3 run exists):
  - `git push` with the opt-in env set → deny.
  - `git commit -m x` from a subagent **and** from the root → deny `[E_HEAD_MOVED]`.
  - `git -c a=b rebase main` → deny.
  - `git status`, `git diff`, `git merge-base HEAD main` and `grep -rn "git commit" agents` → pass.
  - `git --no-pager commit -m x`, `git checkout main` and `git checkout -- file.txt` (discards work) → deny.
  - `npm install left-pad` → deny.
  - A `SWARM_ROLE=code-agent` root counts as non-root.
  - Assertions check the verdict plus a set of acceptable reason prefixes (LESSONS `[Test]`).
- TC-10 (legacy unchanged): with no v3 files and paths outside `swarmDir`, the bundle and hook configs, a sample of legacy hook fixtures gives identical `decide()` output with the real guard and with `guard: () => PASS`.
- TC-11 (seams): the INV-01/INV-03 source scans, injected-spawner argv/env assertions, schema copy equality, the valid fixtures and the mutation set.
- TC-12 (NFR): the AC-9(d) p95 benchmark, Linux only.

## NFR & Performance Budget

- Expected Data Scale:
  - ≤ 20 tasks and ≤ 15 ACs per plan;
  - `run.json` ≤ 64 KB, hard-capped at 1 MB;
  - about 10,000 tracked files for `contentFp`.
- Performance Budget:
  - hook decision ≤ 150 ms p95 with an ACTIVE v3 run, including Node startup;
  - non-`verify` CLI commands ≤ 500 ms p95, with ≤ 5 git spawns each.
- Verification Layer:
  - integration: TC-12, which spawns the real hook on Linux;
  - unit: the git spawn count, asserted through the injected spawner.

## Out of Scope

- Deferred to P2:
  - role-dir permissions and `sessions.json` writing;
  - `.swarm/**`-minus-role-dirs protection;
  - task commands, the review gate and `plan amend`;
  - the `models.json` reshape, the installer shim and `fast-executor` removal;
  - the parity suite.
- Deferred to P3: plan and spec checks, `spec status`, and deleting the legacy scripts.
- Deferred to P4: `verify` and briefs.
- Deferred to P5: the shell matcher rewrite and filter-driver hardening. `guard-v3` reuses `expandShellSegments` / `hasShellWrite` as they are.
- Deferred to P6: CHANGELOG, prompts and docs.

## Open Questions

None.
