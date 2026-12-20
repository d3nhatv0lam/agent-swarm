Outcome: closed
Closed-Under: v2.2 tooling (pre-cutover, ADR-0017); plan.md is the v2.2-format plan.

# Handover: 2026-12-20-agent-swarm-v3.0 / 01-core-state (close)

## Summary

- **Task-Id:** `2026-12-20-agent-swarm-v3.0`
- **Plan-Id:** `01-core-state`
- **Branch / Base Commit:** `v3` @ `1f85e6c94c09dc3b0754611ae905a54821f8b770` (Closed Commit: pending human commit)
- **Status:** `CLOSED` (`check-close.mjs --json` exit `0`, `spec: PASS` by Claude Opus, `quality: PASS` by Claude Sonnet, `npm test` 317/317 PASS, `Deployment: LOCKED — PENDING_USER_APPROVAL`)

## Completed (with proof)

- **Phase 1A (`core` spine — `code-agent`, Gemini Neon Medium):**
  - `scripts/schemas/{run,plan,spec,models,config}.schema.json`, `scripts/schemas/constitution.json` — byte-identical copies of `docs/tasks/2026-12-20-agent-swarm-v3.0/contracts/*` (`cmp -s` -> `ALL_SCHEMAS_IDENTICAL`, exit `0`).
  - `scripts/lib/cmd/common.mjs:1-155` — `MAX_FILE_BYTES`, lazy/fault-tolerant `RULE_OF` Proxy (`E_TAKEOVER_REQUIRED -> R-025`), `SwarmError`, `fail`, `exitFor`, `generateToken`, `hashToken`, `checkToken` (64-hex + `crypto.timingSafeEqual`), `envelope`, `formatUtcStamp`, `formatRefusal` with actionable `FIX_HINTS`.
  - `scripts/lib/schema.mjs:1-355` — `loadSchemas`, `validate` supporting the frozen JSON Schema subset + full-AST unsupported-keyword scan cached in a `WeakSet`.
  - `scripts/lib/git.mjs:1-270` — sole `node:child_process` importer; hardened `git()` (`-c core.fsmonitor=false`, `-c core.hooksPath=<NULL_DEV>`, `GIT_CONFIG_NOSYSTEM=1`, scrubbed `GIT_DIR`/`GIT_WORK_TREE`/etc., 64 MB `maxBuffer`, `--no-textconv --no-ext-diff` on `diff`/`log`/`show`), `head`, `branch`, `isClean`, `listFiles`, `changedPaths`, 64 KB chunked `contentFp`, pure-`fs` `planFp`.
  - `scripts/lib/lock.mjs:1-135` — `withRunLock` using atomic tmp+fsync+`linkSync` (with `EPERM`/`ENOTSUP`/`EXDEV` fallback), no `mkdirSync` (`ENOENT`/`ENOTDIR -> E_NO_RUN`), 1 MB cap on `run.lock`, same-host dead-pid reclaim via `isPidAlive`, token-checked release.
  - `scripts/lib/run.mjs:1-320` — sole `.swarm` literal owner (INV-01); `PROTECTED_STATE_FILES`, `resolveRun`, `readRun`, `writeRun` (rev CAS + tmp/fsync/rename), `createRun` (atomic `.current-tmp-*` rename + stale dead-pid cleanup), `archiveRun` (locked `expectedRev`/`runId`/`check` CAS, corrupt-abort re-check, `EXDEV` empty-dir rollback).
- **Phase 1B (`cli`, `human`, `hook`, `tests/v3/**`):**
  - `scripts/swarm.mjs:1-116`, `scripts/lib/cmd/{start,status,close}.mjs` — lifecycle CLI (`start`, `status`, `close`, `resume`, `pause`, `takeover`, `abort`), exact AC-2 refusal order, 64-char `specId` check, ordered multi-failure `close` gate, `lstatSync` + `flag: "wx"` `handover.md` write.
  - `scripts/lib/human.mjs:1-34`, `scripts/lib/cmd/{owner,abort}.mjs` — interactive TTY + exact-match confirmation, `pause`, `takeover`, ACTIVE/PAUSED `resume` (with rebase amendment + review clearing), valid/corrupt `abort` with `expectedRev` and `spawn` forwarding.
  - `scripts/lib/guard-v3.mjs:1-288`, `scripts/lib/run-hook.mjs:13-15,193-232`, `scripts/lib/policy-core.mjs:1011,1528` — `V3_HISTORY_RE` and `guardV3` (AC-8(a)–(g), `>&file` vs `>&2`/`>&-`, skip command word, fail-closed on unexpected errors while `currentDir` exists), wired into `decide()` in Contracts §4 order; `policy-core.mjs` changed ONLY by adding `export` to `firstRuleHit` and `commandEntriesFor`.
  - `tests/v3/{fixtures/*,helpers.mjs,seams.test.mjs,state.test.mjs,cli.test.mjs,guard.test.mjs,scenarios.test.mjs,perf.test.mjs}` — 43 v3 tests covering AC-1..AC-9 and TC-01..TC-12, including Linux-only 50-run `hook-claude.mjs` p95 <= 150 ms benchmark.
- **Verification & Reviews:**
  - `node <bundle>/scripts/run-locked.mjs --wait 120 -- npm test` -> exit `0` (**317/317 PASS**, 0 fail, 0 skipped; 0 pre-existing tests edited).
  - `spec-reviewer` (Claude Opus, `.swarm/reviews/spec.md`): `Verdict: PASS`, `Reviewed-Diff: sha256:c67f686ada14d0f01991b71593278fa5073be9b220f7c2ec42a29a045008abe6`.
  - `quality-reviewer` (Claude Sonnet, `.swarm/reviews/quality.md`): `Verdict: PASS`, `Reviewed-Diff: sha256:c67f686ada14d0f01991b71593278fa5073be9b220f7c2ec42a29a045008abe6`.
  - `node <bundle>/scripts/check-close.mjs --repo . --json` -> exit `0` (`CLOSE_OK`, `reasons: []`).

## Frozen Contracts & Invariants

- **INV-01:** `.swarm` literal exists ONLY in `scripts/lib/run.mjs` across all v3 modules (`tests/v3/seams.test.mjs`).
- **INV-02:** `run.json` is self-contained for hooks and CLI commands.
- **INV-03:** `node:child_process` is imported ONLY in `scripts/lib/git.mjs`; every git spawn injects `-c core.fsmonitor=false`, `-c core.hooksPath=<NULL_DEV>`, `GIT_CONFIG_NOSYSTEM=1` (+ scrubbed `GIT_DIR`/`GIT_WORK_TREE`/etc.), and `--no-textconv --no-ext-diff` on `diff`/`log`/`show`.
- **INV-04 / INV-06 / INV-07:** Frozen error codes (`constitution.json` + `E_TAKEOVER_REQUIRED -> R-025`), 1 MB read caps + 64 KB chunked `contentFp`, zero new deps, Node >= 22, zero edits to pre-existing tests or forbidden files (`plans/02-permissions-tasks.md`, `package.json`, `scripts/self-update.mjs`, `CHANGELOG.md`).

## Deferred findings

Every Minor finding from `.swarm/reviews/spec.md` and `.swarm/reviews/quality.md`, with exact location and target plan:

| Finding | Location | Source | Target Plan |
|---|---|---|---|
| `planDir` schema pattern / containment check before `handover.md` write (`run.schema.json` allows arbitrary string; add pattern rejecting `..`, leading `/`, backslashes + realpath containment) | `scripts/schemas/run.schema.json:46-49`, `scripts/lib/cmd/close.mjs:111,173`, `scripts/lib/cmd/status.mjs:84` | `quality.md` #3 | **P2** |
| Corrupt `abort` on symlinked `.swarm/current`: `archiveRun({ corrupt: true })` re-checks via `readAndValidateRun` instead of `readRun` (can refuse with `E_STALE_REV` if symlink points to a valid `run.json`, or unlink `run.lock` inside target if invalid); corrupt branch also takes no lock | `scripts/lib/run.mjs:243-275`, `scripts/lib/run.mjs:249`, `scripts/lib/run.mjs:262` | `spec.md` #1 & #3, `quality.md` #1 | **P2** |
| Lock restore race & no-hardlink restore edge case: `linkSync` restore ignores non-`EEXIST` errors and unlinks `stalePath`; narrow 3-racer dead-lock reclaim mutual-exclusion window | `scripts/lib/lock.mjs:96-110`, `scripts/lib/lock.mjs:102-108` | `spec.md` #2, `quality.md` #2 | **P2** |
| Missing unit/regression tests: `contentFp` on file > 64 KB (multi-chunk loop), lock restore race / non-clobber, no-hardlink fallback (`EPERM`/`ENOTSUP`/`EXDEV`), `RULE_OF` lazy/frozen Proxy behavior, corrupt abort on symlinked `currentDir` | `tests/v3/state.test.mjs:324-354`, `tests/v3/` | `spec.md` #4, `quality.md` #9 | **P2** |
| `V3_HISTORY_RE` & shell-splitter gaps: `>|` noclobber split, unexpanded directory globs (`rm -rf .swarm/*`), `git -C dir --no-pager commit`, `command git commit` (AC-8(d) spec-frozen in P1) | `scripts/lib/guard-v3.mjs:20-21`, `scripts/lib/guard-v3.mjs:144` | `spec.md` #6, `quality.md` #10 | **P5** |
| Reviewers cannot run `node --test` / `run-locked.mjs` / `git diff` under v2.2 reviewer allowlist (Mode B reviews were static-only) | `.swarm/reviews/spec.md`, `.swarm/reviews/quality.md` (Evidence) | `spec.md` & `quality.md` | **P5** |
| Cross-file `$ref` keyword pre-scan: `checkSchemaKeywords` scans same-file AST only and does not follow `$ref` into sibling schema files under absent optional properties (latent) | `scripts/lib/schema.mjs:299`, `scripts/lib/schema.mjs:339` | `spec.md` #5 | **P3** |
| Non-`SwarmError` exception formatting under `--json`: `head()` plain `Error` prints bare stderr text and exits `1` (allowed by Plan 01 §Contracts #3 vs `cli.md:7` wording) | `scripts/swarm.mjs:108-113`, `scripts/lib/cmd/close.mjs:106`, `scripts/lib/cmd/status.mjs:83` | `quality.md` #4 | **P2** |
| `contentFp` TOCTOU `ENOENT` between `lstatSync` and `openSync` in `hashFileChunked` (latent; not on P1 CLI path) | `scripts/lib/git.mjs:186`, `scripts/lib/git.mjs:208-217` | `quality.md` #5 | **P2** |
| Silent `catch` in lazy `RULE_OF` Proxy `constitution.json` load (sound for hook resilience; consider failing loudly in tests) | `scripts/lib/cmd/common.mjs:32` | `quality.md` #6 | **P2** |
| `archiveRun` persists `outcome` before `renameSync`, so `EXDEV` leaves `outcome` set in `current/run.json` (explicitly allowed by Plan 01 AC-7) | `scripts/lib/run.mjs:296-313` | `quality.md` #7 | **P2** |
| PAUSED `resume` ignores `--as` and `pause` on already-PAUSED run still prompts and bumps `rev` (cosmetic) | `scripts/lib/cmd/owner.mjs:72-74`, `scripts/lib/cmd/owner.mjs:179-186` | `quality.md` #8 | **P2** |
| Tokenless ACTIVE `resume --as <owner>` rotates token without old token (intended session-death recovery per ADR-0003 / AC-5 / AC-9(a)) | `scripts/lib/cmd/owner.mjs:131-150` | `quality.md` #11 | **Won't fix (spec-frozen ADR-0003)** |

## Pitfalls & Lessons

- **Source-scan substring false positives:** `.includes(".swarm")` matched `paths.swarmDir`; use word-bounded `/\.swarm\b/` in INV-01 scans.
- **Lock creation must never `mkdirSync` `current/`:** recreating `current/` after a concurrent archive leaves a phantom corrupt run; map `ENOENT`/`ENOTDIR` to `E_NO_RUN` and publish locks atomically via tmp + `linkSync`.
- **Compare-and-swap under the lock on archive:** `close` and `abort` must pass `expectedRev` (and locked `check` predicates) to `archiveRun` so interleaved `resume`/`takeover`/`pause` cannot be bypassed.
- **Shell `>&word` redirects:** only digits (`/^\d+$/`) and `"-"` are fd duplications/closes; any other word is a file redirect target (`echo x >&.swarm/current/run.json`).
- **Hook wiring tests:** assert v3 denies through `decide()` (not only direct `guardV3()` calls) so hook wiring regressions cannot pass silently.
- **Mode B `claude -p` reviews:** pass `--allowedTools` so non-interactive Claude doesn't auto-deny `Write`/`git` before the v2.2 `PreToolUse` hook runs, and ensure finding bullets strictly use `- [Critical|Important|Minor] <location> — <message>` for `check-close.mjs`.

## Next Exact Action

Human reviews `git status` / `git diff 1f85e6c` and commits Plan 01 (`01-core-state`) on branch `v3`, then archives the closed v2.2 `.swarm` run (`node ~/.agents/plugins/agent-swarm/scripts/archive-run.mjs --repo .`) before starting Plan 02 (`02-permissions-tasks`).
