Outcome: closed
Closed-Under: v2.2 tooling (pre-cutover, ADR-0017); plan.md is the v2.2-format plan.

# Handover: 2026-12-20-agent-swarm-v3.0 / 02-permissions-tasks (close)

## Summary

- **Task-Id:** `2026-12-20-agent-swarm-v3.0`
- **Plan-Id:** `02-permissions-tasks`
- **Branch / Base Commit:** `v3` @ `fb9c86f94fb31c80a7702038e3caa3cadd475b89` (Closed Commit: pending human commit)
- **Status:** `CLOSED` (`check-close.mjs --repo . --json` exit `0`, `spec: PASS` by Claude Opus, `quality: PASS` by Claude Sonnet, `npm test` 351/351 PASS, `Deployment: LOCKED — PENDING_USER_APPROVAL`)

## Completed (with proof)

- **Phase 1A (`p1fix` spine — `code-agent`, Gemini Neon Medium):**
  - `scripts/lib/cmd/common.mjs` — exported `readJsonCapped`, `planDirAbs` (D1 containment rejecting absolute/`\\`/`..`/outside-repo realpath/dangling symlinks with `E_STATE_CORRUPT`), shared `parseFlags`, `E_INTERNAL: null` in `RULE_OF`, and P2 `FIX_HINTS`.
  - `scripts/lib/cmd/status.mjs` — removed private `readJsonCapped`, enforced `planDirAbs` before any plan read (D1).
  - `scripts/lib/run.mjs` — `archiveRun({ corrupt: true })` `lstat`s `currentDir` first so symlinked `current/` is archived directly without reading/unlinking through it while real dirs re-check with `readRun` under `withRunLock` (D2); non-corrupt `archiveRun` prepares `ensureDirTracked` before writing `outcome` and rolls back `outcome` via CAS `writeRun` outside the lock on `renameSync` failure (D6).
  - `scripts/lib/lock.mjs` — `withRunLock(paths, fn, opts)` live-holder restore via `linkSync` with `EPERM`/`ENOTSUP`/`EXDEV` `wx` fallback, `EEXIST` handling, and `.stale.*` preservation + `details.stale` on unrecoverable restore failure (D3).
  - `scripts/lib/git.mjs` — exported `hashFileChunked(abs, fsImpl)` and skipped `ENOENT`/`ENOTDIR` on `openSync`/`lstatSync`/`readlinkSync` in `hashFileChunked` and `contentFp` (D5 + Phase 3 ENOTDIR fix).
  - `scripts/lib/cmd/owner.mjs` — idempotent PAUSED `pause` (no prompt, no write, `rev` unchanged) and PAUSED `resume --as <other>` -> `E_TAKEOVER_REQUIRED` before `requireHuman` (D7).
- **Phase 1A (`core` spine — `code-agent`, Gemini Neon Medium):**
  - `scripts/lib/perm.mjs` — `ROLE_TO_REVIEW_KIND`, `specDirOf`, `resolveV3Role` (AC-1 priority, whitespace-only `SWARM_ROLE` blocked from root fallback), `allowedWrite` (orchestrator/worker/reviewer rules, skipping `specDir === "."` and excluding `swarmDir`), and pre-compiled glob `attribute` (AC-3 6-rule precedence, sorted `{ strays, byTask }`).
  - `scripts/lib/models.mjs` — `loadModels` (`models.schema.json` + 1 MB cap -> `E_MODELS_INVALID`), `pickEntry`, `dispatchFor` (`agy`/`claude`/`codex`/`generic`, zero concrete model names per INV-05).
  - `scripts/lib/cmd/guards.mjs` — `loadActive`, `snapshotPlan`, `resolveContractPaths`, `assertPlanUnchanged`, uncapped chunked `hashOf` (`ENOENT`/`ENOTDIR` -> `null`), `findTask`, and shared `diffGate`.
  - `scripts/swarm.mjs` — lazy dynamic-import dispatch for `task` (`start|done|fail`), `review` (`start`), and `plan` (`amend`), task human output formatting, and D4 `--json` `E_INTERNAL` envelope with exit 1.
- **Phase 1B (`tasks`, `reviews`, `amend`, `hook`, `install` on Gemini Neon Medium; `tests/v3/**` Spec-First on Gemini Neon High):**
  - `scripts/lib/cmd/task.mjs` — `start`, `done`, `fail` implementing exact AC-2, AC-3, AC-4 check orders, model allowlist/overrides, re-dispatch without attempt bump, post-hoc `diffGate` + file-hash pinning (`null` for deleted), and `attempts`/`quotaRetries` transitions.
  - `scripts/lib/cmd/review.mjs`, `scripts/lib/cmd/close.mjs` — `review start` (reviewer allowlist, `code-agent`/`docs-agent` diversity, truncate review file before `writeRun` CAS, `contentFp` excluding `swarmDir` and `specDir`), and full AC-5 `close` gate (`E_NOT_OWNER` → `E_PAUSED` → `E_TASKS_OPEN` → `E_HEAD_MOVED` → `E_PLAN_CHANGED` → `E_OUT_OF_SCOPE` → `E_REVIEW_INVALID` with dynamic `config.uiGlobs` `ui` kind, within `<= 5` git spawns).
  - `scripts/lib/cmd/amend.mjs` — `plan amend` (exempt from `E_PLAN_CHANGED`, plan/contract re-validation, risk split vs `plan.snapshot.json` including step-1/2 crash recovery, TTY human gate vs `--token`, task merge, `--reset-task`, `writeRun` then atomic snapshot write).
  - `scripts/lib/policy-core.mjs` (`1` line: `export function checkRoleCommands`), `scripts/lib/run-hook.mjs` (v3 `current/sessions.json` recorder with `<swarmDir>/.sessions.lock`, `workerRoles` filter, lstat/nlink/1 MB cap), `scripts/lib/guard-v3.mjs` (post-(a)–(g) AC-1 role resolution, `readV3Sessions`, `allowedWrite`, PAUSED non-orchestrator deny, unmapped shell-write deny, and `checkRoleCommands`).
  - `models.json` (ADR-0016 v3 keys added alongside preserved legacy `tiers`/`roleOverrides`), `scripts/lib/shim.mjs` (`writeShim` POSIX `0755` & win32 CRLF, idempotent, `E_SHIM_FOREIGN`), `scripts/install.mjs` (opt-in `--shim-dir`, `shim` JSON key only when passed, exit 2 + exact stderr on foreign shim).
  - `tests/v3/{parity,scenarios-p2,lock-p2,tasks-reviews-amend,models-shim,perf-p2}.test.mjs` + exact Contracts §7 P1 test edits (`helpers.mjs`, `cli.test.mjs`, `state.test.mjs`, `scenarios.test.mjs`, `guard.test.mjs`).
- **Verification & Reviews:**
  - `node ~/.agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- npm test` -> exit `0` (**351/351 PASS**, `0` fail, `0` skipped, `0` cancelled).
  - `spec-reviewer` (Claude Opus, `.swarm/reviews/spec.md`): `Verdict: PASS`, `Reviewed-Diff: sha256:3a59ac48bf4f7d0547dad7dff89c332f82c2dc197034b047993e32819db5867b` (0 Critical, 0 Important, 6 Minor).
  - `quality-reviewer` (Claude Sonnet, `.swarm/reviews/quality.md`): `Verdict: PASS`, `Reviewed-Diff: sha256:3a59ac48bf4f7d0547dad7dff89c332f82c2dc197034b047993e32819db5867b` (0 Critical, 0 Important, 5 Minor).
  - `node ~/.agents/plugins/agent-swarm/scripts/check-close.mjs --repo . --json` -> exit `0` (`ok: true`, `spec: "PASS"`, `quality: "PASS"`, `reasons: []`).

## Frozen Contracts & Invariants

- **INV-01 / INV-03 / INV-05:** Verified by `tests/v3/seams.test.mjs` and static grep — `.swarm` literal only in `scripts/lib/run.mjs`, `node:child_process` only in `scripts/lib/git.mjs` among v3 modules, concrete model names only in `models.json`.
- **C-01 Schemas:** `scripts/schemas/*` untouched and byte-identical to `docs/tasks/2026-12-20-agent-swarm-v3.0/contracts/*`.
- **Contracts §6 & §7:** `scripts/lib/policy-core.mjs` changed by 1 line (`export function checkRoleCommands`); pre-existing v2.2 tests untouched; P1 test edits strictly match Contracts §7.
- **Forbidden files untouched:** `package.json`, `CHANGELOG.md`, `scripts/self-update.mjs`, other plans, spec/design/ADRs.

## Deferred findings

Every Minor finding from the final `.swarm/reviews/spec.md` and `.swarm/reviews/quality.md` (plus notable carry-over Minors from quality pass 1), with exact location and target plan:

| Finding | Location | Source | Target Plan |
|---|---|---|---|
| PAUSED file-edit denies (`E_ROLE_UNKNOWN`/`E_OUT_OF_SCOPE`) go beyond literal AC-1 table (though aligned with ADR-0005), and PAUSED shell commands still require `ACTIVE`; also PAUSED orchestrator can write `current/reviews/<kind>.md` (AC-1 vs `spec.md:73` tension) | `scripts/lib/guard-v3.mjs:365-385` | `spec.md` #1, #2, #3 | **P5** |
| Missing targeted unit tests for PAUSED non-orchestrator denies, `specDir === "."` / `swarmDir` exclusion, archive mkdir failure before `outcome` write, and 2,000-file real-`hashOf` done-task scale | `tests/v3/parity.test.mjs:396`, `tests/v3/tasks-reviews-amend.test.mjs:337` | `spec.md` #4, `quality.md` (pass 1) | **P5** |
| `task start\|done\|fail` omit `allowEmpty: ["--token"]`, returning `E_USAGE` (64) on `--token ""` instead of `E_NOT_OWNER` (2) like `review`/`close`/`amend`; `task fail` checks token before validating `id`/`--exit` | `scripts/lib/cmd/task.mjs:14,32,47,209` | `spec.md` #5, `quality.md` #1, #2 | **P3** |
| `status.mjs` still keeps private `readContractPaths` (preferring `snapshot.contracts` keys) instead of shared `resolveContractPaths`; unused `_paths` parameter in `resolveContractPaths` | `scripts/lib/cmd/status.mjs:22`, `scripts/lib/cmd/guards.mjs:24` | `spec.md` #6, `quality.md` #5 | **P3** |
| P1 commands (`owner.mjs`, `start.mjs`, `status.mjs`) still parse flags manually instead of using `parseFlags`; `parseFlags` rejects space-separated `-`-prefixed values (use `--reason=-x`) | `scripts/lib/cmd/owner.mjs:8`, `scripts/lib/cmd/common.mjs:137` | `quality.md` #3, #4 | **P6** |
| `amend.mjs` task merge does not validate `deps` integrity / cycles (covered by `plan check` in P3-AC1); double-read window between plan validation and `planFp` | `scripts/lib/cmd/amend.mjs:215,351` | `quality.md` (pass 1) | **P3** |
| `close.mjs` `uiGlobs` check runs over `changed` before filtering `specDir`, and close git budget is at exact cap (5/5) | `scripts/lib/cmd/close.mjs:124-133` | `quality.md` (pass 1) | **P4** |
| `shim.mjs` interpolates `bundleRoot` into double-quoted shell string without escaping and reads existing shim without 1 MB cap; `install.mjs` runs `writeShim` after bundle promotion instead of pre-flight | `scripts/lib/shim.mjs:22,38`, `scripts/install.mjs:1131` | `quality.md` (pass 1) | **P6** |
| `run-hook.mjs` duplicates legacy/v3 session recorder blocks (~80 lines) and header comment still says fail-open; `guard-v3.mjs` re-parses `agents/*.md` on each PreToolUse | `scripts/lib/run-hook.mjs:3,155`, `scripts/lib/guard-v3.mjs:353` | `quality.md` (pass 1) | **P5 / P6** |
| `lib/` modules (`git`, `lock`, `run`, `models`, `shim`, `guard-v3`) import primitives from `cmd/common.mjs` (inverted layering); `run.mjs` `run.lock` unlink-before-rename window and `lock.mjs` empty direct-write lock recovery | `scripts/lib/git.mjs:5`, `scripts/lib/run.mjs:339,361`, `scripts/lib/lock.mjs:34` | `quality.md` (pass 1) | **P6** |

## Lessons Added to `docs/LESSONS.md`

Merged P1 (`.swarm/runs/2026-12-20-agent-swarm-v3.0/01-core-state-20261220-1541/lessons.draft.md` + `handovers/01-core-state-close.md` "Pitfalls & Lessons") and P2 (`.swarm/lessons.draft.md`) into `docs/LESSONS.md` (deduped, 8 rules per active tag, 31 lines total):

- **`[Infra]`:** Mode B `claude -p` reviews must pass `--allowedTools` so non-interactive Claude does not auto-deny `Write`/`git` before the `PreToolUse` hook runs.
- **`[Test]`:** Source-scan invariants must use word-bounded regexes (`/\.swarm\b/`), not `.includes(".swarm")`, and hook guard tests must assert denies through `decide()` (not only direct guard helpers) so wiring regressions cannot pass silently.
- **`[Test]`:** Installer tests running inside an ACTIVE swarm repo must copy `BUNDLE_ITEMS` into a temp `--source` dir rather than defaulting to the live repo root (`Status: ACTIVE`).
- **`[Test]`:** Check every TC-xx sentence literally against test assertions (e.g., done `code-agent` vs `docs-agent` diversity, `{}` vs missing state files) and use synthetic `harness:test-*` names in unit fixtures to preserve INV-05.
- **`[Plan]`:** In shell redirect parsing, `>&word` is fd duplication/close only when `word` is digits or `-` (else a file target); lock acquisition inside `current/` must never `mkdirSync` its parent (map `ENOENT` to `E_NO_RUN`), and `archiveRun` must CAS `expectedRev`/`runId` under the lock.
- **`[Plan]`:** Treat `ENOTDIR` alongside `ENOENT` as deleted in file hashing/fingerprinting (for dir→file replacements), and truncate review artifacts before persisting fresh metadata/fingerprints to `run.json`.

## Next Exact Action

Human reviews `git status` and `git diff fb9c86f` and commits Plan 02 (`02-permissions-tasks`) on branch `v3`. Self-update and the ADR-0017 cutover are NOT part of this run; stop at close.
