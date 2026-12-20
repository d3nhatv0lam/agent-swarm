# Frozen Contracts & Invariant Registry — agent-swarm v3.0

> The machine contracts live in `contracts/` and are frozen by this registry. A plan may change an entry only through the Decision-Change (`[pivot]`) protocol: impact brief → conflict check → `Supersedes:` note → re-run the plan check (`check-plan.mjs` until P3 deletes it, then `d3n-swarm plan check`). Design rationale: `design.md`, `decisions/`.

## Invariants

- **INV-01** — v3 modules (`scripts/swarm.mjs`, `scripts/lib/cmd/**`, `scripts/lib/{run,lock,git,schema,human,guard-v3}.mjs`) contain no `.swarm` path literal outside `scripts/lib/run.mjs`; runtime paths come from `resolveRun(cwd)`.
- **INV-02** — `run.json` is self-contained: the v3 hook guard and every CLI command decide from `run.json` (+ hook-managed `sessions.json`), never from `plan.json` or `config.json` at decision time. Exceptions read at command or hook-decision time: the bundle `models.json`, the bundle `agents/*.md` (role names), and these `config.json` keys: `uiGlobs` (P2, `close`), `testGlobs` (P3, `plan check`/`spec check`/`start`/`task done`/`close`; P4 `verify`), `verify.testFile` and `verify.timeoutSec` (P4 `verify`), `publish` and `defaultBranch` (P5, hook; `memoryDirs` is unused since ADR-0020). Agents cannot write any of them (R-021/R-022).
- **INV-03** — v3 modules spawn git only through `scripts/lib/git.mjs`.
  - Every spawn gets `-c core.fsmonitor=false`, `-c core.hooksPath=<null device>` and env `GIT_CONFIG_NOSYSTEM=1`.
  - `diff`/`log`/`show` spawns also get `--no-textconv --no-ext-diff`.
  - No `git add`, `checkout` or `stash` on the user's worktree.
- **INV-04** — Error codes in `contracts/constitution.json` and `contracts/cli.md` are frozen; human messages are free text; tests assert codes, exit codes and JSON keys only.
- **INV-05** — Concrete model names appear only in `models.json` (exempt: this task folder's design records).
- **INV-06** — Every file the v3 modules read is capped at 1 MB (`E_STATE_CORRUPT` / `E_PLAN_INVALID` beyond). Glob matching uses `scripts/lib/glob.mjs`. Its "linear" claim is not yet true (it compiles a regex that can backtrack); P6 replaces it with a linear matcher (B.9, P6-AC4).
- **INV-07** — Zero new dependencies; Node ≥ 22; `npm test` stays green on Linux after every plan; existing tests are append-only unless a plan lists an allowed edit.

## Contracts

### C-01 — JSON Schemas
- `contracts/{run,plan,spec,models,config}.schema.json` are frozen.
- P1 copies them, plus `contracts/constitution.json`, byte-identically to the bundle at `scripts/schemas/`. The path was pivoted from `schemas/` by plan-audit P1 rev 2, because packaging tests pin `BUNDLE_ITEMS`. A test asserts that the two copies are equal.

### C-02 — CLI surface and error codes
- `contracts/cli.md` defines commands, flags, exit codes (`0` / `2` / `64` / `73`) and the `--json` envelope `{ok, code, rule, message, details}`.
- `contracts/constitution.json` defines the `R-xxx` → code mapping.

### C-03 — Fingerprints
**`planFp`:**
- Formula: `"sha256:" + sha256( LF(plan.json) + "\0" + LF(plan.md) + Σ_sorted("\0" + contractPath + "\0" + LF(content)) )`.
- `LF` converts CRLF to LF.

**`contentFp`:**
- Formula: `"sha256:" + sha256( Σ_sorted(path + "\0" + sha256hex(bytes) + "\n") )`.
- `path` ranges over `git ls-files -co --exclude-standard -z` output.
- Excluded: paths under the swarm dir and under the run's spec folder.

### C-04 — Runtime layout (resolved only by `resolveRun`)
**`resolveRun(cwd)` returns** `{repoRoot, swarmDir, currentDir, archiveDir, runFile, sessionsFile, lockFile, configFile}`.

- `repoRoot`: the git toplevel of `cwd`.
- `swarmDir`: `<repoRoot>/.swarm`.
- `currentDir`: `<swarmDir>/current`.
- `runFile`: `<currentDir>/run.json`.
- `sessionsFile`: `<currentDir>/sessions.json`.
- `lockFile`: `<currentDir>/run.lock`.
- `configFile`: `<swarmDir>/config.json`.
- `archiveDir`: `<swarmDir>/archive`.
- `cmdDir`: `<swarmDir>/cmd` (added by P6-AC2; orchestrator-written human command scripts).

**Created by `start` inside `currentDir`:**
- `run.json`
- `plan.snapshot.json`
- `orchestrator/`
- `tasks/`
- `reviews/`
- `scratch/`

### C-05 — Lock
**Lock file:** `run.lock`, created with `O_EXCL`. Content: `{pid, host, token, at}`.

**`withRunLock(paths, fn)`:**
- On busy it fails with `E_LOCK_BUSY` and exit `73`.
- It reclaims the lock **only** when `host` equals the current host and `pid` is not alive (reuse `isPidAlive`, from `scripts/run-locked.mjs` until P6 moves it into `scripts/lib/lock.mjs`).
- It releases only if the token in the file still matches.

**`writeRun(paths, next, expectedRev)`:**
- Runs under the lock.
- Re-reads `run.json` and refuses `E_STATE_CORRUPT` on a parse or schema error.
- Refuses `E_STALE_REV` if `rev` ≠ `expectedRev`.
- Otherwise writes `rev = expectedRev + 1` via tmp file in the same dir, fsync, then rename.
