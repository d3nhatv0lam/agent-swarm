# Design: agent-swarm v3.0

> Status: APPROVED rev 2 (2026-12-20; Carbon review applied, see `review-carbon.md`). Produced by `brainstorm` (step D, 2026-12-20).
> Companion files:
> - `spec.md`: goals and EARS ACs per plan.
> - `decisions/`: ADR-0001…0020.
> - `contracts/`: JSON Schemas, `cli.md`, `constitution.json`.
> - `rule-sweep.md`: the agy audit of v2.2 prose rules.
> - `PLAN-DRAFT.md`: the agreed input. This design supersedes it where they differ.

## Context

v2.2 keeps run state in 3–6 hand-edited markdown files, and only two transitions (ACTIVE, CLOSED) are enforced in code. This causes:
- no abort path, and quota death is not "paused";
- torn reads that fail open;
- swappable Source Plan and self-granted pause;
- about 19 manual steps per plan boundary;
- about 234 lines of prose rules restated across 17 prompt files.

Background: PLAN-DRAFT §1 and `REFACTOR-NOTES.md` A–G. v3 is a breaking redesign (ADR-0001).

## Goals & Non-Goals

See `spec.md` §Goals and §Non-Goals. In short:
- one CLI-owned `run.json`;
- directory = write permission, plus a post-hoc diff gate;
- plan-bound reviews and CLI-run test evidence;
- cheap builders against red-first tests;
- 30 coded rules (`contracts/constitution.json`).

Not in scope: parallel plans (seams only), journal, lease, auto-fallback, migration.

## Architecture

### Modules (zero dependencies, Node ≥ 22)

| Module | Owns | Notes |
|---|---|---|
| `scripts/swarm.mjs` | CLI dispatch, `--json`, exit codes | Thin; one function per command in `scripts/lib/cmd/*.mjs` |
| `scripts/lib/run.mjs` | `resolveRun(cwd)` → `{repoRoot, swarmDir, currentDir, archiveDir, runFile}`; `readRun` / `writeRun` (schema check, `rev` CAS, tmp+rename) | **Only** module that knows the `.swarm` layout (INV-01) |
| `scripts/lib/lock.mjs` | Token-checked lock file (`O_EXCL`, holder token; reclaimed only when the holder pid is dead on the same host, C-05) | Replaces the `run-locked` internals; `LOCK_BUSY_EXIT = 73` kept |
| `scripts/lib/git.mjs` | Hardened `git()` (INV-03); `head`, `isClean`, `changedPaths(base)` (`--no-renames`, plus untracked), `listFiles()` (`ls-files -co --exclude-standard -z`). `contentFp` is hashed in-process from `listFiles()` (no `git add`, so no clean filters run), excluding swarmDir and the spec folder (fixes A.2) | Only module that spawns git |
| `scripts/lib/schema.mjs` | ~200-line validator for the JSON Schema subset our contracts use: type (incl. union), enum, const, pattern, required, properties, patternProperties, additionalProperties (bool or schema), items, contains, anyOf, min/maxItems, minimum, minLength, `$ref` to `$defs` and to sibling files by `$id` = file name | Tested against every contract example |
| `scripts/lib/perm.mjs` | `allowedWrite(run, role, path)`, `attribute(run, paths)` | Pure; shared by the hook and the `done`/`close` gate |
| `scripts/lib/gate.mjs` | Close gate: R-005, R-011, R-032, then R-020 (P2), then R-001/R-003 (P4) | Returns `{ok, failures[{code, rule, details}]}` |
| `scripts/hook-*.mjs` + `lib/run-hook.mjs` | Host payload → `{role, path or command}` → `perm` + v2.2 shell guards | Reads `run.json` + hook-managed `current/sessions.json`. Role resolution: agentType → sessions.json (agy `PostToolUse(invoke_subagent)`) → `SWARM_ROLE` (CLI workers) → owner-harness root = orchestrator → else read-only (R-026) |
| `contracts/constitution.json` → bundle `constitution.json` | Rule catalog | `sync-adapters` exports it (P6) |

### Runtime layout (per worktree, gitignored)

```
.swarm/config.json
.swarm/current/            exists ⇔ run ACTIVE|PAUSED
  run.json                 CLI only
  sessions.json            hook only (agy child conversation → role)
  plan.snapshot.json       CLI only (amend diff, R-006)
  orchestrator/            orchestrator: notes.md, briefs
  tasks/<task-id>/         workers of that task's role: exit.md, artifacts/
  reviews/<kind>.md        matching reviewer only
  scratch/<kind>/          matching reviewer only (repro scripts, P5-AC3)
.swarm/archive/<spec>/<runId>/   renamed current/ + outcome
.swarm/cmd/<name>.sh             orchestrator-written one-line human command scripts (P6-AC2)
```

### Committed spec layout

The spec layout follows ADR-0002. P1 and P2 used v2.2's `docs/tasks/` format; the ADR-0017 cutover after P2 moved this spec to `docs/specs/` and wrote `spec.json` and the P1/P2 `plans/<id>/handover.md` files. P6 moves only the legacy `docs/plans/` and `pilot-task/` folders.

### Run state machine

```
(idle) --start--> ACTIVE --pause(human)--> PAUSED --resume(human; optional base=HEAD)--> ACTIVE
ACTIVE|PAUSED --abort(human)--> archive(aborted)
ACTIVE --close(gate ok)--> archive(closed) + plans/<id>/handover.md
session death: no transition; current/ persists → resume (same harness) | takeover (human, other harness)
task: pending --start--> running --done--> done
      running --fail(error)--> failed (attempts+1; ≥2 → blocked)
      running --fail(quota|model-unavailable)--> failed (quotaRetries+1)
      failed --start(next model)--> running
      blocked --plan amend --reset-task (orchestrator)--> pending
      running --start (after resume, no attempt counted)--> running
```

### Write permissions (Principle 2, ADR-0006)

**Orchestrator:**
- the spec folder;
- `current/orchestrator/**`.

**Worker of role R:**
- `current/tasks/<t>/**` for each running task t of role R;
- the union of globs of those tasks.

**Reviewer of kind K** (spec-reviewer→spec, quality-reviewer→quality, ui-agent→ui, security-agent→security):
- `current/reviews/K.md`;
- `current/scratch/K/**`.

**Nobody (agents), through file tools or shell, idle, ACTIVE or PAUSED (R-021, R-022):**
- `run.json`, `sessions.json`, `config.json`, `plan.snapshot.json`;
- `archive/**`;
- the bundle, host hook configs, self-update/install scripts.

`git diff` cannot see gitignored `.swarm/**` or outside-repo paths, so these are hook-only rules. `verify` reads its test command from `run.verifyCmd` (snapshotted), never from `config.json`. Only `config.verify.testFile`, `config.verify.timeoutSec` and `config.testGlobs` are read at command time (contracts.md INV-02 exceptions); `config.json` is agent-unwritable (R-021).

**Enforcement:**
- The hook gives fast denies.
- `task done` and `close` attribute `git diff` and catch everything the hook could not see inside the repo: agy workers, Generic mode and shell writes. A path is a stray if it matches no running/done task, role dir or the spec folder, matches a *pending* task, or changes a file a *done* task recorded.

### Invariants (frozen for P1–P6)

- **INV-01:** No `.swarm/` literal outside `lib/run.mjs`. A test greps for it.
- **INV-02:** `run.json` is self-contained per run. Hooks need nothing else to decide, except the agent-unwritable inputs listed in contracts.md INV-02.
- **INV-03:** Every git spawn goes through `lib/git.mjs` with:
  - `-c core.fsmonitor=false`
  - `-c core.hooksPath=<os null device>`
  - `GIT_CONFIG_NOSYSTEM=1`
  - plus `--no-textconv --no-ext-diff` on `diff`/`log`/`show` only (other subcommands reject them)
  - no `git add`, `checkout` or `stash` on the user's worktree (filters never run)

  Fixes G.1.
- **INV-04:** Error codes are frozen; messages are free text.
- **INV-05:** Concrete model names appear only in `models.json` (old INV-08). Exempt: this spec's design records (`contracts/*.schema.json` examples, ADRs, `rule-sweep.md`).
- **INV-06:** Every file read has a size cap of 1 MB (B.9). Glob matching must be linear: no backtracking regex built from globs. Not yet true: `scripts/lib/glob.mjs` compiles globs to a regex that can backtrack; fixed by P6 (B.9, P6-AC4).

### Constitution (ADR-0011)

`contracts/constitution.json` holds 30 rules: FG 9, IRR 4, PRIV 7, CORR 7, STUCK 3 (R-009 added by ADR-0019). Each has a unique code and an owning plan.

Reconciliation with the 36 sweep rows:

**v2.2 mechanism replaced by v3 state or CLI** (the class is covered by the R-rule shown):
- row 5 (hook-sessions): R-021
- row 11 (activation gate): R-033/R-034
- row 16 (run-locked): verify is single-flight inside the CLI
- row 18: worktree escape hatch removed; the parallel-later model covers it
- row 23 (close gate): R-005
- row 24 (pivot): R-032 + `amend`
- row 25 (CHECKPOINT): R-042
- row 26 (symlinks): `run.mjs` and archive use `lstat` checks

**Covered by R-010 (shell guard kept):**
- row 9 (dependency installs): `--no-save` and gitignored installs are invisible to the diff gate, so the v2.2 install guard stays

**Kept as rules:**
- rows 1, 2, 3, 4, 6, 7, 8, 12, 19

**Reviewer judgment, not a rule:**
- rows 13, 14, 15, 17, 20, 21, 22, 27
- row 20: Exit-Record evidence is replaced by CLI evidence

**Deleted:**
- rows 28–36

## NFR & Data Scale

**Expected data scale:**
- ≤ 15 ACs and ≤ 20 tasks per plan;
- ≤ 20 plans per spec;
- `run.json` ≤ 64 KB;
- diffs up to about 2,000 changed paths.

**Performance budget:**
- Hook decision ≤ 150 ms p95, including Node startup, over 50 spawned runs; asserted on Linux only. Today's hook reads 4–6 files; v3 reads one.
- Non-`verify` CLI commands ≤ 500 ms p95 with ≤ 5 git spawns each (G.5 had about 16).
- `attribute()` is O(paths × tasks) with precompiled globs.

**Verification layer:**
- integration: `node:test` spawns the real CLI and hook against temp git repos;
- unit: `schema`, `perm`, `lock`;
- timing: an integration test with a p95 assertion. Gated to Linux CI so it does not flake on Windows.

## Edge-Case Review (6 Dimensions)

### Functional / Failure
- **Crash mid-write:** tmp+rename means a reader sees either the old or the new `run.json`, never a torn one.
- **Stale `rev`:** the write is refused, and the caller re-reads.
- **Corrupt `run.json`:** fails closed (`E_STATE_CORRUPT`), but `status` and `abort` still work (R-041).
- **Crash during archive rename:** `current/` is still present; the rename is atomic on one filesystem. A cross-device archive is refused (`E_ARCHIVE_FAILED`), never copied and deleted.
- **Worker dies mid-edit:** the task stays `running`; on `resume` the orchestrator re-checks, then calls `done` or `fail`.
- **Lock holder dies:** a dead pid on the same host is reclaimed (C-05); otherwise `E_LOCK_BUSY`. The human `abort` path is always available.

### Data Scale / NFR
See above. Paths are not paginated. `status --json` lists all tasks (≤ 20).

### Architecture
- Seams: `resolveRun`, `git()`, `perm`, `gate`.
- The v2.2 shell guards are carried unchanged through P1–P4 (ADR-0013), and P5 replaces them with a thin hook (ADR-0020).
- Parallel-later needs no interface change (PLAN-DRAFT §9).
- Plan order is P1 → P2 → P3 → P4 → P5 → P5b → P6. Self-update and install run after every plan close and commit (ADR-0013 amendment).

### Security
**Trust boundaries:**
- Agent tool calls go through the hook.
- Agent shell goes through the hook and the post-hoc gate.
- The repo's git config is untrusted (INV-03).
- `plan.json` and `spec.json` are author-controlled but are schema-validated, size-capped, and globs are compiled linearly.

**Paths:**
- Resolved with `realpath` and checked for containment.
- `lstat` refuses symlinks under `current/`.

**Other controls:**
- Tokens: only the sha256 is stored, and comparison is constant-time.
- Human gate: TTY (ADR-0004). The threat model is a fallible, not a malicious, agent; documented.
- No new dependencies.

### UI / UX
N/A for a GUI. CLI UX:
- every command has `--json`;
- human output is one line per fact;
- every refusal prints the code, the rule id and the exact fix command, e.g. `E_PLAN_CHANGED (R-032): run d3n-swarm plan amend --reason …`.

### Verification Layer
- Each AC has an integration test that spawns the real binary against a temp repo.
- Failure scenarios (P1-AC9, P2-AC10) are written red-first.
- The parity suite (P2-AC9) runs before the first self-update.
- No mocked git.

## ADRs

| ADR | Decision |
|---|---|
| 0001 | Run state in JSON, CLI-only, breaking change |
| 0002 | Spec ⊃ Plan ⊃ Task, Spec Kit/Kiro/KEP-aligned layout (verified 2026-12-20) |
| 0003 | Owner = harness + rotating token; `resume` same harness, `takeover` human |
| 0004 | Human-only commands via TTY + typed plan id |
| 0005 | PAUSED = human-granted side-task mode |
| 0006 | Role-union hook + post-hoc diff attribution |
| 0007 | Verdict bound by CLI snapshot; only the `Verdict:` line parsed |
| 0008 | CLI `d3n-swarm`; personal prefix `d3n-` |
| 0009 | Drop fast-executor |
| 0010 | Plan amend split by risk |
| 0011 | Constitution = coded rules only |
| 0012 | Weights + model lists; reactive quota; `agy usage` advisory |
| 0013 | Enforcement parity before the P2 self-update; amended: self-update + install after every plan close |
| 0014 | Plan status derived from the committed handover |
| 0015 | No commits during a run |
| 0016 | Neon first (orchestrator + builders); Carbon only for heavy retry/fallback; Claude does reviews |
| 0017 | Cutover after P2: self-update, move to `docs/specs/`, write spec.json + P1/P2 handover stubs |
| 0018 | Agent publish protection: the hook asks the human in swarm repos; per-repo option `config.publish` `pr-only` / `allow` |
| 0019 | Lessons at close are a coded rule (R-009, `E_NO_LESSONS`), draft-handover-first |
| 0020 | The hook stops plain dangerous commands from a fixed list; state checks catch the rest |

## Out of Scope

- Parallel plans: worktree per plan, `d3n-swarm merge`, admission overlap check (PLAN-DRAFT §9; seams only).
- Mutation testing for test intent.
- Parsing `agy usage`.
- Remote PR or merge-queue integration.
