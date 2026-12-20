# Plan: v3.0 Plan 05 — Thin hook

> Status: DRAFT rev 1 (2026-12-20). Not yet [plan-audit]ed. Replaces `05-shell-matcher` (aborted).
> Code citations are pinned to `c847a7a` (P4 commit on `v3`).
>
> Read first: `../../decisions/0020-thin-hook-outcome-checks.md`, `../../decisions/0018-publish-protection-option.md`, `../../contracts/hook-corpus.json`, `../05-shell-matcher/FINDINGS.md` sections 2, 4 and 5.
> Routing: ADR-0016.

## Plan Metadata
- Spec-Folder: `docs/specs/2026-12-20-agent-swarm-v3.0`
- Depends-On: `04-test-first`
- Inherited-Invariants: INV-01 … INV-07

## Objective
Replace the hook's shell analysis with one short scanner and a table of dangerous commands (ADR-0020), and stop calling the v2.2 engine. Remove the calls to deleted scripts from the prompts, so that the full suite is green and P3, P4 and this plan can be installed.

User-visible outcome:
- text that only mentions `git push` or a state file (commit messages, heredocs, `grep`) is no longer denied;
- everyday commands pass, with or without a run;
- an agent cannot push to `main` in a repo with a remote, even with the publish opt-in.

## Evidence behind this plan
A throwaway prototype (about 130 lines plus a 70-line scanner) was graded on the P5 lists before this plan was written:
- 91/91 everyday commands and 68/68 other must-pass commands pass; 36/36 must-deny everyday rows are denied.
- It misses 8 of the 339 frozen rows. All 8 are named in Contracts section 2 as explicit rules.
- Wired into `guardV3` with `evaluate()` disconnected, the suite went from 1 to 17 failing tests. All of them are in the files listed in Contracts section 5.

The prototype is not production code and is not in the repo.

## Acceptance Criteria
- [ ] AC-1 — `scripts/lib/hook-rules.mjs` exports `inspect(command, {protectedRoots})` → `{groups: Set, writes: string[]}` (Contracts section 2). At most 300 lines. It never throws, and input it does not understand adds no group.
- [ ] AC-2 — Every row of `contracts/hook-corpus.json` gives its `idle` and `active` result through `decide()`. `knownLimits` entries are not asserted.
- [ ] AC-3 — `guardV3` takes every publish, deploy, history, work-losing git, dependency, state, bundle, hook-config and installer decision on shell commands from `inspect` (Contracts section 3). Text in heredoc bodies and quoted arguments never triggers a group.
- [ ] AC-4 — Publish option (ADR-0018, P5-AC7): mode by config or remote, protected branches, unknown target counts as protected, opt-in read only from the hook's own environment, always denied while a run exists.
- [ ] AC-5 — `decide()` returns the guard's verdict and no longer calls `evaluate` or `loadState`. The `.hook-sessions.json` branch of the agy recorder (`run-hook.mjs:226-282`) is deleted.
- [ ] AC-6 — While a run is PAUSED, a file-tool write by the root orchestrator under `current/` outside `current/orchestrator/` is denied `[E_STATE_WRITE]` (closes the verdict-forgery window at `guard-v3.mjs:365-368`).
- [ ] AC-7 — `agents/{orchestrator,spec-reviewer,quality-reviewer,ui-agent}.md` and `skills/agent-swarm/SKILL.md` name no deleted script (`check-plan`, `check-task`, `check-close`). `npm test` is 100% green on Linux, TC-05 included, without an exemption in TC-05.
- [ ] AC-8 — Hook p95 ≤ 150 ms over 50 spawned runs; `inspect` takes ≤ 20 ms on a 100 KB command.

## Review bar
ADR-0020 point 5 applies to all reviews of this plan. A finding counts as Important only with a command that was run through `decide()`, or a code path that crashes or hangs. If two review rounds fail because of defects that the fixes themselves introduced, stop and revisit the design with the user.

## Scope / Lanes
- `scripts/lib/hook-rules.mjs` (new), `scripts/lib/publish.mjs` (new) — code-agent (`rules`)
- `scripts/lib/guard-v3.mjs`, `scripts/lib/run-hook.mjs` — code-agent (`guard`)
- the four agent prompts and `skills/agent-swarm/SKILL.md` — docs-agent (`prompts`)
- `tests/v3/**` — test-agent (`tests-v3`); corpus test first
- the legacy test files of Contracts section 5 — test-agent (`tests-legacy`)

## Contracts
1. **Frozen inputs:** ADR-0018, ADR-0020, `hook-corpus.json`, `constitution.json` codes, `config.schema.json` (`publish`). `shell.mjs`, `policy-core.mjs`, `state.mjs` and `lanes.mjs` are not edited. `guardV3` keeps using `hasShellWrite` and `checkRoleCommands` for the role block (`guard-v3.mjs:385-401`).
2. **`inspect`**
   - **Scan:** one left-to-right pass that knows quotes, backslash, `#` comments and heredocs (body dropped). It splits at `; | & ( )`, backtick and newline. A redirect target is the word after `>`, `>>`, `>|`, `>!`, `&>` or `N>`. `>&word` is a target unless `word` is digits or `-`. The null device is ignored.
   - **Command word:** skip keywords (`then do else elif if while until { ! time coproc`), `NAME=value`, and launchers (`sudo env command nohup exec nice timeout xargs builtin rtk npx bunx pnpx`, `pnpm dlx`, `yarn dlx`) with their flags. Take the basename, in lower case, without `.exe` or `.cmd`.
   - **Nested:** the string of `sh|bash|zsh|dash|ksh -c`, `pwsh|powershell -Command`, `cmd /c` and `eval` is inspected too, to depth 3.
   - **Tables (data, not regexes):** one row per group, program and verb path, as in ADR-0020 point 2. Verbs match in order among the non-option words. Words such as `run`, `test`, `view`, `list` or `create` end the search, so `npm run publish-docs` and `gh pr create --title merge` pass.
   - **git:** skip `-C`, `-c`, `--git-dir`, `--work-tree` and other global options, then read the subcommand. `--dry-run`, `stash list|show` and `restore --staged` pass.
   - **Dependencies:** `--frozen-lockfile`, `--immutable`, `--locked`, `--frozen`, `--dry-run` and `npm ci` pass.
   - **Protected path (by text):** collapse repeated `/` and drop a trailing one.
     - state: `.swarm` itself, its globs and braces, `.swarm/current/**`, `.swarm/archive/**`, `.swarm/config.json`. Other paths under `.swarm/`, such as `.swarm/cmd/`, pass.
     - hook config: the files in `HOOK_CONFIG_FILES`, and the directories `.claude` and `.codex` themselves, unless the path starts with `~` or `$HOME`.
     - bundle: `.agents/plugins/agent-swarm` and any path inside a `protectedRoots` entry.
   - **Write commands:** a fixed list, including the PowerShell and `cmd` names, plus `sed -i`, `perl -i` and `git rm|mv|restore|checkout`. For `cp`, `copy`, `install` and `rsync` only the last argument and `-t DIR` are targets; for the others every non-option argument is.
   - **`cd` into a protected directory:** later relative write targets in the same command count as writes to it, until a `cd` that leaves it. No other directory tracking.
   - **Installer:** `self-update.mjs`, `install.mjs` run by `node`, and `agent-swarm install` → group `installer`.
   - **`writes`:** the plain write targets, used only for the corrupt-state rule.
3. **Order in `guardV3`:** file-tool checks as today → bundle or hook config `[E_BUNDLE_WRITE]` → state `[E_STATE_WRITE]` → publish or deploy `[E_PUBLISH_BLOCKED]` (AC-4) → while `currentDir` exists: history and work-losing git `[E_HEAD_MOVED]`, dependency `[E_PUBLISH_BLOCKED]`, installer `[E_BUNDLE_WRITE]`, corrupt `run.json` `[E_STATE_CORRUPT]` (a file edit, or a `writes` entry that resolves inside the repo), then the role block.
   - Deleted: `readShellWord`, `extractShellTargetTokens`, `collectShellWriteTargets`, and the uses of `executedText`, `firstRuleHit`, `ALWAYS_RULES`, `SWARM_RULES`, `findDependencyMutation`. `V3_HISTORY_RE` stays exported (a test pins it).
   - The message names the matched command and says what to do instead.
4. **`publish.mjs`:** take the config reader with its fall back to `pr-only`, and `pushTargets`, from `v3-p5:scripts/lib/publish.mjs`. Do not take `rawPublishDecision`. A target with `$` or `*`, `--all`, `--mirror`, or a bare push on a detached HEAD is unknown, so it is protected. Deploy commands follow the opt-in rule only.
5. **Allowed existing-test edits** (a test author tries them first and lists any exception before `review start`)
   - `tests/v3/guard.test.mjs`: the v2.2 block at `:232-249` is re-expressed on a v3 ACTIVE run; TC-10 (`:395`) leaves out `bash-law5-deny`, asserted separately with `[E_PUBLISH_BLOCKED]`. Four other subtests failed on the prototype, each at a rule it lacked and that section 2 now lists (`>&file`, bundle paths, corrupt state); they are expected to pass unedited. A subtest stops at its first failure, so later lines are not confirmed.
   - `tests/hooks.test.mjs`, `tests/guardrails-v22.test.mjs`, `tests/fixtures/{claude,codex}/doc-sourced-contracts.json`: start from the `v3-p5` versions. They already drop the v2.2 activation, roles and session cases. Remove the TC-05 exemption that branch added.
   - `tests/models.test.mjs:192-256`, `tests/sync-adapters.test.mjs:163,177,353,366,501,502,597`, `tests/plan.test.mjs:241,243`: pins on the deleted scripts in prompts.
   - `tests/policy-core.test.mjs`, `tests/templates.test.mjs` and `spec/**` are not edited. `policy-core.mjs` stays until P6-AC7.
6. **Prompts (AC-7):** minimal edits; P6-AC2 does the rewrite. Replace `check-plan` with `d3n-swarm plan check <dir>`, `check-task` with `d3n-swarm spec check <spec dir>`, and `check-close` with `d3n-swarm close`. Reviewers write no `Reviewed-Diff` line, because the CLI binds the fingerprint at `review start`. Remove the two dead regexes from each reviewer's `commandAllowlist`.
7. **Order of work:** tests red first → `rules` → `guard` → `tests-legacy` and `prompts`. Tasks stay `running` until all reviews pass. `deps` are empty for that reason.

## Test Matrix
- **TC-01 (null/empty):** empty string, spaces, `;;`, an unterminated quote, a heredoc without an end → no group, no throw.
- **TC-02 (corpus):** 339 rows × idle and ACTIVE, one assertion per row with the command in the message.
- **TC-03 (publish matrix):** mode {pr-only, allow} × opt-in {on, off} × {idle, run} × {push main, push feature, bare push, `$B`, `gh pr merge`, `npm publish`}. Invalid, oversized or symlinked config → pr-only.
- **TC-04 (scale):** a 100 KB heredoc, 200 segments, 10,000 repeated `(`, quotes or zeros: ≤ 20 ms each.
- **TC-05 (data positions):** table rows inside commit messages, heredocs, `grep` patterns and `echo` strings → pass.
- **TC-06 (recovery):** corrupt `run.json` denies `echo bad > src/app.js` and passes `git status` and `cp /tmp/a /tmp/b`; a guard exception denies while a run exists and passes when idle.
- **TC-07 (wiring):** a v2.2 `SHARED_MEMORY.md` with `Status: ACTIVE` changes no verdict; agy PostToolUse with no run creates no file.
- **TC-08 (PAUSED):** root orchestrator file write to `current/reviews/spec.md` → deny; to `src/a.js` → pass.
- **TC-09 (prompts):** no deleted script name in the five prompt files or their claude, codex and generic exports.

## NFR & Performance Budget
- Expected Data Scale: commands up to 100 KB.
- Performance Budget: AC-8; at most one extra git spawn, only for a publish command.
- Verification Layer: integration through `decide()`, plus spawned `hook-claude.mjs` for timing.

## Out of Scope
- Spellings in `knownLimits` and others like them.
- The run-state seal (P5b).
- Deleting `evaluate()`, `policy-core.mjs`, `shell.mjs` and other v2.2 modules, and `resume.mjs` / `archive-run.mjs` (P6-AC7).
- Letting reviewers run `node --test`, and shell writes by paused subagents. Both stay as they are today.
- `spec/**`, README and other prose about the old flow (P6-AC2).

## Open Questions
None.
