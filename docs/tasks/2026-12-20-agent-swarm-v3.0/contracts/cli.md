# Contract: `d3n-swarm` CLI

Entry: `scripts/swarm.mjs`. The installer writes a shim `d3n-swarm` → `node <bundle>/scripts/swarm.mjs "$@"` (POSIX script plus a `.cmd` on Windows). It refuses to overwrite a `d3n-swarm` it did not write (ADR-0008).

## Common

- `--json` on every command prints exactly one JSON object to stdout.
  - On success: `{ "ok": true, ...result }`.
  - On failure: `{ "ok": false, "code": "E_…", "rule": "R-…" | null, "message": "…", "details": {…} }`.
- Error **codes** are frozen. Human `message` text is free-form (REFACTOR-NOTES A.11); tests assert codes only.
- Exit codes:

  | Exit | Meaning |
  |---|---|
  | `0` | ok |
  | `1` | internal error (unexpected exception; `E_INTERNAL`) |
  | `2` | refused by a rule |
  | `64` | usage error |
  | `73` | lock busy (`LOCK_BUSY_EXIT`) |

- Codes not tied to a rule (`rule: null`): `E_USAGE` (exit 64), `E_LOCK_BUSY` (exit 73), `E_STALE_REV` (exit 2, re-read and retry), `E_NO_RUN` (exit 2, the command needs a current run), `E_NO_REPO` (exit 2, cwd is not inside a git repo), `E_MODELS_INVALID` (exit 2, bundle `models.json` fails its schema), `E_SHIM_FOREIGN` (exit 2, a `d3n-swarm` the installer did not write already exists), `E_INTERNAL` (exit 1, a non-`SwarmError` exception; printed under `--json`, otherwise the stack goes to stderr).
- Mutating agent commands require `--token <t>` (R-025).
  - Missing or wrong token → `E_NOT_OWNER`.
  - The token is printed once by `start`, `resume` and `takeover`. Only its sha256 is stored.
- Human commands (R-012) need stdin and stdout to be a TTY, plus the typed plan id. While PAUSED, every agent-mutating command exits 2 with `E_PAUSED` (R-035).
  - Otherwise → `E_HUMAN_REQUIRED`.
  - They take no token.
- Every command resolves paths through `resolveRun(cwd)` and never uses a literal `.swarm/…` path.
- Every git spawn goes through the hardened `git()` helper (INV-03).

## Commands

| Command | Who | Effect | Refusals (code) | Plan |
|---|---|---|---|---|
| `start <planDir> --as <harness>` | orchestrator | Creates `current/` with `run.json`, `plan.snapshot.json` and the role dirs. Sets base = HEAD. Prints `{runId, token}`. | `E_RUN_EXISTS`, `E_BAD_BASE`, `E_PLAN_INVALID`, `E_BUNDLE_WRITE` (bundle inside repo), `E_DEPS_OPEN` (P3) | P1 |
| `status [--json]` | anyone | Reads state: status, owner harness, tasks, reviews, staleness. On a corrupt `run.json` it prints `{ok:true, corrupt:true, error}` and exits 0. | — | P1 |
| `resume --as <harness>` | orchestrator (ACTIVE) / human TTY (PAUSED) | ACTIVE: rebinds after a session death, rotates the token, lists `running` tasks. PAUSED → ACTIVE is human-only; if HEAD ≠ base it offers `base=HEAD` (logged as `rebasedFrom`, clears reviews). | `E_TAKEOVER_REQUIRED`, `E_HUMAN_REQUIRED`, `E_STATE_CORRUPT` | P1 |
| `pause` | human (TTY) | ACTIVE → PAUSED. Tasks freeze and the root session gets idle permissions, except `current/` and the bundle stay protected. | `E_HUMAN_REQUIRED` | P1 |
| `takeover --as <harness>` | human (TTY) | Sets the owner harness and rotates the token. | `E_HUMAN_REQUIRED` | P1 |
| `abort` | human (TTY) | Renames `current/` to `archive/<specId>/<runId>/` with `outcome: aborted`. On a corrupt `run.json` it renames to `archive/_corrupt/<UTC-ts>/`, leaving the file untouched. | `E_HUMAN_REQUIRED`, `E_ARCHIVE_FAILED` | P1 |
| `review start <kind> --model <m> --token` | orchestrator | Snapshots `{planFp, contentFp, model}` into `reviews[kind]` and resets `current/reviews/<kind>.md`. | `E_PLAN_CHANGED`, `E_MODEL_NOT_ALLOWED`, `E_MODEL_DIVERSITY`, `E_PAUSED` | P2 |
| `close --token` | orchestrator | Gate: R-008, R-005, R-011, R-032, R-020, then R-001/R-003 (P4). Writes `plans/<id>/handover.md` (first line `Outcome: closed`) and archives. `--json` failure `details.failures[]` = `[{code, rule, reason?, paths?}]`, all failures listed. | listed rule codes | P2 (P1 ships close without the review gate, tested only) |
| `task start <id> --model <m> --token` | orchestrator | pending/failed → running (or re-dispatch of a `running` task listed by `resume`, no attempt counted). Records `{model, effort}`. | `E_DEPS_OPEN`, `E_MODEL_NOT_ALLOWED`, `E_BAD_TASK_STATE`, `E_ATTEMPTS_EXHAUSTED`, `E_PAUSED`, `E_PLAN_CHANGED`, `E_RED_REQUIRED` (P4) | P2 |
| `task done <id> --token` | orchestrator | Post-hoc diff gate (R-020, R-011); records `files{path: sha256}`. running → done. P4 adds R-001. | `E_OUT_OF_SCOPE`, `E_HEAD_MOVED`, `E_BAD_TASK_STATE`, `E_NO_EVIDENCE` (P4) | P2 |
| `task fail <id> --exit quota\|model-unavailable\|error --token` | orchestrator | running → failed, or blocked when `attempts` reaches 2. `error` counts toward `attempts`; the other exits count toward `quotaRetries`. | `E_BAD_TASK_STATE` | P2 |
| `plan amend --reason <text> [--reset-task <id>]… --token` | orchestrator; human TTY (no token) if acs/invariants/reviews/verify/models/contract hashes changed | Re-snapshots plan + contract hashes, re-copies globs/requiredReviews/verifyCmd, appends to `amendments[]`, clears `reviews`. `--reset-task` returns a blocked task to pending, attempts 0. Exempt from `E_PLAN_CHANGED`. | `E_AMEND_NEEDS_HUMAN`, `E_PLAN_INVALID` | P2 |
| `plan check <planDir>` / `spec check <specDir>` | anyone | Schema and cross-plan validation. Reports every cycle, duplicate and overlap. | `E_PLAN_INVALID`, `E_TEST_GLOB_IN_BUILDER` | P3 |
| `spec status <specDir>` | anyone | Derived status per plan (see `spec.schema.json` `x-derivedStatus`) plus computed waves. | — | P3 |
| `verify [--red] --token` | orchestrator | Runs `run.verifyCmd` with no shell and records `{mode, exit, ok, timedOut, contentFp}`. `--red` runs each added/modified test file alone via `config.verify.testFile` in a temp worktree at base. | `E_VACUOUS_TEST`, `E_AC_UNTESTED`, `E_PLAN_CHANGED`, `E_PAUSED` | P4 |
| `task brief <id>` | anyone | Renders the task's globs, ACs, contract paths and red tests to turn green. | — | P4 |

**Workers never run the CLI.** agy workers have no shell. A worker writes `current/tasks/<id>/exit.md`, then the orchestrator calls `task done` / `task fail`.
