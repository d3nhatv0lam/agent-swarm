# Plan: v3.0 Plan 02 — Permissions, Tasks, Reviews, Models

> Status: DRAFT rev 1.
>
> Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-20-agent-swarm-v3.0/plans/02-permissions-tasks.md --json` and `node <bundle>/scripts/check-task.mjs --task docs/tasks/2026-12-20-agent-swarm-v3.0`.
>
> Read first:
> - `../spec.md` §P2
> - `../design.md` (Write permissions, Run state machine)
> - `../contracts.md` (INV-01…07, C-01…C-05)
> - `../contracts/cli.md`, `../contracts/run.schema.json`, `../contracts/plan.schema.json`, `../contracts/models.schema.json`, `../contracts/constitution.json`
> - ADR-0006, ADR-0007, ADR-0009, ADR-0010, ADR-0012, ADR-0013, ADR-0016
> - `../plans/01-core-state.md` rev 3 (its spine exports are the only v3 API P2 may import)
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

- [ ] AC-1 (P2-AC1; R-020, R-026) — **Hook role resolution and write permissions.** `guard-v3.mjs` gains a block that runs **only while `currentDir` exists**, after the P1 (a)–(g) checks. Role resolution uses `resolveV3Role(ctx, {run, sessions, env, roleNames})` from `perm.mjs` and returns the first match of:
  1. `ctx.agentType`, normalized with `normalizeRoleName` (`normalize.mjs:19`) and present in `roleNames`;
  2. `sessions.sessions[ctx.sessionId].role`;
  3. `env.SWARM_ROLE`, if present in `roleNames`;
  4. `"orchestrator"` when `!ctx.isSubagent && !env.SWARM_ROLE && ctx.harness === run.owner.harness`;
  5. otherwise `null`.

  `roleNames` = keys of `loadRoleDefaults(bundleRoot)` (`state.mjs:194`). A `SWARM_ROLE` that is not in `roleNames` resolves to `null`, never to the root fallback.

  **Write rules.** For each file-tool edit path (realpath, then repo-relative POSIX):

  | Situation | Rule |
  |---|---|
  | Outside `repoRoot` | Unchanged; P5 handles it. |
  | PAUSED, and role is `orchestrator` | Allowed. Only the P1 (a)–(c) checks apply (ADR-0005). |
  | Role `null`, while ACTIVE | Denied: `[E_ROLE_UNKNOWN]`. |
  | Role R, while ACTIVE | Allowed only if `allowedWrite(run, R, relPath, {specDir})` is true. Otherwise `[E_OUT_OF_SCOPE]`. |

  `allowedWrite` is true for:
  - **orchestrator:** `<specDir>/**` and `.swarm/current/orchestrator/**`.
  - **worker roles** (`code-agent`, `test-agent`, `docs-agent`, `security-agent`, `ui-agent`): `.swarm/current/tasks/<t>/**`, plus the globs of every task t with `role === R` and `state === "running"`.
  - **reviewer kind K**, where `spec-reviewer`→`spec`, `quality-reviewer`→`quality`, `ui-agent`→`ui`, `security-agent`→`security`: `.swarm/current/reviews/K.md` and `.swarm/current/scratch/K/**`. `ui-agent` and `security-agent` get both their worker rules and their reviewer rules.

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
  8. `attribute()` strays → `E_OUT_OF_SCOPE` (`details.strays: [{path, reason}]`, sorted by path)

  **`attribute(run, changed, {specDir, hashOf})` reasons:**

  | Reason | When |
  |---|---|
  | `unowned` | The path matches no running or done task glob and is not under `specDir`. |
  | `pending-task` | The path matches a `pending`, `failed` or `blocked` task's glob. |
  | `done-task-changed` | The path matches a `done` task's glob, and is either absent from that task's `files` or its current hash differs. |

  **Definitions:**
  - `changed` = `changedPaths(repoRoot, base)` from P1, minus paths under `swarmDir`.
  - The hash of a deleted file is `null`.

  **On success:**
  - set `state: "done"`;
  - set `files` = `{path: hashOf(path)}` for every changed path matching this task's globs;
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
    6. `E_OUT_OF_SCOPE` (`R-020`) — `attribute()` strays.
    7. `E_REVIEW_INVALID` (`R-005`) — one failure per invalid kind, `{code, rule, kind, reason}`.
  - **Required kinds** = `run.requiredReviews`, plus `ui` if any changed path matches `config.uiGlobs`. `config.json` is read at close time; it is agent-unwritable by P1 R-021.
  - **Review `reason`:**
    - `MISSING` — no snapshot, no file, or no line matching `/^Verdict: (PASS|FAIL|INCONCLUSIVE)\s*$/m`. The first match wins.
    - `NOT_PASS` — the verdict is not `PASS`.
    - `STALE` — the snapshot `planFp` ≠ `run.planFp`, or the snapshot `contentFp` ≠ the current one.
  - **Unchanged from P1:** the top-level `code` is the first failure, and the success path (archive, then handover) is the same.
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
  - **Writes:**
    - the new `planFp`, `requiredReviews` and `verifyCmd`;
    - a rewritten `plan.snapshot.json`;
    - `reviews: {}`;
    - `amendments.push({at, oldFp, newFp, reason, human})`.
  - **Output:** `{ok: true, planFp, human, reset: [ids]}`.
- [ ] AC-8 (P2-AC8) — **Models, dispatch and shim.**
  - **`models.json` gains** the v3 keys `schema`, `weights`, `reviewer` and `orchestrator`, using the ADR-0016 default lists (Contracts §4). The legacy `tiers` and `roleOverrides` keys stay unchanged until P6.
  - **`models.mjs` exports:**
    - `loadModels(bundleRoot)` — validates the v3 keys against `scripts/schemas/models.schema.json`, else `E_MODELS_INVALID`;
    - `pickEntry`;
    - `dispatchFor` (Contracts §3).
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
    - On `E_SHIM_FOREIGN` it exits 1 with `shim: refusing to overwrite foreign <path>` on stderr.
    - Without the flag, output and behavior are byte-identical to today.
- [ ] AC-9 (P2-AC9; ADR-0013) — **Parity suite** (`tests/v3/parity.test.mjs`, new tests only). Every case runs through `decide("claude", payload)` and `decide("agy", payload)` against a temp repo with an ACTIVE v3 run, and asserts the verdict plus a set of acceptable reason prefixes. All of these are denied:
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

  `npm test` passes 100% on Linux, and no pre-existing test is edited.

## Scope / Lanes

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
   - the P1 rev 3 spine (`run.mjs`, `git.mjs`, `schema.mjs`, `cmd/common.mjs`, `human.mjs`) and the P1 CLI conventions

   P2 does not edit any P1 spine file.

   **Supersedes:**
   - **ADR-0009 and spec P2-AC8:** removing `fast-executor` and the TIER_* names moves to P6 (see Required upstream edits). It would rewrite about 100 lines across `tests/models.test.mjs`, `tests/sync-adapters.test.mjs`, `tests/install.test.mjs`, `tests/policy-core.test.mjs`, `tests/templates.test.mjs`, `tests/presets.test.mjs` and `tests/self-update.test.mjs`, and touch `scripts/sync-adapters.mjs` and `scripts/install.mjs` model profiles.
   - **Spec P2-AC8's "installer writes defaults for detected harnesses":** the bundle ships multi-harness lists unchanged. Per-harness filtering would break `install.test.mjs:456` (`deepEqual(installedModels, applyModelProfile(...))`).
   - **Shim:** opt-in by `--shim-dir`, so tests never touch the real `~/.local/bin`.
2. **Spine exports (Phase 1A).** All are sync and throw `SwarmError`.
   - **`perm.mjs`:**
     - `ROLE_TO_REVIEW_KIND`, the frozen map from AC-1;
     - `resolveV3Role(ctx, {run, sessions, env, roleNames})` → role string or `null`;
     - `allowedWrite(run, role, relPath, {specDir})` → boolean;
     - `attribute(run, changed, {specDir, hashOf})` → `{strays: [{path, reason}], byTask: {id: [paths]}}`;
     - `specDirOf(run)`.

     Globs use `matchesAny` from `scripts/lib/glob.mjs:46`.
   - **`models.mjs`:**
     - `loadModels(bundleRoot)` → `{weights, reviewer, orchestrator}`;
     - `pickEntry(list, model, effort)` → entry or `null`;
     - `dispatchFor(entry)` (§3).
   - **`cmd/guards.mjs`:**
     - `loadActive(paths, args, {needToken = true, allowPaused = false})` → `{run, snapshot}`, covering `E_NO_RUN`, `E_NOT_OWNER` and `E_PAUSED`;
     - `assertPlanUnchanged(paths, run, snapshot)` → recomputes `planFp` with P1 `planFp(planDir, plan.contracts ?? [])` and throws `E_PLAN_CHANGED` (`details: {expected, actual}`);
     - `hashOf(repoRoot)` → `(rel) => "sha256:" + hex | null` (`null` if the file is missing), with each read capped at 1 MB (INV-06);
     - `findTask(run, id)` → task or throws `E_USAGE`.
   - **`swarm.mjs`:** dispatch is extended so that `task <sub>`, `review <sub>` and `plan <sub>` route to `cmd/task.mjs` (`start`, `done`, `fail`), `cmd/review.mjs` (`start`) and `cmd/amend.mjs` (`amend`). An unknown subcommand → `E_USAGE`.
3. **`dispatchFor(entry)` mapping** (`model` is `harness:id`):

   | Harness | Output |
   |---|---|
   | `agy` | `{harness: "agy", cliArgs: ["--model", id + (effort ? "-" + effort : ""), ...(effort ? ["--effort", effort] : [])], subagentModel: AGY_SUBAGENT[id] ?? "inherit"}` with `AGY_SUBAGENT = {"gemini-4-carbon": "pro", "gemini-4-neon": "pro", "gemini-4-hydrogen": "flash"}` |
   | `claude` | `{harness: "claude", agentModel: id, effort: effort ?? null}` |
   | `codex` | `{harness: "codex", model: id, effort: effort ?? null}` |
   | `generic` | `{harness: "generic", model: id}` |

   The agy `-<effort>` suffix matches the `agy models` ids, e.g. `gemini-4-neon-medium`.
4. **`models.json` v3 keys** follow `../contracts/models.schema.json` `examples[0]`, the ADR-0016 lists. The schema validator runs on `{schema, weights, reviewer, orchestrator}` only; legacy keys are ignored by `models.mjs`.
5. **`sessions.json`:**
   - Shape: `{sessions: {<childId>: {role, parentId, ts}}}`, the same as the legacy `.hook-sessions.json`.
   - Writer: the existing agy PostToolUse branch (`run-hook.mjs:199`, `recordAgySubagentSession`). When `resolveRun(ctx.repoRoot).currentDir` exists, it writes `currentDir/sessions.json` instead of the legacy file, reusing `acquireSessionLock`, `renameWithRetry`, `FORBIDDEN_SESSION_KEYS` and the lstat/nlink guards (`run-hook.mjs:85-184`) with the lock at `currentDir/sessions.lock`. Otherwise the legacy behavior is unchanged.
   - Reader: `guard-v3` uses the same lstat/nlink/realpath checks as `readHookSessions` (`state.mjs:208`). Anything invalid → `{sessions: {}}`.
6. **`policy-core.mjs`** changes only by exporting `checkRoleCommands` (`policy-core.mjs:1088`), with no behavior change.
7. **Allowed existing-test edits:** None. P2 adds tests only under `tests/v3/`.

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
- **TC-06 (I/O / recovery)**
  - A deleted file under a done task → `done-task-changed`.
  - A deleted file under a running task → recorded with hash `null` (see Required upstream edits).
  - A `close` gate failure leaves `run.json` byte-identical.
  - `install --shim-dir` over a foreign file → exit 1, file untouched.
  - `install` without the flag → JSON output keys unchanged.
- **TC-07:** the AC-9 parity matrix.
- **TC-08:** the AC-10 scenarios (a)–(f).
- **TC-09:** the `dispatchFor` table for the four harnesses, with and without effort.
- **TC-10:** `review start` diversity — the same model as a done `code-agent` → `E_MODEL_DIVERSITY`; the same model as a done `test-agent` → allowed.

## NFR & Performance Budget

- **Expected Data Scale:** ≤ 20 tasks, ≤ 2,000 changed paths per plan, ≤ 1 MB per hashed file read.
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
