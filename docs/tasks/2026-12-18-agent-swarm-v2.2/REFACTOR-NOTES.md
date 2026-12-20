# Refactor Notes — friction log for the post-v2.2 refactor

> Collected during v2.2 Plans 01–02 and 04 (2026-12-18 → 2026-12-20, hybrid Claude Code orchestrator + agy workers).
> Purpose: one place for business-logic bugs, annoyances, and gates that are too rigid or unreasonable.
> Do NOT fix these piecemeal inside Plans 04/03 unless already in their AC — revisit all of them in one refactor after v2.2 closes.
> Legend: **[covered: Plan 0X AC-n]** = already scheduled; otherwise open.

## A. Gates that are too rigid / unreasonable

1. **Orchestrator cannot edit task-folder docs while ACTIVE.** Law #1 limits orchestrator OWNS to `.swarm/**`, and no lane owns `docs/tasks/<id>/{TASK.md,contracts.md}`. A human-approved contract `[pivot]` (C-01 regex) had to be applied by the user via a `!` command. TASK.md status updates must wait for the boundary commit. → Give the orchestrator OWNS on its own task folder's TASK.md/contracts.md/handovers (or a `pivot` write path), and exclude TASK.md from the review fingerprint.
2. **Review fingerprint covers docs/planning files.** Any doc touch after review marks verdicts STALE, which forces awkward ordering (security fix → wait → human doc edit → only then reviews). → Fingerprint only Scope/Lanes files plus the plan, or let the orchestrator's bookkeeping files be excluded.
3. **Law #5 blocks push/merge even when the human explicitly asks, in every state.** **[covered: Plan 04 AC-2 — idle-only `AGENT_SWARM_ALLOW_PUBLISH=1`]**, but still impossible while ACTIVE. Reconsider a per-command human confirmation instead of a hard block.
4. **Root session is hard-locked to a role.** Small ad-hoc tasks become impossible while a run is ACTIVE. **[partially covered: Plan 03 paused-run AC]** → Consider a lightweight "side task" mode.
5. **Reviewer `commandAllowlist` is too narrow.**
   - spec-reviewer cannot run `npm test`, `node --test`, `check-task`, or `check-close --json`.
   - quality-reviewer cannot use `grep`, `git grep`, or `cat`.
   - security-agent cannot run `node`, so it does static analysis only.
   - No reviewer can validate its own verdict file. All of them fall back to the orchestrator's evidence, which weakens independence.
   → Allowlist read-only search, `node --test <file>`, and `check-close --json` / `--fingerprint` for reviewers.
6. **security-agent has no write tool**, but the protocol says every worker appends its Exit Record to `.swarm/inbox.md`. The orchestrator has to append on its behalf. → Allow inbox append for read-only roles, or say the orchestrator relays it.
7. **Verdict-file strictness.** A harmless extra `Notes` section made `quality.md` INVALID and forced a rewrite. → Ignore unknown trailing sections, or warn instead of invalidating.
8. **Contract 8 "exhaustive" list of allowed test edits.** Workers renamed test titles and added stronger asserts, which got flagged. INV-01 also kept a known-red test (`normalize.test.mjs:24`) red across 3 plans because fixing it is an existing-test edit. → Allow strengthening edits and baseline-red fixes with a pivot entry, not a new plan.
9. **Bootstrap gap (Contract 9).** A run that introduces a new verdict format cannot use it. The installed bundle lags the repo until self-update, so the two `check-close` versions disagree (installed: CLOSE_OK, repo: INVALID). → Have the close gate prefer the repo's own scripts when the repo *is* the bundle, or version the verdict format.
10. **Plan Size Guard (> 10 AC)** was overridden for Plan 02 (14 AC). Either raise the limit for disjoint lanes or make it advisory.
11. **Byte-exact pinned strings everywhere** (contracts + AC + tests) make every wording change a 3-file edit and the tests brittle. → Pin error *codes* and keep human messages free-form.

## B. Business-logic bugs / design defects

1. **C-01 task-id regex forbade `.`.** The live folder `2026-12-18-agent-swarm-v2.2` failed its own validator. Found only at runtime; the Phase-0 audit cannot execute code. Fixed by a `[pivot]` in Plan 02. → Phase-0 should dry-run new validators against the live task folder.
2. **UI gate reads only `swarm.config.json` `uiGlobs`**, while `SWARM_SPEC.md:14` and `agents/ui-agent.md` say "active preset `uiGlobs`". A repo whose preset was never written to the config gets no UI gate (fail-open by omission).
3. **`check-task` cycle detection** can miss a second cycle through an already-finished node (`check-task.mjs:118`), even though AC-9 wants one string per distinct cycle.
4. **`check-task` silently drops duplicate plan rows** (first row wins, nothing in `missing[]`, `check-task.mjs:313`).
5. **`planId` is derived in two different ways.** `check-plan.mjs:104` uses `basename` (case-sensitive, no realpath), while `inspectPlanFile` uses the realpath and `/\.md$/i`. The CLI and the hook can disagree on self-dependency.
6. **`listChangedPaths` lacked `--no-renames`.** Renaming a UI file hid it from the UI gate. Fixed in Plan 02. → Audit every `git diff --name-only` for the same issue.
7. **Text-matching guards fire on quoted or heredoc mentions** of push or installer-script names. **[done: Plan 04 AC-1 — see F.1–F.3]**
8. **`haystack.includes(".swarm/checkpoint.md")`-style matching** over-blocks any shell command that merely mentions a state file.
9. **No size caps** on `swarm.config.json` / TASK.md / plan reads, and `globToRegExp` can backtrack on pathological globs. Low risk (author-controlled), but worth a cap.

## C. Operational annoyances (DX)

1. **agy workers cannot run a shell.** Every Exit Record says "tests not run"; the orchestrator runs all `node --check` / `npm test` and does the failure-routing round trips.
2. **agy headless auto-denies permission prompts.** One worker died on a `read_file`; the fix was `permissions.allow: ["read_file"]` in `~/.gemini/antigravity-cli/settings.json`. `--dangerously-skip-permissions` is blocked by Claude auto mode. `-p` must be the last flag.
3. **The hook's `rtk` command rewriting** surfaced a "reissue" message inside subagents, which they (correctly) refused to follow. This is noise.
4. **Archiving a run** (`.swarm/` → `.swarm/runs/...`) and editing `.hook-sessions.json` need a human `!` command. **[covered: Plan 03 archive-run.mjs]**
5. **Self-update needs approval after every plan**, and until it runs the installed hooks enforce stale rules.
6. **TC-14 live test** couples `npm test` to planning docs that change at every boundary.
7. **While ACTIVE, the orchestrator cannot write the harness's own memory/config files outside the repo** (e.g. Claude Code `~/.claude/projects/.../memory/`); the native Write tool is denied by Law #1. Shell appends outside the repo are NOT denied, which is inconsistent: either a gap or an over-block. → Decide one policy; allow-list harness memory dirs.
8. **Worker briefs repeat a lot of boilerplate** (no-shell rule, read-only-in-repo rule, Exit Record template). → Template them in the bundle.

## D. Code debt to clean up

1. `loadSingleAgent` is duplicated verbatim in `check-plan.mjs:53` and `check-task.mjs:163`.
2. The C-09 `uiGlobs` normalization and `requireUiReview` opt-out live in both `checkClose` (review.mjs:1015) and `isUiReviewRequired` (review.mjs:977).
3. Two v2.1 parse messages were reworded (review.mjs:132, :191) outside the TC-04 list. Decide on one message catalog.
4. 7 AC-9 pinned `missing[]` strings are implemented but not asserted by any test (`tests/check-task.test.mjs`).
5. The INCONCLUSIVE close reason is asserted by prefix only; its `(<reason>)` suffix is not checked.

## F. Plan 04 findings (2026-12-20)

1. **`executedText` is a ~770-line hand-rolled POSIX tokenizer** (`scripts/lib/shell.mjs`). Three review rounds each found a new way to make it disagree with bash (shell comments, `$'…'`, heredoc/comment inside `$( )`, partly quoted heredoc delimiters). All are fixed and fail closed now, but the design is fragile. → In the refactor, shrink it to an explicit allowlist of exact data-only shapes (e.g. a regex per form) and fail closed on everything else, or share one tokenizer with `stripQuotedStrings`/`splitShellSegments` (Contract 1 asked for reuse; the worker wrote its own).
2. **Tokenizer debt:** the word-start character set is copied in 4 places and the copies differ on `(`; delimiter-line scanning and the cat-heredoc strip block are duplicated; `seg.start` is dead; scanDoubleQuotePosix repeats a depth-cap check; the `''` fail-closed rule (~:883) has no comment.
3. **Over-denials that fail safe:** CRLF quoted heredoc openers (`HEREDOC_DELIM_TERM_RE` lacks `\r`); leading env assignments that contain quotes (`FOO="x" git commit -m …`) are never stripped. Document or fix.
4. **Set-variable deny for `AGENT_SWARM_ALLOW_PUBLISH` stays best-effort** (regex on normalized text; widened after T-SEC). Known gaps: `${VAR=1}` default assignment; scripts written now and run later. Consider replacing with "the variable is honored only if set before the harness started" (e.g. compare with the harness's own parent env) instead of regex denial.
5. **`--clean-loose-skills`:**
   - The frontmatter regex rejects a UTF-8 BOM and trailing spaces on the closing `---`, so such stale copies are kept as "user skills".
   - The "kept user skill" stderr line is printed before `validateContainedTarget`, so a rejected symlink shows "kept" and then an error.
   - `cleanLooseSkills` writes to `process.stderr` by default.
   - With `--harness codex`, a "kept" user skill is still overwritten by the codex export (allowed by AC-6, but the message misleads).
6. **`renderGenericAgentsBlock`** writes an empty "Exported skills:" bullet when no skill was written.
7. **TC-03 hook-subprocess test** copies all of `process.env` (incl. `SWARM_ROLE`), so results can depend on the environment running `npm test`.
8. **Security/quality reviewers cannot run `node`** (commandAllowlist), so every bypass finding arrives "reasoned-only" and the Orchestrator must reproduce it. → Give reviewers a sandboxed `node <scratch>.mjs` permission or a repro helper.
9. **Orchestrator cannot write outside the repo while ACTIVE** (even `/tmp` scratch scripts) → scratch went to `.swarm/artifacts/`. Fine, but document it.
10. **Law #5 text guard blocked the Orchestrator's own heredoc** that merely mentioned the push command while preparing this very plan (Phase 0, installed bundle pre-Plan 04). Self-update after this plan removes that friction.
11. **Contract 2 was superseded by a security [pivot]** (widened `PUBLISH_OPT_IN_SET_RE`, `/\$?['"\\]/g` normalization). The plan file keeps the old text; the handover records the supersession. Consider a plan "Amendments" section the gates understand.
12. **`spec/TOOL_POLICY.md` §4** does not yet describe the strict heredoc delimiter rule (`'WORD'`/`"WORD"` + boundary, else raw).

## G. Plan 03 findings (2026-12-20)

1. **`review.mjs` git spawns are not hardened against repository config.**
   - `runGit` and the diff spawns pass only `core.quotepath`/`color.ui`/`--no-ext-diff`. `core.fsmonitor`, `core.hooksPath`, `diff.<drv>.textconv` and `include.path` from the target repo still apply, so `check-close.mjs`/`resume.mjs` on an untrusted repo can execute code.
   - Plan 03 closed the agent path by pinning resume's `--repo` to the repo root. In the refactor: add `-c core.fsmonitor=false -c core.hooksPath=/dev/null --no-textconv` and `GIT_CONFIG_NOSYSTEM=1` to every spawn.
2. **The resume exemption is the third place that matches commands with regexes on shell text** (after Law #5 `executedText` and `commandAllowlist`). The first version reused `expandShellSegments` and lost the env prefix on `sh -c` wrappers (spec FAIL #1). → One "command as typed" matcher shared by all exemptions.
3. **Security agent and reviewers still cannot run `node`** (see F.8). T-SEC this run was static-only; the Orchestrator reproduced all 3 findings and the spec-review finding (`.swarm/artifacts/{sec,spec}-repro.mjs`).
4. **`archive-run.mjs`:**
   - `fs` errors (EACCES/ENOTDIR/ELOOP on mkdir/readdir, non-EEXIST leaf mkdir) escape as stack traces, so `--json` prints nothing.
   - An incomplete rollback reports `destination: null`, hiding where stranded entries are.
   - Empty `runs/<task-id>/` parents stay behind after refusal or rollback.
   - The dry-run branch duplicates `planArchive`; the 6-field refusal object is repeated 6×; the exit code is derived from the reason text prefix.
   - The archive gate's runner-before-basename rule denies `grep node scripts/archive-run.mjs` (fail-closed, documented).
5. **`resume.mjs`:**
   - About 16 git spawns for an ACTIVE Phase-4 run (base resolved 4×, `ls-files` 3×). Pass `fp.base` through to `listChangedPaths`/`measureReviewDiff`.
   - `runCli` re-reads SHARED_MEMORY; `resumeExitCode` ignores its result argument.
   - Lane drift ignores session `owns` overrides (Contract 3 as written).
6. **Duplication across `lanes.mjs`/`policy-core.mjs`:**
   - `checkLaneEdits` re-tests the state-file condition after `checkOrchestratorStateEdits`.
   - `checkPausedOutsideRepoEdits` copies the outside-repo block.
   - `pausedLaneHit` re-runs `checkHookManagedEdits`.
7. **Test gaps:**
   - The `Plan-Id: ../x` isPaused case fails before reaching `PLAN_ID_RE` (no `handovers/` dir).
   - The TC-11c fsmonitor marker assertion is vacuous (evaluate never spawns git).
   - TC-10's orchestrator case does not assert `pass`.
8. **Plan text vs reality:**
   - TC-15 says "4 legacy READY plans"; only 3 exist (the test discovers them dynamically).
   - CHANGELOG had `[2.1.1]` while `package.json` said `2.1.0`.
9. **Shell writes to `.swarm/SHARED_MEMORY.md` are blocked even when the text only mentions the name in a scratch script** (`PLAN_NOT_READY` on a heredoc creating a probe). Workaround: write probe files with the editor tool. Same family as F.10.

## E. Run-state layout & multi-orchestrator parallelism (design limit)

1. **One active run per repo.** INV-04 pins the active run to the `.swarm/` root: one `SHARED_MEMORY.md` (one `Status`, `Source Plan`, `Base Commit`), one `roles.json`, one `inbox.md`, one `reviews/{spec,quality,ui}.md` and one `.hook-sessions.json`. Two orchestrators (e.g. Antigravity + Claude Code) running two sub-plans at once would overwrite each other's state, reviews and session bindings.
2. **The review fingerprint covers the whole working tree.** Another plan's edits in the same checkout make this plan's verdicts STALE. Parallel plans cannot share a working tree or a branch.
3. **The design promises parallelism the runtime cannot deliver.** C-03 `Parallel-Group` and the `check-task` overlap and `nextRunnable` checks model parallel plans, but only one can be ACTIVE. The "hybrid" runs so far were one orchestrator with cross-harness workers, plus a sequential hand-off (Antigravity quota → Claude Code). That was never two orchestrators.
4. **No ownership or lease for a run.** Nothing records which orchestrator (harness and session) owns the active run. A second orchestrator could resume or close it, and a crashed one leaves no heartbeat.
5. **Proposed direction for the refactor (to be validated, not decided):**
   - **Per-plan run dirs.** `.swarm/runs/<task-id>/<plan-id>/` holds that plan's SHARED_MEMORY, roles, inbox, CHECKPOINT, reviews and hook sessions. `.swarm/active.json` is a registry of active runs: plan id, orchestrator harness and session, branch or worktree, lease with heartbeat.
   - **One git worktree and one branch per parallel plan.** Reuse `scripts/worktree.mjs`, which today serves overlapping sub-lanes only. Fingerprint and diff stay isolated per plan.
   - **Run resolution.** The hook resolves the run from cwd/worktree (plus session binding) instead of the fixed `.swarm/` root.
   - **Admission control.** `check-task` (same group, disjoint lanes, deps CLOSED) decides which plans may start. Merging back follows the DAG, with conflicts handled at the boundary.
   - **Leases.** An orchestrator lease with takeover rules covers hand-offs (quota exhaustion, harness switch), so a hand-off is explicit rather than implicit.
   - **Related:** Plan 03 `archive-run.mjs` / `resume.mjs` assume the single-root layout. Keep their interfaces narrow so a per-plan layout can replace them.
