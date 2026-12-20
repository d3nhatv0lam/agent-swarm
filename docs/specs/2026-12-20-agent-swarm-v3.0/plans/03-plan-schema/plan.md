# Plan: v3.0 Plan 03 — Plan Schema, Spec Status, Deps and Lessons Gates

> Status: DRAFT rev 2 (2026-12-20, after the ADR-0017 cutover). Rev 1 was drafted at `fb9c86f` before the P2 code existed. Rev 2 re-pins every P2 citation to the committed P2 code (`0e20435`), applies the cutover decisions (R-004 softened; P3/P5 file-disjoint split; R-009 lessons gate) and folds in the P2 deferred findings. Not yet [plan-audit]ed.
> Machine half: `plan.json`. Validate with `node <bundle>/scripts/lib/schema.mjs`-based schema validation until this plan lands, then `d3n-swarm plan check docs/specs/2026-12-20-agent-swarm-v3.0/plans/03-plan-schema --json`.
>
> Read first:
> - `../../spec.md` §P3 (rev 3), `../../design.md`, `../../contracts.md` (INV-02 exception list), `../../contracts/{plan,spec,config}.schema.json`, `../../contracts/{cli.md,constitution.json}`
> - ADR-0011, ADR-0013 (amendment), ADR-0014, ADR-0017, ADR-0019
> - the committed P1 (`cfb9fff`) and P2 (`0e20435`) code; signatures in Contracts §1
> - `../01-core-state/handover.md` and `../02-permissions-tasks/handover.md` (Deferred findings → §7)
> - `docs/LESSONS.md`
>
> Runs on the bundle installed by the post-P2 self-update (the v3 core without this plan's gates). Routing: ADR-0016.
> Spec edits this plan needs (R-009, cli.md rows, P3-AC8, ADR-0019, softened R-004, INV-02) landed with the cutover commit, before `start`, because they are in planFp.

## Plan Metadata
- Spec-Folder: `docs/specs/2026-12-20-agent-swarm-v3.0`
- Depends-On: `02-permissions-tasks`
- Group: `p3-p5` (file-disjoint with `05-shell-matcher`; recommended order P3 → P5, see Contracts §8)
- Inherited-Invariants: INV-01 … INV-07

## Objective
Give v3 its plan-level referee:
- `plan check` / `spec check` (schemas plus cross-checks);
- `spec status` (derived status plus waves);
- a `start` that refuses open deps and test-shaped builder globs;
- a diff gate that never lets a builder own a test path (softened R-004);
- a `close` that refuses without recorded lessons (R-009).

Also rewrite plan-intake for `plan.json` + `plan.md`, delete the v2.2 `check-plan`/`check-task`/`check-close` scripts, and fix the P1/P2 findings deferred to P3.

User-visible outcome: one command tells which plans are READY/BLOCKED/CLOSED and in which wave. A plan that cycles, overlaps, gives builders a test glob, or skips lessons cannot start or close.

## Acceptance Criteria
- [ ] AC-1 (P3-AC1; R-033) — **`plan check <planDir> [--json]`** = `checkPlan` (Contracts §2). Each error is a separate entry. Kinds:
  - `schema` `{file, path, message}`
  - `missing` `{file}` (plan.json / plan.md)
  - `plan-id` (id ≠ dir basename)
  - `duplicate` `{of: "task"|"ac", id}`
  - `unknown-dep` `{from, dep}`
  - `unknown-ac` `{task, ac}`
  - `cycle` `{ids}`: one entry per strongly connected component with >1 node or a self-loop. `ids` is a witness cycle starting at the lexicographically smallest id, without repeating it. Fixes B.3.
  - `overlap` `{a: {task, glob}, b: {task, glob}}`: one entry per intersecting glob pair across different tasks (`globsIntersect`).
  - `test-glob` `{task, glob, testGlob}` (AC-2).
  - `contract` `{path, message}`: missing, absolute, or realpath outside the spec dir.
  - `glob-too-long` `{task, glob}`: more than 256 chars.

  Errors are sorted by kind (in the order above), then by ids. **Exit:** 0 with no errors; else exit 2 with `E_PLAN_INVALID`, or `E_TEST_GLOB_IN_BUILDER` when the only errors are `test-glob`.

  **`spec check <specDir> [--json]`:**
  - checks spec.json against the schema (`missing`/`schema`), duplicate plan ids, unknown plan deps, plan-dep cycles (SCC);
  - reports `overlap` pairs across plans that share a `group` (every task glob, test tasks included);
  - runs `checkPlan` on every plan that is not CLOSED. CLOSED plans are skipped: `closed: true`, no errors.
- [ ] AC-2 (P3-AC2; R-004, R-020; softened at the cutover)
  - **Builder** = any task whose role ≠ `test-agent`.
  - **Test-shaped glob:** builder glob G is test-shaped iff `matchesAny(G, testGlobs)` — the glob *text* read as a path matches a testGlob. `tests/**`, `tests/v3/*.mjs`, `src/a.test.js`, `**/*.spec.*` are test-shaped; `src/**`, `agents/*.md`, `**` are not. Each hit adds `{kind: "test-glob", task, glob: G, testGlob: T}` (first matching T).
  - **testGlobs source** (`loadTestGlobs`): `config.testGlobs` if `config.json` exists and is valid; key absent → `DEFAULT_TEST_GLOBS` (the schema default, read from the bundled `config.schema.json`, not duplicated); invalid config → `E_PLAN_INVALID` (`{kind: "schema", file: "config.json"}`).
  - **Attribution** (`perm.mjs` `attribute`, `perm.mjs:125`): a new pre-step before P2 rule 2 — for a changed path p with `matchesAny(p, testGlobs)`, only tasks with `role === "test-agent"` are candidate owners; builder globs are ignored for p. So `src/**` never owns `src/a.test.js`; with no test task owning it, p is an `unowned` stray (`E_OUT_OF_SCOPE`, R-020) at `task done` and `close`. `diffGate` (`guards.mjs:114`) loads `testGlobs` once per command and passes it in.
  - The hook (`allowedWrite`, `perm.mjs:71`) is unchanged: it may allow a builder to write a test path; the post-hoc gate catches it (documented residual, no hook-time config read).
- [ ] AC-3 (P3-AC3; R-033, R-004) — `start` order: P1 checks unchanged through validation (`start.mjs:337-348`, `E_PLAN_INVALID`), then:
  - 4a. the full `checkPlan` → `E_PLAN_INVALID` / `E_TEST_GLOB_IN_BUILDER` (`details.errors`);
  - 4b. if `<specDir>/spec.json` exists:
    - the plan must be listed in it (else `E_PLAN_INVALID` `{kind: "missing", file: "spec.json#plans"}`);
    - every spec dep must be `isClosed`, else `E_DEPS_OPEN` (`rule: null`, `details.open: [ids]`);
  - then P1 check 5 (`E_BUNDLE_WRITE`, `start.mjs:359`).

  **AC count:** 11–15 ACs → `warnings: [{kind: "ac-count", count}]` in plan-check output and in the `start` result. More than 15 fails through the schema's `maxItems`.
- [ ] AC-4 (P3-AC4; ADR-0014) — `spec status <specDir> [--json]` → `{ok: true, specId, plans: [{id, status, deps, wave}], waves: [[ids]], run}`. Per plan:
  - **CLOSED:** `isClosed`.
  - **ACTIVE/PAUSED:** `readRun` succeeds with `run.planId === id && run.specId === specId` (`run.status`).
  - **INVALID:** `checkPlan` errors, a spec cycle, an unknown dep, or a listed plan without `plan.json`.
  - **BLOCKED:** some dep is not CLOSED.
  - **READY:** otherwise.

  `run`: `null` with no run; `{planId, status}`; `{corrupt: true}` on `E_STATE_CORRUPT` (then no plan is ACTIVE).

  **Waves:** Kahn levels (0-based) over non-INVALID plans; INVALID plans get `wave: null`. Missing or invalid spec.json → `E_PLAN_INVALID` (cli.md row updated at the cutover).
- [ ] AC-5 (P3-AC5, narrowed) — `sync-adapters.mjs`:
  - roles come only from `loadAgents(<bundle>/agents)`: the hard-coded fallback role list (`sync-adapters.mjs:252-254`) is deleted; an empty roster lists no roles;
  - the check-plan rewrite in `renderSkill` (`:70-82`) is removed;
  - the Generic block commands (`:249`, `:251`) and the Generic note (`:436`) use `node <bundle>/scripts/swarm.mjs plan check <planDir> --json` and `… close --token <t>`;
  - the `roles.json` / `.hook-sessions.json` half of the spec AC is P5-AC6.
- [ ] AC-6 (P3-AC6) — `skills/plan-intake/SKILL.md` rewritten:
  - keeps the frontmatter `name: plan-intake` and the Loose-Skill Upgrade Bridge blockquote verbatim (`install.test.mjs:902`);
  - v3 layout `docs/specs/<spec>/plans/<NN-slug>/{plan.json, plan.md}`, plus the `spec.json` `plans[]` entry;
  - a single weight table (`task | role | weight | one-line reason`; defaults: tests/contracts heavy, core normal, mechanical/docs light) confirmed in one step;
  - size guard: ≤10 ACs preferred, 11–15 warn, >15 fail;
  - builder globs may use wildcards but must not be test-shaped (AC-2); test files belong to test-agent tasks;
  - loop on `node <bundle>/scripts/swarm.mjs plan check <planDir> --json` until exit 0;
  - every plan carries the closing-protocol line (Contracts §9) and the orchestrator keeps a draft `handover.md` with `## Pitfalls & Lessons` (R-009).
- [ ] AC-7 (P3-AC7, narrowed) — `scripts/check-plan.mjs`, `scripts/check-task.mjs` and `scripts/check-close.mjs` are deleted.
  - `scripts/resume.mjs`, `scripts/archive-run.mjs` and `policy-core.mjs`'s legacy parser imports (`policy-core.mjs:14,33,34`) are P5-AC6; deleting the orphaned `lib/{plan,review,state,lanes}.mjs` is P6-AC7.
  - Legacy tests are edited only as listed in Contracts §6.
- [ ] AC-8 (P3-AC8; R-009, ADR-0019) — `close` gate. After the P2 failure list (`close.mjs:73-170`), and after P4's R-001/R-003 when present, it appends `{code: "E_NO_LESSONS", rule: "R-009", reason}`. Reasons:
  - `NO_HANDOVER`: `<planDir>/handover.md` missing, a symlink (dangling included), not a regular file, or >1 MB;
  - `NO_SECTION`: no line `## Pitfalls & Lessons`;
  - `EMPTY_SECTION`: no non-blank line before the next `^## ` heading;
  - `NO_LESSONS_CHANGE`: `docs/LESSONS.md` ∉ the `changed` list `close` already gets from `diffGate` (`close.mjs:118`, no extra spawn), and no line matches `/^Lessons: none — \S.*$/m`.

  The P1/P2 pre-existing-handover refusal (`close.mjs:184-202`) narrows to "first line (CRLF-tolerant) is `Outcome: closed`" → `E_ARCHIVE_FAILED` `handover exists`; it is checked after the failure list, as today.

  **On success:** archive (`close.mjs:205`), then write `Outcome: closed\nRun: <runId>\nBase: <sha>\n\n` + the draft via tmp + rename in the plan dir (replacing the `wx` write at `close.mjs:220-229`). A write failure → `E_ARCHIVE_FAILED` `handover write failed`, draft untouched.

  **Ownership:** `docs/LESSONS.md` joins attribute rule 1 (orchestrator-owned: never a stray, never in a task's `files`) and `allowedWrite` for the orchestrator (`perm.mjs:82-96`). It is added to `excludeDirs` of every `contentFp` call (`review.mjs:92-93`, `close.mjs:155-159`); `git.mjs:36` `isExcluded` already matches exact files.
- [ ] AC-9 (deferred findings → P3)
  - **P1:** `checkSchemaKeywords` (`schema.mjs:299`) follows `$ref` file parts into `schemas[file]` with the same `visited` set, so an unsupported keyword in a sibling schema fails even under an absent optional property.
  - **P2:** `task start|done|fail` parse `--token` with `allowEmpty: ["--token"]` (`task.mjs:14`, `:32`, `:47`), so `--token ""` → `E_NOT_OWNER` (exit 2) like `review`/`close`/`amend`. `task fail` validates a missing id and a bad `--exit` at parse time (`E_USAGE`, before `resolveRun`), as `start`/`done` do; an unknown id stays after the token check.
  - **P2:** `status.mjs` drops its private `readContractPaths` (`status.mjs:22`) for `resolveContractPaths`, whose unused `_paths` parameter is removed (`guards.mjs:24`; callers `guards.mjs:60`, `close.mjs:104`).
  - **P2:** `plan amend` runs the full `checkPlan` on the new `plan.json` before writing (`amend.mjs:215` task merge) → `E_PLAN_INVALID` on a cycle, unknown dep or overlap; the plan files are read once and the same bytes feed validation and `planFp` (`amend.mjs:351` double-read window).
- [ ] AC-10 (NFR, dogfood)
  - On a 20-plan × 20-task × 5-glob spec, `plan check` and `spec status` ≤ 500 ms p95 with ≤ 1 git spawn (`resolveRun`).
  - The live `docs/specs/2026-12-20-agent-swarm-v3.0`: `spec status` reports 01 and 02 CLOSED and 03 ACTIVE during this run; `plan check plans/03-plan-schema` exits 0; `spec check` exits 0.
  - The full test suite passes 100% on Linux.

## Scope / Lanes
Phase 1A (spine):
- `scripts/lib/glob.mjs`, `scripts/lib/plancheck.mjs` (new), `scripts/lib/schema.mjs`, `scripts/lib/perm.mjs`, `scripts/lib/cmd/common.mjs` — code-agent (lane: spine)

Phase 1B:
- `scripts/lib/cmd/{check (new),start,close,review,task,status,guards,amend}.mjs`, `scripts/swarm.mjs` — code-agent (lane: cli)
- `scripts/check-plan.mjs`, `scripts/check-task.mjs`, `scripts/check-close.mjs` (deleted), `scripts/sync-adapters.mjs` — code-agent (lane: legacy)
- `skills/plan-intake/SKILL.md` — docs-agent (lane: skill)
- `tests/v3/p3/**`, `tests/v3/helpers.mjs`, `tests/v3/cli.test.mjs`, `tests/v3/tasks-reviews-amend.test.mjs` — test-agent (lane: tests-v3, red-first)
- the legacy test files of Contracts §6 and `tests/fixtures/skills/**` — test-agent (lane: tests-legacy, after legacy and skill)

## Contracts
1. **Frozen inputs:** contracts.md INV-01…07, C-01…C-05; cli.md; the schemas; constitution.json (R-009, softened R-004); the P1 spine (`cfb9fff`) and P2 code (`0e20435`). Signatures used, as committed:
   - `perm.mjs`: `ROLE_TO_REVIEW_KIND` (`:6`), `specDirOf(run)` (`:33`), `allowedWrite(run, role, absPath, {paths, specDir})` (`:71`), `attribute(run, changed, {specDir, hashOf})` → `{strays, byTask}` (`:125`; precedence table in P2 AC-3).
   - `cmd/guards.mjs`: `snapshotPlan` (`:10`), `resolveContractPaths(_paths, absPlanDir, snapshot, fs)` (`:24`), `loadActive(paths, token, {bundleRoot, fs, needToken, allowPaused})` → `{run, snapshot}` (`:40`), `assertPlanUnchanged` (`:57`), `hashOf` (`:85`), `diffGate(paths, run, {fs, gitOpts})` → `{changed, strays, byTask, hashFn}` (`:114`), `findTask` (`:127`).
   - `cmd/common.mjs`: `MAX_FILE_BYTES` (`:5`), `RULE_OF` (`:39`), `SwarmError` (`:67`), `fail` (`:77`), `parseFlags(args, {value, repeatable, bool, allowEmpty, maxPositionals})` (`:81`), `exitFor` (`:160`), `checkToken` (`:174`), `envelope` (`:186`), `readJsonCapped(fs, path)` (`:214`), `planDirAbs` (`:231`), `FIX_HINTS` (`:304`; `E_DEPS_OPEN` already present).
   - `cmd/close.mjs`: `run` (`:54`), failure list `:73-170`, handover guard `:184-202`, archive `:205`, handover write `:220-229`.
   - `swarm.mjs`: routers `runTask` (`:15`), `runReview` (`:29`), `runPlan` (`:43`, accepts only `amend`), `COMMANDS` (`:57`).
   - `git.mjs`: `git` (`:64`), `head` (`:107`), `changedPaths` (`:163`), `contentFp(repoRoot, {excludeDirs, spawn, fs})` (`:204`), `isExcluded` (`:36`).
   - every command is `async (args, ctx) => ({exitCode, result})`; `ctx.spawn` → `gitOpts`.

   **Supersedes:**
   - spec P3-AC2 wording (literal "can match") → softened R-004 (user decision at the cutover).
   - P3-AC5's `roles.json`/`.hook-sessions.json` half and P3-AC7's `resume.mjs`/`archive-run.mjs`/parser-import part → P5-AC6; orphan deletion → P6-AC7.
   - "Every distinct cycle" = one entry per cyclic SCC (enumerating all cycles is exponential).
   - `E_DEPS_OPEN` keeps `rule: null` (not in the constitution).
   - P1 AC-7 / P2 "pre-existing handover refuses" narrows to "first line `Outcome: closed`".
2. **Spine exports** (sync; throw `SwarmError`):
   - **`glob.mjs`:** `globsIntersect(a, b)` → boolean; exact under `globToRegExp` semantics (`glob.mjs:15-40`: `*` = `[^/]*`, `?` = `[^/]`, `**` = `.*`, `**/` at segment start = `(?:.*/)?`); an NFA product over an alphabet of {literal chars of a and b, `/`, OTHER}; case-insensitive on win32 like `globToRegExp`. Used for task-pair and cross-plan overlap only; test-shapedness uses `matchesAny` (AC-2).
   - **`plancheck.mjs`:**
     - `DEFAULT_TEST_GLOBS` (from the bundled schema default);
     - `loadTestGlobs(paths, {schemas, fs})`;
     - `isTestShaped(glob, testGlobs)` → the first matching testGlob or `null`;
     - `isClosed(specDir, planId, fs)`: lstat regular file, ≤1 MB, first line (CRLF-tolerant) `=== "Outcome: closed"`;
     - `checkPlan(planDir, {schemas, testGlobs, fs})` → `{planId, errors, warnings}`;
     - `checkSpec(specDir, opts)` → `{specId, errors, plans: [{id, closed, errors, warnings}]}`;
     - `specStatus(specDir, {...opts, run})` → the AC-4 object without `ok`;
     - `lessonsFailure(handoverText, changedPaths)` → reason or `null`.
   - **`perm.mjs`:** `attribute(run, changed, {specDir, hashOf, testGlobs = [], orchestratorFiles = ["docs/LESSONS.md"]})`; `allowedWrite` also allows the orchestrator `<repoRoot>/docs/LESSONS.md`.
   - **`schema.mjs`:** AC-9.
   - **`common.mjs`:** `FIX_HINTS` gains `E_TEST_GLOB_IN_BUILDER` and `E_NO_LESSONS`; `E_DEPS_OPEN`'s hint is generalized to tasks and plans.
3. **CLI** (`swarm.mjs`):
   - `runPlan` (`swarm.mjs:43`) gains `check` → `cmd/check.mjs planCheck`;
   - the new top-level `spec` → `check` | `status`;
   - all are read-only, take no token, and are not blocked by `E_PAUSED`.

   | Command | Success (`--json`) | Failure |
   |---|---|---|
   | `plan check` | `{ok: true, planId, warnings}` | envelope `details: {planId, errors, warnings}` |
   | `spec check` | `{ok: true, specId, plans}` | `details: {specId, errors, plans}` |
   | `spec status` | per AC-4 | `E_PLAN_INVALID` |
4. **`start`:** order per AC-3. **`close`:** per AC-8. **`task`/`amend`/`status`:** per AC-9. `review start` adds `docs/LESSONS.md` to `excludeDirs` only.
5. **Package:** no `BUNDLE_ITEMS` change (`scripts` dir). `scripts/schemas/*` already match the cutover contracts byte for byte (C-01); this plan does not touch them.
6. **Allowed existing-test edits.** Legacy files are pinned at `fb9c86f` (unchanged by P2); `tests/v3` files at `0e20435`.

   | File | Edit |
   |---|---|
   | `tests/check-task.test.mjs` | delete the file |
   | `tests/plan.test.mjs` | drop `:18`, `:21`; delete tests `:136`, `:157`, `:167`, `:217`, `:381`, `:462`, `:509`; in `:253`, `:335` remove only the check-plan CLI assertions; `:174`/`:189` assert `/swarm\.mjs plan check/` instead |
   | `tests/review.test.mjs` | drop `:20`; delete tests `:555`, `:616`, `:771` (legacy CLI/hook close and activation) |
   | `tests/review-v22.test.mjs` | drop `:19`; delete `:462`; in `:265` remove the CLI half |
   | `tests/release.test.mjs` | drop imports `:6-7` and the check-plan/check-task loop `:63-71` |
   | `tests/doc-contracts.test.mjs` | in TC-10 (`:153`) drop the check-plan loop `:168-195`; nothing else (the `activeContractRepo` rewrite is P6-AC7) |
   | `tests/pilot-bootstrap.test.mjs` | delete the file (pilot scripts become docs-only, P6-AC3; they drive the deleted `check-plan`) |
   | `tests/install.test.mjs` | `:387`, `:392`, `:589` assert `scripts/swarm.mjs`; `:919-926` exempt `node <bundle>/scripts/swarm.mjs` instead of check-plan |
   | `tests/sync-adapters.test.mjs` | fixture copy lists `:130`, `:311`, `:454-455`, `:674-675` → `scripts/swarm.mjs`; check-plan/check-close command assertions (`:182-200`, `:226`, `:233`, `:246`, `:376-393`, `:422`, `:433`, `:480-483`, `:510`, `:598-599`, `:613`, `:709`, `:716`, `:737`, `:751-752`) → swarm.mjs equivalents; agent-body `check-close` assertions unchanged |
   | `tests/fixtures/skills/plan-intake.expected.md` | regenerate |
   | `tests/v3/helpers.mjs` | `seedClosable` (`:258-313`) also writes `<planDir>/handover.md` = `## Pitfalls & Lessons\n- fixture\nLessons: none — fixture\n` after the reviews; no other change (softened R-004 keeps the `src/**` fixture valid) |
   | `tests/v3/cli.test.mjs` | `:678` expected list gains a trailing `"E_NO_LESSONS"`; `:692` writes `Outcome: closed\n` (still `E_ARCHIVE_FAILED` `handover exists`); `:721-724` accept the appended draft; `:803` and `:907` assert the draft's first line is not `Outcome: closed` instead of "no handover.md"; `:965-979` (dangling symlink) expects `E_NO_LESSONS` with `reason: "NO_HANDOVER"` in `details.failures` and `currentDir` intact |
   | `tests/v3/tasks-reviews-amend.test.mjs` | before the manual closes at `:385` and `:719`, write the same draft handover as `seedClosable` |

   No other existing test is edited.

   **Amendment (2026-12-20, during the run):**
   - **Known-red exception (user decision, [pivot] option A):** `tests/guardrails-v22.test.mjs:385` (TC-05) stays red when this plan closes, and it is the only test allowed to be red. It requires every bundle script named in the exported reviewer prompts to exist, and `agents/{spec,quality}-reviewer.md` still name the deleted `check-close.mjs` / `check-plan.mjs`. The test file and both prompts are in P5's globs, so P3 does not edit them; P5 exempts the deleted scripts in its `tests-legacy` task. The 100% green requirement of AC-7, AC-10 and INV-07 is therefore checked after `v3-p5` is merged into `v3`.
   - `tests/v3/cli.test.mjs:692`: the fixture is `Outcome: closed\n` plus a valid lessons section. With `Outcome: closed\n` alone, `E_NO_LESSONS` (failure list) would hide the `handover exists` refusal that the test targets.
   - `tests/v3/tasks-reviews-amend.test.mjs:719`: the draft handover is written right after `start`, because the earlier closes in that block assert exact failure lists.
   - Generic block (AC-5): the fingerprint step uses `swarm.mjs review start <kind> --model <m> --token <t>`, not `close`, which would end the run; the readiness step also names `swarm.mjs start`.
   - Ownership: `scripts/lib/plancheck.mjs` moved from `spine` (already done) to `cli` (running) to fix a spec-review finding: a `plan.json` holding the literal `null` passed `plan check`.
   - AC-3 step 4b (quality-review finding): when `spec.json` exists, `start` first validates it against `spec.schema.json` and refuses duplicate plan ids with `E_PLAN_INVALID` (same error entries as `spec check`), so malformed `deps` cannot skip `E_DEPS_OPEN`.
   - `isTestShaped` ignores a leading `./` in the builder glob; globs over 256 chars are reported as `glob-too-long` only. Without `--json`, failed `plan check` / `spec check` / `start` also print one line per error.
   - `tests/sync-adapters.test.mjs` gains one appended assertion: an empty agents roster lists no role (AC-5).
7. **Deferred findings folded in:** P1 handover `$ref` pre-scan → AC-9. P2 handover rows targeted at P3: `task.mjs:14,32,47,209` allowEmpty/order, `status.mjs:22` + `guards.mjs:24` resolver, `amend.mjs:215,351` deps/cycles + double read → AC-9; the `--token ""` → `E_USAGE` Minor from the P2 reviews → AC-9.
8. **P3/P5 disjointness.** P3 owns `scripts/lib/{glob,plancheck,schema,perm}.mjs`, `scripts/lib/cmd/**`, `scripts/swarm.mjs`, `scripts/check-*.mjs`, `scripts/sync-adapters.mjs`, `skills/plan-intake/**`, `tests/v3/p3/**`, the three `tests/v3` files above and the legacy test files above. P5 owns none of them (see its Contracts §8). `docs/LESSONS.md` is in no task glob of either plan. Recommended order P3 → P5: P5 then runs on the P3 bundle, where R-009 and orchestrator-owned `docs/LESSONS.md` already apply.
9. **Closing protocol (ADR-0019):** the close requires a handover with a non-empty `## Pitfalls & Lessons` section. This plan closes under the P2 bundle (no R-009 yet, and P2 `close` refuses a pre-existing handover): right after `close`, while idle, the orchestrator appends `## Pitfalls & Lessons` to the written handover and updates `docs/LESSONS.md`, before the human commit. Then Claude runs self-update + install (ADR-0013 amendment).

## Test Matrix
- **TC-01 (null/empty):** empty `tasks` → schema error; missing `plan.md` → `missing`; spec.json without plans → schema error; handover with an empty Lessons section → `EMPTY_SECTION`; no handover → `NO_HANDOVER`; `spec status` with no run → `run: null`; `task done t --token ""` → `E_NOT_OWNER`.
- **TC-02 (boundaries):**
  - 10 ACs no warning; 11 and 15 warn; 16 → `E_PLAN_INVALID`;
  - a 256-char glob ok, 257 → `glob-too-long`;
  - `globsIntersect`: `src/**`×`**/*.test.*` true; `src/*.js`×`**/*.test.*` true; `src/a.js`×`src/b.js` false; `tests/**`×`tests/v3/x.mjs` true; `a/**/b`×`a/b` true; `src/*`×`src/a/b` false;
  - test-shaped: `tests/**`, `src/a.test.js`, `**/*.spec.*` yes; `src/**`, `agents/*.md`, `**` no;
  - `Lessons: none — x` passes; `Lessons: none -- x` and `Lessons: none — ` fail.
- **TC-03 (concurrency / duplicate):** duplicate task id, AC id and plan id each listed once; two disjoint cycles plus one through a finished node → 2 SCC entries (B.3); two overlapping pairs → 2 `overlap` entries; two plans of one group sharing `tests/v3/**` → 1 cross-plan `overlap`; `close` twice → second `E_NO_RUN`.
- **TC-04 (scale):** 20-plan × 20-task × 5-glob synthetic spec, p95 ≤ 500 ms over 20 runs (Linux).
- **TC-05 (malformed / untrusted):** contract path `../x`, `/abs`, symlink outside the spec dir → `contract`; handover symlink (dangling too) or >1 MB → `NO_HANDOVER`; invalid `config.json` → `E_PLAN_INVALID`; a sibling schema with an unknown keyword under an absent optional `$ref` property → error (AC-9); `spec.json` listing a plan dir that does not exist → INVALID; `plan amend` with a new task dep cycle → `E_PLAN_INVALID`, `run.json` unchanged.
- **TC-06 (I/O / recovery):** corrupt `run.json` → `spec status` `run: {corrupt: true}`; handover write fails after archive → `E_ARCHIVE_FAILED` with the draft intact; `docs/LESSONS.md` edited after `review start` → reviews not STALE and no `E_OUT_OF_SCOPE`; `start` with dep 02 lacking `Outcome: closed` → `E_DEPS_OPEN` `open: ["02-…"]`, nothing created.
- **TC-07 (status precedence):** a plan both INVALID and with an open dep → INVALID; a CLOSED plan with an invalid plan.json → CLOSED; an ACTIVE run of plan X → ACTIVE; waves for a diamond DAG = `[[a],[b,c],[d]]`.
- **TC-08 (R-004):** code-agent `tests/**` → `E_TEST_GLOB_IN_BUILDER` from `plan check` and `start`; code-agent `src/**` → ok; a builder `src/**` running task writing `src/a.test.js` → `task done` `E_OUT_OF_SCOPE` (`unowned`); the same path owned by a test-agent `src/*.test.js` task → attributed to it.
- **TC-09 (close order):** a run with every gate failing lists `E_NO_LESSONS` last; a run with only lessons failing → top-level `E_NO_LESSONS`, `run.json` byte-identical.
- **TC-10 (seams/dogfood):** INV-01/INV-03 scans include the new modules; live spec folder per AC-10; `scripts/check-{plan,task,close}.mjs` absent.

## NFR & Performance Budget
- Expected Data Scale: ≤20 plans/spec, ≤20 tasks/plan, ≤15 ACs, globs ≤256 chars.
- Performance Budget: `plan check` / `spec check` / `spec status` ≤ 500 ms p95, ≤1 git spawn; `task done` and `close` stay ≤5 spawns (testGlobs and lessons reuse existing reads and `changedPaths`).
- Verification Layer: integration (spawned CLI against temp repos; TC-04 timing Linux-only), unit (`globsIntersect`, SCC, `isTestShaped`, `lessonsFailure`, `attribute`).

## Out of Scope
- P5: the hook matcher, `roles.json`/`.hook-sessions.json`, `resume.mjs`/`archive-run.mjs`, policy-core parser imports.
- P6: agent prompt/README/spec-doc references to the deleted scripts, orphan `lib/{plan,review,state,lanes}.mjs`, retiring `evaluate()`, brainstorm's `docs/tasks` layout.
- P4: `verify`, briefs.
- Hook-time test-path denial for builders (post-hoc gate only).
- **Closing protocol:** the close requires a handover with Pitfalls & Lessons (Contracts §9; R-009 enforces it from P3 on).

## Open Questions
None.
