# Plan: v3.0 Plan 05 — Shell Matcher, v2.2 Hook Inputs Removal, Publish Protection, PAUSED Parity

> Status: ABORTED (2026-12-20), replaced by `05-thin-hook` and `05b-state-seal` (ADR-0020). Findings: `FINDINGS.md`; code and corpus: `d7c264e` on `v3-p5`.
> Old status: DRAFT rev 2 (2026-12-20, after the ADR-0017 cutover). Rev 1 was drafted at `fb9c86f` before the P2 code existed. Rev 2 re-pins every P2 citation to the committed code (`0e20435`), applies the cutover decisions (items moved in from P3; `ask` mode dropped; R-022 "while ACTIVE"; `evaluate()` retirement left to P6) and folds in the P2 review/handover findings for P5. Not yet [plan-audit]ed.
> Depends on 02 only (spec DAG); group `p3-p5` with 03.
>
> Read first:
> - `../../spec.md` §P5 (rev 3: P5-AC6 additions, P5-AC7, P5-AC8), `../../design.md`, `../../contracts.md` (INV-02 exception list)
> - `../../contracts/{config.schema.json,constitution.json,cli.md}`
> - ADR-0004, 0005, 0006, 0013 (amendment), 0018
> - the committed P1 (`cfb9fff`) and P2 (`0e20435`) code; signatures in Contracts §1
> - `../01-core-state/handover.md`, `../02-permissions-tasks/handover.md` (Deferred findings → §7)
> - `docs/LESSONS.md` [Plan]; REFACTOR-NOTES A.5, B.7, B.8, C.7, F.1–F.4, F.8, F.9, G.2, G.3, G.9
>
> Spec edits this plan needs (`config.schema.json` `publish`, R-010 and R-022 text, INV-02 list, ADR-0018, P5-AC6/AC7/AC8) landed with the cutover commit, before `start`.
> Routing: ADR-0016; security review added (`reviews` includes `security`).

## Plan Metadata
- Spec-Folder: `docs/specs/2026-12-20-agent-swarm-v3.0`
- Depends-On: `02-permissions-tasks`
- Group: `p3-p5` (file-disjoint with `03-plan-schema`, Contracts §8)
- Inherited-Invariants: INV-01 … INV-07

## Objective
Replace three tokenizers with one "command as typed" matcher: `shell.mjs` (1,318 lines), policy-core's private tokenizers, and guard-v3's `readShellWord`. Run every hook rule the v3 guard enforces on top of it. Remove the v2.2 hook inputs (`roles.json`, `.hook-sessions.json`, `SHARED_MEMORY.md`, `CHECKPOINT.md`), `resume.mjs` and `archive-run.mjs`. Give reviewers the read and test commands they need. Make outside-repo writes one policy, make PAUSED shell writes follow the file-tool rule, and make agent publish protection a per-repo option (ADR-0018).

User-visible outcome:
- quoted mentions of `git push`, `npm test` or state-file names stop being denied;
- reviewers can run tests and repro scripts;
- `main` is protected from agent pushes by default whenever the repo has a remote;
- a paused run cannot be edited by a subagent through the shell.

## Acceptance Criteria
- [ ] AC-1 (P5-AC1; fixes F.1–F.3, G.2) — `shell.mjs` exports exactly `parseCommand`, `writeTargets`, `isWriteSegment`, `argvText` (Contracts §2).
  - Source scan: no other module in `scripts/lib/**` defines a shell tokenizer. Removed: `policy-core.mjs` `unquoteShellToken` `:125`, `splitRawShellSegments` `:138`, `allShellSegments` `:184`, `tokenizeCommand` `:203`, `extractNestedWrapperCommand` `:314`; `guard-v3.mjs` `readShellWord` `:105`, `extractShellTargetTokens` `:145`, `collectShellWriteTargets` `:201`; guard-v3's imports of `executedText`, `expandShellSegments`, `hasShellWrite`, `stripLeadingEnv` (`guard-v3.mjs:22`) become matcher calls.
  - Guards using it (all inside `guardV3`, `guard-v3.mjs:225`):
    - history (`V3_HISTORY_RE` `guard-v3.mjs:25` becomes an argv table of the same subcommands, skipping `-C <d>`, `-c <kv>`, `--git-dir=`, `--work-tree=`, `--no-pager`, `-p`, `--paginate`, `--namespace=`);
    - publish (`ALWAYS_RULES` `policy-core.mjs:54` as an argv table, with runner unwrapping for `npx`, `pnpm dlx`, `bunx`, `yarn dlx`) — AC-7;
    - `SWARM_RULES` (`policy-core.mjs:73`);
    - `findDependencyMutation` (`policy-core.mjs:911`);
    - installer/self-update execution (`shellRunsSelfUpdate`/`shellRunsInstaller`, `policy-core.mjs:653,657`) denied `[E_BUNDLE_WRITE]` **while a run is ACTIVE** (R-022 as amended; today only the v2.2 `evaluate` path checks it, and only for v2.2 runs);
    - state/bundle write targets (P1 (a)–(c));
    - outside-repo writes (AC-5);
    - reviewer allowlists (AC-3) and the P2 role block (`guard-v3.mjs:341-401`).
- [ ] AC-2 (P5-AC2; fixes B.7, B.8, G.9)
  - **On `ok: false`:** deny-guards (history, publish, `SWARM_RULES`, dependency, installer, state/bundle/outside-repo writes) apply today's regex or substring test to the raw text (fail closed); allowlists deny.
  - **Data positions are never inspected as commands:** quoted args of non-wrapper commands; quoted-delimiter heredoc bodies; the canonical `"$(cat <<'EOF' … EOF)"` word. Examples: `grep -rn "git push" agents`, `echo ".swarm/current/run.json"` and a `cat <<'EOF' > notes.md` mentioning `SHARED_MEMORY.md` all pass.
  - **Wrapper strings are commands:** the string of `sh -c`, `bash -c`, `pwsh -Command` and `cmd /c` is parsed as a command (depth ≤ 3), so `bash -c "git push"` is a publish hit.
- [ ] AC-3 (P5-AC3; fixes A.5, F.8, G.3) — `checkRoleCommands` (`policy-core.mjs:1088`, exported by P2; called from `guard-v3.mjs:396`) allows a segment if either:
  - (a) the role's frontmatter `commandAllowlist` regex matches `argvText(seg)`; or
  - (b) the role maps to a reviewer kind K (`ROLE_TO_REVIEW_KIND`, `perm.mjs:6`) and argv is one of:
    - `grep …`, `git grep …`, `cat …`, `head …`, `tail …`, `wc …`, `ls …`;
    - `git diff|log|show|status …` with no `--output`, `--ext-diff`, `--textconv` and no `-c`/`-C` globals;
    - `node --test <p>…` where every p is a non-option realpath inside `repoRoot`;
    - `node <p>` with realpath(p) inside `<currentDir>/scratch/<K>/` and ending in `.mjs`;
    - `d3n-swarm status --json`, or `node <bundle>/scripts/swarm.mjs status --json`.

  **Always rejected:** env assignments, wrappers, command substitution, `ok: false`, or any redirect other than fd dups and the null device.

  The dead check-plan/check-close regexes are removed from the `commandAllowlist` of `agents/spec-reviewer.md:12` and `agents/quality-reviewer.md:12`.
- [ ] AC-4 (P5-AC4; fixes F.4)
  - The opt-in is `env.AGENT_SWARM_ALLOW_PUBLISH === "1"` of the hook process only.
  - `PUBLISH_OPT_IN_SET_RE` (`policy-core.mjs:68`) and its deny in `evaluate` (`policy-core.mjs:1660-1662`) are deleted, together with the idle `ALWAYS_RULES` block (`:1663-1666`), which AC-7 replaces inside `guardV3`.
  - `export AGENT_SWARM_ALLOW_PUBLISH=1; git push origin feat` from an agent, without the hook env → deny; with the hook env and mode `allow` → pass.
- [ ] AC-5 (P5-AC5; fixes C.7, F.9) — While `run.status === "ACTIVE"`:
  - every `editPaths` entry and every `writeTargets` path whose realpath is outside `realpath(repoRoot)` → `[E_OUT_OF_SCOPE]` (today `guard-v3.mjs:362-364` skips them);
  - exceptions: inside an expanded `config.memoryDirs` entry (absolute, or `~/…` → `os.homedir()`; relative entries ignored), or the null device (`/dev/null`, `NUL`, `$null`);
  - PAUSED + root orchestrator → skipped (ADR-0005; AC-8 table);
  - the bundle stays `[E_BUNDLE_WRITE]` first (P1 (c), `guard-v3.mjs:240-250`).
- [ ] AC-6 (P5-AC6 + items moved from P3-AC5/AC7)
  - **`run-hook.mjs`:** the legacy `.hook-sessions.json` recorder branch (`run-hook.mjs:226-282`) is deleted; agy `PostToolUse(invoke_subagent)` writes only `current/sessions.json` (`:144-224`), and only while `currentDir` exists. The header comment (`:1-5`) describes the v3 flow (no "fail open" claim while a run exists). `decide()` (`:285`) still calls `evaluate(ctx, loadState(...))` (`:319`) after a PASS from `guardV3` — P6-AC7 retires it — but every rule still enforced is decided by `guardV3` first.
  - **Deleted from `policy-core.mjs`:** the `evaluate` branches that read the v2.2 inputs: hook-sessions shell/edit checks (`:1668-1674`), the roles gate (`checkRolesGate` `:1429`, `validateRolesObject` `:1327`, `readDiskRolesText` `:1286`), the SHARED_MEMORY gate and activation/close validation (`checkSharedMemoryGate` `:1540`, `validateActivation` `:1223`, `validateSwarmClose` `:1262`, `readDiskMemory` `:1114`), `RESUME_CMD_RE` + `isBundleResumeSegment` + `isResumeOnlyCommandSet` (`:1035-1069`), `runsArchiveRun` (`:1071-1086`) and its deny (`:1699-1704`), and `findUnwrappedHeavy` (`:1022`, Law #4, design row 16). The imports from `./plan.mjs` (`:33`) and `./review.mjs` (`:34`) and the markdown helpers from `./state.mjs` (`:14`) go.
  - **`state.mjs`:** `loadState` (`:231`) no longer reads `roles.json`, `.hook-sessions.json`, `SHARED_MEMORY.md` or `CHECKPOINT.md`; exports left without an importer are deleted (e.g. `parseCheckpoint` `:117`, `isPaused` `:153` once `resume.mjs` is gone). Exports still imported elsewhere stay (`loadRoleDefaults` `:194`; `ACTIVE_LINE` for `self-update.mjs:16`; helpers used by `worktree.mjs:17`, `lib/review.mjs:14`, and by `check-*.mjs` if P3 has not yet deleted them).
  - **`lanes.mjs`:** exports left without an importer are deleted; `HOOK_CONFIG_FILES` and `resolveRealPath` stay (`guard-v3.mjs:10`, `perm.mjs:3`, `install.mjs:16`, `self-update.mjs:15`, `lib/plan.mjs:15`).
  - **Deleted files:** `scripts/resume.mjs`, `scripts/archive-run.mjs`.
  - **Source scan:** no `roles.json`, `.hook-sessions.json`, `SHARED_MEMORY.md` or `CHECKPOINT.md` literal in `scripts/lib/{shell,guard-v3,policy-core,publish,run-hook,state,lanes}.mjs`.
  - `wc -l scripts/lib/shell.mjs` ≤ 500.
  - One test per LESSONS [Plan] shell lesson (items 1, 2, 3, 6, and the `>&word` lesson).
- [ ] AC-7 (P5-AC7; R-010, ADR-0018) — `publish.mjs` `publishDecision(seg, {paths, env, runExists, git})` returns `PASS` or a deny reason. Order:
  1. Not a publish argv → PASS.
  2. `runExists` → `[E_PUBLISH_BLOCKED]` (R-010).
  3. Resolve mode:
     - `config.publish.mode` if `config.json` is valid and has the key;
     - key absent: `git(repoRoot, ["remote"])` (git.mjs) non-empty → `pr-only`, empty → `allow`;
     - a spawn error, or an invalid/oversized/symlinked config → `pr-only`.
  4. `pr-only`:
     - `gh pr merge` → deny;
     - `git push` whose `pushTargets` (Contracts §3) contain `UNKNOWN` or a branch matching any `protectedBranches` glob (default `["main","master"]` ∪ `config.defaultBranch`) → deny, with the fix "push a feature branch and open a PR, or run it from your own terminal".
  5. Otherwise: the opt-in → PASS, else deny with the opt-in fix text.

  `config.json` and the remote list are read lazily, only when a publish argv is seen. The rule binds hook-mediated agent tool calls only. When the key is absent, `brainstorm` tells the user once which mode applies and gives the exact JSON to add (or the P6 human-run writer).
- [ ] AC-8 (P5-AC8; P2 review findings; ADR-0005) — PAUSED parity in `guardV3`. The complete hook write table, replacing the P2 AC-1 table (which lacked the PAUSED rows):

  | Run state | Session | File-tool write in repo | Shell write target in repo | Write outside repo |
  |---|---|---|---|---|
  | idle | any | P1 (a)–(c) only | P1 (a)–(c) only | allowed |
  | ACTIVE | root orchestrator | `allowedWrite` (spec dir, `current/orchestrator/**`, `docs/LESSONS.md` from P3) | post-hoc gate | AC-5 deny |
  | ACTIVE | mapped role R | `allowedWrite(run, R, …)`, else `[E_OUT_OF_SCOPE]` | `checkRoleCommands`, then post-hoc gate | AC-5 deny |
  | ACTIVE | unmapped | `[E_ROLE_UNKNOWN]` | `[E_ROLE_UNKNOWN]` | AC-5 deny |
  | PAUSED | root orchestrator | allowed, except under `currentDir` outside `current/orchestrator/` → `[E_STATE_WRITE]` | same rule on `writeTargets` | allowed |
  | PAUSED | mapped role R | `[E_OUT_OF_SCOPE]` (`guard-v3.mjs:372`) | **new:** `[E_OUT_OF_SCOPE]` when `writeTargets` is non-empty | `[E_OUT_OF_SCOPE]` |
  | PAUSED | unmapped | `[E_ROLE_UNKNOWN]` (`guard-v3.mjs:370`) | **new:** `[E_ROLE_UNKNOWN]` when `writeTargets` is non-empty | `[E_ROLE_UNKNOWN]` |

  The shell branch at `guard-v3.mjs:385` (`run.status === "ACTIVE"` only) gains the PAUSED rows. The PAUSED root-orchestrator exemption at `guard-v3.mjs:366-368` no longer covers `current/reviews/**`, `current/tasks/**` or `current/scratch/**` (closes the review-verdict forgery window flagged against `spec.md` P1-AC8).
- [ ] AC-9 (ADR-0013 parity, NFR)
  - P1 `tests/v3/guard.test.mjs` and P2 `tests/v3/parity.test.mjs` pass unedited.
  - Hook p95 ≤ 150 ms over 50 spawned runs (Linux), also for a Bash payload with a heredoc and for an idle `git push` (the only case with a git spawn).
  - The full test suite passes 100% on Linux.

## Scope / Lanes
Phase 1A (spine):
- `scripts/lib/shell.mjs` — code-agent (lane: matcher)

Phase 1B:
- `scripts/lib/guard-v3.mjs`, `scripts/lib/policy-core.mjs`, `scripts/lib/publish.mjs` (new), `scripts/lib/run-hook.mjs` — code-agent (lane: guards)
- `scripts/lib/lanes.mjs`, `scripts/lib/state.mjs`, `scripts/resume.mjs` (deleted), `scripts/archive-run.mjs` (deleted) — code-agent (lane: legacy, after guards)
- `agents/spec-reviewer.md`, `agents/quality-reviewer.md` — code-agent (lane: roles)
- `skills/brainstorm/SKILL.md` — docs-agent (lane: skill)
- `tests/v3/p5/**` — test-agent (red-first)
- the legacy test files of Contracts §6 and `tests/fixtures/{claude,codex,agy}/**` — test-agent (lane: tests-legacy, after guards, legacy, roles)

## Contracts
1. **Frozen inputs:**
   - contracts.md (INV-02 lists `config.publish` and `config.memoryDirs`); `config.schema.json` (`publish` key) and `constitution.json` (R-010, R-022 text) as committed at the cutover; cli.md unchanged (no new command);
   - the P1 spine and P2 code (`0e20435`). Signatures used, as committed:
     - `guardV3(ctx, {paths, bundleRoot, env})` (`guard-v3.mjs:225`); check order (c) `:240`, (a)/(b) `:252-282`, active-run block `:285`, (d) `:292`, (e) `:302`, (f) `:308`, (g) `:318`, (h) role block `:341-401`;
     - `decide(harness, raw, {env, bundleRoot, guard})` (`run-hook.mjs:285`), `recordAgySubagentSession` (`:127`);
     - `perm.mjs`: `ROLE_TO_REVIEW_KIND` (`:6`), `resolveV3Role(ctx, {run, sessions, env, workerRoles})` (`:38`), `allowedWrite` (`:71`), `specDirOf` (`:33`);
     - `policy-core.mjs`: `ALWAYS_RULES` (`:54`), `SWARM_RULES` (`:73`), `firstRuleHit` (`:1011`), `findDependencyMutation` (`:911`), `checkRoleCommands(commands, roleEntry, state)` (`:1088`), `commandEntriesFor` (`:1528`), `evaluate` (`:1655`);
     - `state.mjs` `loadRoleDefaults(bundleRoot)` (`:194`); `run.mjs` `PROTECTED_STATE_FILES` (`:10`), `resolveRun` (`:112`), `readRun` (`:133`); `git.mjs` `git` (`:64`), `branch` (`:119`); `glob.mjs` `matchesGlob` (`:42`).
   - `tests/v3/parity.test.mjs` and `tests/v3/guard.test.mjs` as the parity baseline.

   **Supersedes:**
   - R-022 is applied as "installer/self-update execution blocked while a run is ACTIVE" (constitution text amended at the cutover, ADR-0013 amendment); writes to the bundle and hook configs stay always denied.
   - Law #4 (run-locked) is dropped (design row 16).
   - Spec P5-AC6 "legacy hook engine gone" is narrowed: `evaluate()` stays callable but no longer reads any v2.2 input; P6-AC7 retires it.
2. **Matcher (`shell.mjs`, ≤500 lines):**
   - **`parseCommand(text, {depth = 0})`** → `{ok: true, segments: [{argv, env, redirects: [{fd, op, target}], wrapper}]}` or `{ok: false, reason}`.
   - **Pre-processing:** `\r` stripped (fixes F.3 CRLF) and `\<newline>` joined.
   - **Modeled:**
     - blanks; `'…'`; `"…"` containing only `\"`, `\\`, `\$` escapes; unquoted `\x`;
     - operators `; && || | & newline`;
     - redirects `> >> < >| <> &> &>> N> N>> N>&M >&- N<&M`; `>&word` is a dup only when word is digits or `-` (LESSONS [Plan]), else a file target;
     - leading `NAME=value` (quotes allowed — fixes F.3 `FOO="x" git commit`);
     - prefix words `env [-i] [NAME=v]… command exec nohup time nice` (unwrapped; `wrapper` set);
     - `sh|bash|zsh|dash|ksh -c S`, `pwsh|powershell -c|-Command S`, `-EncodedCommand|-enc|-ec B64` (UTF-16LE), `cmd /c S` → recursive, depth ≤3 (deeper → `ok: false`);
     - heredocs `<<D`, `<<-D`, `<<'D'`, `<<"D"` (the unquoted form only when the body has no `$` or backtick); the body is data;
     - the exact word `"$(cat <<'D'\n…\nD\n)"` = one data word.
   - **Unmodeled → `ok: false`:** `$(`, backtick, `${`, `$NAME`, `$'`, `<(`, `>(`, a bare `(` / `)`, `{ …; }`, `#` comments, reserved words at command position (`if for while until case function select ! eval source .`), unterminated quotes or heredocs.
   - **`writeTargets(seg)`:** redirect targets with op ∈ {`>`, `>>`, `>|`, `<>`, `&>`, `&>>`, `N>`, `N>>`}, excluding the null device; plus, for `argv[0]` basename in `WRITE_COMMANDS` (`rm mv cp tee touch mkdir rmdir ln chmod chown truncate install dd(of=) sed(-i) perl(-i) git(rm|mv)`), every non-option arg; a word with glob chars `* ? [` yields its longest glob-free directory prefix (fixes `rm -rf .swarm/*`).
   - **`isWriteSegment(seg)`** = `writeTargets(seg).length > 0`.
   - **`argvText(seg)`** = argv joined by single spaces (for frontmatter regexes).
3. **`pushTargets(argv, {branch})`** (`publish.mjs`) → a set of branch names, or `UNKNOWN`:
   - **Options skipped:** `-u`, `--set-upstream`, `-f`, `--force`, `--force-with-lease[=…]`, `--force-if-includes`, `-n`, `--dry-run`, `--tags`, `--follow-tags`, `-q`, `-v`, `--no-verify`, `--atomic`.
   - **Value options:** `-o`, `--push-option`, `--repo`, `--receive-pack`, `--exec`.
   - `--all`, `--mirror`, `--branches` → `UNKNOWN`.
   - `-d` / `--delete` → the refspecs are names.
   - First positional = remote. No refspec → current branch via git.mjs `branch()` (`git.mjs:119`); `null` → `UNKNOWN`.
   - Refspec: strip `+`; `src:dst` → dst; `:dst` → dst; `HEAD` / `@` → current branch; strip `refs/heads/`; other `refs/*` → ignored (tags); `*` in a refspec → `UNKNOWN`.
   - Branch matching uses `matchesGlob` (`glob.mjs:42`).
4. **Hook order** in `guardV3`: P1 (c), (a), (b) → AC-7 publish (idle and run) → active-run block: AC-5 outside-repo (ACTIVE) → (d) history → (f) `SWARM_RULES` / dependency / installer (ACTIVE) → (g) corrupt → P2 role block with the AC-8 PAUSED rows → PASS. Every deny reason starts with `[E_…]`. P1 (e) (`ALWAYS_RULES` during a run) becomes step 2 of AC-7.
5. **Config/constitution:** already byte-copied to `scripts/schemas/` at the cutover (C-01 equality test, `tests/v3/seams.test.mjs:81`). This plan does not touch `scripts/schemas/`.
6. **Allowed existing-test edits** (legacy files pinned at `fb9c86f`, unchanged by P2; port-then-delete):
   - First, every case in a deleted test that asserts a deny/pass for a rule v3 still enforces is re-expressed through `decide()` in `tests/v3/p5/`. Rules covered: Law #5 publish, history, dependency, shell quoting/wrappers/pwsh-encoded, state/bundle writes via shell, reviewer allowlist. Source tests: `policy-core.test.mjs` `:27`, `:43`, `:76`, `:89`, `:241`, `:1446`, `:1583`, `:1719`, `:1771`, `:1833`, `:1889`, `:2230`, `:2309`, `:2496`; `guardrails-v22.test.mjs` publish/shell cases.
   - Then:
     - `tests/policy-core.test.mjs`, `tests/lanes-v22.test.mjs`, `tests/archive-run.test.mjs`, `tests/resume.test.mjs` → delete;
     - `tests/hooks.test.mjs` → delete the v2.2 activation/close/roles/hook-sessions tests, keep render and harness tests;
     - `tests/state.test.mjs` → delete tests of the removed functions and inputs;
     - `tests/guardrails-v22.test.mjs` → delete shell/publish cases after porting; skill-cleaning cases stay;
     - `tests/models.test.mjs:217-256` → drop the check-plan/check-close allowlist cases;
     - `tests/fixtures/{claude,codex}/doc-sourced-contracts.json` → flip `expectVerdict` only for samples whose deny came from the removed v2.2 roles/lanes inputs (expected: claude `multiedit-out-of-lane-deny`, `edit-subagent-agent-type-out-of-lane`, `write-unmapped-general-purpose-deny`, `edit-transcript-subagent-id`, `write-review-forgery-deny`; codex `reviewer-disallowed-cmd-deny`, `apply-patch-review-forgery-deny`), each re-expressed as a v3 ACTIVE-run case in `tests/v3/p5/`. `tests/doc-contracts.test.mjs` itself is not edited (P3 owns it; its `activeContractRepo` rewrite is P6-AC7);
     - `tests/hook-selftest.test.mjs`, `tests/fixtures/agy/**` → edit only an expectation that relied on a removed v2.2-only deny, each re-expressed in `tests/v3/p5/`.
   - `tests/v3/**` outside `tests/v3/p5/` is not edited (`helpers.mjs` is P3's).
7. **Deferred findings folded in:**
   - P1 handover: `V3_HISTORY_RE` / splitter gaps (`>|`, `rm -rf .swarm/*`, `git -C d --no-pager commit`, `command git commit`) → AC-1/AC-2; reviewer `node --test` / `git diff` → AC-3; repo clean/smudge filters at `git status` (P1 Contracts §2 note) → not taken, residual in the handover.
   - P2 handover / reviews: PAUSED file-edit vs shell asymmetry and PAUSED orchestrator writing `current/reviews/<kind>.md` (`guard-v3.mjs:365-385`) → AC-8; the AC-1 table lacking PAUSED rows → the AC-8 table; missing tests for PAUSED non-orchestrator denies, `specDir === "."` / `swarmDir` exclusion in `allowedWrite`, archive mkdir failure before the `outcome` write, and 2,000-file real-`hashOf` done-task scale → TC-11 (tests only; `perm.mjs`/`run.mjs` are not edited); duplicated legacy/v3 session recorder and the fail-open header (`run-hook.mjs:3,155`) → AC-6; `guard-v3.mjs:353` re-parsing `agents/*.md` per PreToolUse → won't fix (one hook process per call; it runs only on the ACTIVE role path; covered by the AC-9 p95 budget).
8. **P3/P5 disjointness.** P5 owns `scripts/lib/{shell,guard-v3,policy-core,publish,run-hook,lanes,state}.mjs`, `scripts/{resume,archive-run}.mjs`, `agents/{spec,quality}-reviewer.md`, `skills/brainstorm/**`, `tests/v3/p5/**`, the legacy test files above and `tests/fixtures/{claude,codex,agy}/**`. P3 owns none of them. `docs/LESSONS.md` is in no task glob: run P5 after P3's close + self-update, where `docs/LESSONS.md` is orchestrator-owned (P3-AC8); if P5 runs first, the lessons entry is added after `close`, while idle, as in P3 Contracts §9.
9. **Closing protocol (ADR-0019):** the close requires a handover with a non-empty `## Pitfalls & Lessons` section (R-009 enforces it when this plan runs on the P3 bundle: write the draft `plans/05-shell-matcher/handover.md` before `close`). After the human commit, Claude runs self-update + install.

## Test Matrix
- **TC-01 (null/empty):** `""`, whitespace, `;;` → `ok: true`, zero segments, PASS; an empty heredoc body; `config.json` absent → mode by remote.
- **TC-02 (boundaries):** wrapper depth 3 parses, 4 → `ok: false`; `protectedBranches: ["release/*"]` matches `release/1.0`, not `releases/1`; `>&2` and `2>&1` are not write targets, `>&file` is; a 500-line budget assertion on `shell.mjs`.
- **TC-03 (concurrency / duplicate):** `git push origin main feat` → protected (main); `git push origin feat:main` and `HEAD:refs/heads/main` → protected; `git push origin :main` / `--delete main` → protected; `--all` / `--mirror` → `UNKNOWN` → deny under pr-only.
- **TC-04 (scale):** a 100 KB heredoc command and a 200-segment `&&` chain parse in ≤ 20 ms; hook p95 ≤ 150 ms (AC-9).
- **TC-05 (malformed / untrusted):**
  - LESSONS [Plan] 1: `bash -c "git push"` → deny;
  - LESSONS [Plan] 2: `echo $'\x67it push'`, `x=$(git push)`, `# c\ngit push`, partly quoted delimiters → `ok: false` → raw fallback deny;
  - LESSONS [Plan] 3: `git commit -m "$(cat <<'EOF'\nmention git push\nEOF\n)"` idle → not a publish hit;
  - LESSONS [Plan] 6: `NODE_OPTIONS=--require=x node --test t.mjs` and `sh -c "node --test t.mjs"` from spec-reviewer → deny;
  - P1 deferred: `command git commit -m x`, `git -C . --no-pager commit`, `echo x >| .swarm/current/run.json`, `rm -rf .swarm/*` → deny;
  - B.8/G.9: `grep -n "run.json" README.md`, `cat <<'EOF' > n.md` with `SHARED_MEMORY.md` → pass;
  - an invalid or symlinked `config.json` → pr-only.
- **TC-06 (I/O / recovery):** the `git remote` spawn fails → pr-only; the detached-HEAD bare `git push` → `UNKNOWN` → deny; a corrupt `run.json` keeps P1 (g); agy PostToolUse with no run writes nothing (no `.hook-sessions.json` created).
- **TC-07 (reviewers):** spec-reviewer `node --test tests/v3/x.test.mjs`, `node .swarm/current/scratch/spec/r.mjs`, `git diff base`, `d3n-swarm status --json` → pass; `node .swarm/current/scratch/quality/r.mjs` from spec-reviewer, `node --test ../x.mjs`, `git diff --output=f`, `cat a > b`, `npm test` → deny.
- **TC-08 (outside repo):** ACTIVE: Write `/tmp/x` → `[E_OUT_OF_SCOPE]`; `echo x > ~/notes` → deny; a `memoryDirs` path → pass; `> /dev/null` → pass; a PAUSED root orchestrator writing `/tmp/x` → pass; idle → pass.
- **TC-09 (publish matrix):** mode {pr-only, allow} × {opt-in on/off} × {idle, run} × {push protected, push feature, `gh pr merge`, `npm publish`}, with expected verdicts per AC-7; an agent `export AGENT_SWARM_ALLOW_PUBLISH=1; git push origin feat` without the hook env → deny; ACTIVE `node <bundle>/scripts/self-update.mjs` → `[E_BUNDLE_WRITE]`, idle → pass.
- **TC-10 (PAUSED, AC-8):** PAUSED code-agent `echo x > src/a.js` → `[E_OUT_OF_SCOPE]`; unmapped subagent `touch src/a.js` → `[E_ROLE_UNKNOWN]`; root orchestrator `echo x > src/a.js` → pass; root orchestrator Write `current/reviews/spec.md` → `[E_STATE_WRITE]`; read-only shell from any session → pass.
- **TC-11 (P2 coverage gaps, tests only):** `allowedWrite` with `specDir === "."` and a path under `swarmDir`; `archiveRun` with a failing archive mkdir leaves `outcome` unset; `task done` with 2,000 real files under a done task within the ≤5-spawn budget.
- **TC-12 (legacy gone):** the source scans in AC-6; `scripts/{resume,archive-run}.mjs` absent; P2 parity green.

## NFR & Performance Budget
- Expected Data Scale: commands ≤ 100 KB (the hook payload cap), ≤ 200 segments, wrapper depth ≤ 3.
- Performance Budget: hook ≤ 150 ms p95; at most 1–2 git spawns, only on a publish argv.
- Verification Layer: integration (spawned `hook-claude.mjs`, Linux timing), unit (matcher table tests).

## Out of Scope
- P6: retiring `evaluate()`/`loadState()` and the orphan `lib/{plan,review,state,lanes}.mjs`, prompt prose, plan-intake's publish note, `doc-contracts.test.mjs` `activeContractRepo`.
- P3: the CLI and plan checks.
- Repo filter drivers at `git status`; a native harness "ask" decision (dropped with the `ask` mode).
- A deliberately malicious agent (e.g. launching a nested harness with the opt-in env).
- **Closing protocol:** the close requires a handover with Pitfalls & Lessons (Contracts §9; R-009 enforces it from P3 on).

## Open Questions
None.
