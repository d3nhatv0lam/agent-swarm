# Plan: v3.0 Plan 05 — Thin hook

> Status: DRAFT rev 5 (2026-12-20). Rev 1 failed its [plan-audit] (2 Critical, 8 Important); rev 2 answers every finding, see "Audit answers". Rev 3 added the `ask` verdict (ADR-0018 rev 2, user decision) and failed its audit with 5 Important findings. Rev 4 answered them with branch tracking, which failed with 2 Critical findings of its own; rev 5 removes the tracking. Replaces `05-shell-matcher` (aborted).
> Code citations are pinned to `c847a7a` (P4 commit on `v3`).
>
> Read first: `../../decisions/0020-thin-hook-outcome-checks.md`, `../../decisions/0018-publish-protection-option.md`, `../../contracts/hook-corpus.json`, `reference.mjs`, `reference-publish.mjs`, `../05-shell-matcher/FINDINGS.md` sections 2, 4 and 5.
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
- an agent may push a feature branch when no run exists; for `main`, releases and deploys the tool asks the user first;
- repos without `.swarm/` are no longer restricted.

## Evidence behind this plan
`reference.mjs` (275 lines) and `reference-publish.mjs` (77 lines) in this folder are working versions of `hook-rules.mjs` and `publish.mjs`. In a scratch clone they were wired into `guardV3` with `evaluate()` disconnected:

| Check through `decide()` | Reference | Hook on `v3` today |
|---|---|---|
| `rows`, idle | 544/544 | not comparable (no `ask`) |
| `rows`, ACTIVE | 544/544 | 462/544 |
| `codexRows`, idle / ACTIVE | 8/8, 8/8 | not comparable, 7/8 |
| publish matrix (3 tools, 5 repo kinds, modes, roles) | 98/98 | — |
| pushes after a branch or directory change, several checkouts | 33/33 | — |

- 96 of the everyday commands were written after the reference was finished. All passed without a change to it.
- With the `v3-p5` versions of the files named in section 5, 8 tests fail: the two pinned edits in `guard.test.mjs`, `models.test.mjs`, which waits for the prompt edit, and five publish tests whose temp directory is not a git repo with `.swarm/`. With the edits of section 5 applied to those five, they pass.
- `guard-v3.mjs` went from 406 to 254 lines.
- Real tools: `ask` on Claude Code 2.1.353 and `force_ask` on agy 1.6.1 hold a command back even when an allow rule matches it (ADR-0018).
- Not tried: Windows, live Codex, the prompt on screen in an interactive session.

## Acceptance Criteria
- [ ] AC-1 — `scripts/lib/hook-rules.mjs` exports `inspect(command, {repoRoot, protectedRoots, cwd})` → `{hits: [{group, argv, moved}], writes: string[]}` (Contracts section 2). At most 300 lines. It never throws, and input it does not understand adds no group.
- [ ] AC-2 — Every entry of `rows` (claude) and `codexRows` (codex, argv arrays) in `contracts/hook-corpus.json` gives its `idle` and `active` result through `decide()`. `knownLimits` entries are not asserted.
- [ ] AC-3 — `guardV3` takes every publish, deploy, history, work-losing git, dependency, state, bundle, hook-config and installer decision on shell commands from `inspect` (Contracts section 3). Text in heredoc bodies and quoted arguments never triggers a group.
- [ ] AC-4 — Publish rule (ADR-0018 rev 2): the idle table, denied while a run exists, `ask` only for a root session in a tool and mode that can ask, otherwise `deny` with the command for the human. An agent that sets the opt-in variable in a command is denied in every state. `render()` writes `ask` as `permissionDecision: "ask"` (claude) and `decision: "force_ask"` (agy); for codex it writes a deny.
- [ ] AC-5 — `decide()` returns the guard's verdict and no longer calls `evaluate` or `loadState`. The `.hook-sessions.json` branch of the agy recorder (`run-hook.mjs:226-282`) is deleted.
- [ ] AC-6 — While a run is PAUSED, a file-tool write by the root orchestrator under `current/` outside `current/orchestrator/` is denied `[E_STATE_WRITE]` (closes the verdict-forgery window at `guard-v3.mjs:365-368`).
- [ ] AC-7 — `agents/{orchestrator,spec-reviewer,quality-reviewer,ui-agent}.md` and `skills/agent-swarm/SKILL.md` name no deleted script (`check-plan`, `check-task`, `check-close`). `npm test` is 100% green on Linux, TC-05 included, without an exemption in TC-05.
- [ ] AC-8 — Hook p95 ≤ 150 ms over 50 spawned runs; `inspect` takes ≤ 100 ms on any 100 KB command of TC-04. Timing tests take the best of three rounds, because the machine may be loaded.

## Review bar
ADR-0020 point 5 applies to all reviews of this plan. A finding counts as Important only with a command that was run through `decide()`, or a code path that crashes or hangs. If two review rounds fail because of defects that the fixes themselves introduced, stop and revisit the design with the user.

## Scope / Lanes
- `scripts/lib/hook-rules.mjs` (new), `scripts/lib/publish.mjs` (new) — code-agent (`rules`)
- `scripts/lib/guard-v3.mjs`, `scripts/lib/run-hook.mjs` — code-agent (`guard`)
- the four agent prompts (`agents/{orchestrator,spec-reviewer,quality-reviewer,ui-agent}.md`) and `skills/agent-swarm/SKILL.md` — docs-agent (`prompts`)
- `tests/v3/**` — test-agent (`tests-v3`); corpus test first
- the legacy test files of Contracts section 5 — test-agent (`tests-legacy`)

## Contracts
1. **Frozen inputs:** ADR-0018, ADR-0020, `hook-corpus.json`, `constitution.json` codes, `config.schema.json` (`publish`). `shell.mjs`, `policy-core.mjs`, `state.mjs` and `lanes.mjs` are not edited. `guardV3` keeps using `hasShellWrite` and `checkRoleCommands` for the role block (`guard-v3.mjs:385-401`).
2. **`inspect`.** `reference.mjs` is the normative text for tables and parsing; the builder may copy it. This section says what must stay true if it is changed. Where the two differ, the corpus decides.
   - **Groups:** `publish`, `optIn`, `deploy`, `deps`, `history`, `lose`, `state`, `bundle`, `hookConfig`, `installer`. Each hit carries the `argv` it matched, after keywords, `NAME=value` and launchers were removed.
   - **Scan:** one pass that knows quotes, backslash, comments, heredocs (body dropped), `<<<` (not a heredoc) and backslash-newline (dropped, also inside double quotes). `$( )` and backticks, also inside double quotes, are scanned as commands of their own, to 20 levels. `>&word` is a file target unless `word` is digits or `-`.
   - **Nested shells:** `sh -c "script"` is scanned. When the words after `-c` are already split, as in a joined Codex argv array, they are read as one command and not scanned again.
   - **Verbs** match at the first positional words, after the listed value options. Exceptions: `yarn workspace X` and `yarn npm` are skipped, `gcloud alpha|beta` is skipped, `mvn` and `gradle` match any goal. Triggers by option: `docker … --push`, `vercel --prod`, `gh api … /merge` with method PUT. `--dry-run` and `--help` never hit.
   - **Protected paths** are judged by text. Paths under `~`, and absolute or `../` paths that resolve outside the repo never hit (a `../` path after a `cd` is judged by its text), except inside `protectedRoots`. Under `.swarm/` only the directory itself, `current`, `archive` and `config.json` are protected. `.claude` and `.codex` are protected as a whole only against removal and renaming; copies into them are judged by file name.
   - **Write targets:** `cp`, `copy`, `install` and `rsync` write their last argument or `-t DIR`; `dd` writes `of=`; the script argument of `sed -i` and `perl -i` is not a target.
   - **Moved:** once `cd`, `pushd`, `popd`, `git checkout|switch` or `gh pr checkout` appears in a command, every later hit carries `moved: true`, and a push without a branch name has an unknown target, so it asks. Nothing tracks which directory or branch. `git checkout … -- <file>` does not count.
   - **Index-only git:** `git rm --cached` and `git restore --staged` write no file.
   - For protected paths, **`cd`** is followed only into a path that names `.swarm`, `.claude`, `.codex` or `.agents`.
   - **Forms denied today and dropped on purpose:** test-skipping flags, `dotnet restore`, dependency commands with `--dry-run`, and publish commands with `--dry-run`.
3. **Order in `guardV3`:** file-tool checks as today → `bundle`, `hookConfig` `[E_BUNDLE_WRITE]` → `state` `[E_STATE_WRITE]` → every `optIn`, `publish` and `deploy` hit through `publishDecision`: the first `deny` returns at once, an `ask` is kept and returned only if no later check denies (`optIn` is denied also when `paths` is null) → while `currentDir` exists: `history`, `lose` `[E_HEAD_MOVED]`, `deps` `[E_PUBLISH_BLOCKED]`, `installer` `[E_BUNDLE_WRITE]`, corrupt `run.json` `[E_STATE_CORRUPT]` (a file edit, or a `writes` entry that resolves inside the repo), then the role block.
   - `decide()` sets `ctx.canAsk`: true for agy, and for claude when `permission_mode` is `default`, `acceptEdits`, `plan` or `auto`. `guardV3` adds `isRootSession`. `decide()` returns every verdict that is not `pass`.
   - `repoRoot` and `cwd` (the payload's) are real paths; `protectedRoots` holds the bundle root as given and its real path.
   - Deleted: `readShellWord`, `extractShellTargetTokens`, `collectShellWriteTargets`, and the uses of `executedText`, `firstRuleHit`, `ALWAYS_RULES`, `SWARM_RULES`, `findDependencyMutation`. `V3_HISTORY_RE` stays exported (a test pins it).
   - Every message holds the matched command, cut to 120 characters, and what to do instead. Publish messages contain `[Law #5]`, which existing tests require.
4. **`publish.mjs`.** `reference-publish.mjs` is the normative text: `publishDecision({group, argv, moved}, {paths, cwd, env, bundleRoot, runExists, canAsk})` → `null` or `{verdict: "ask" | "deny", reason}`, `pushTargets(argv, {branch})` → a set of branch names that may hold `UNKNOWN`, `readPublishConfig(paths, bundleRoot)`. Nothing is taken from the `v3-p5` module.
   - Order: `optIn` → deny; run exists → deny; no `.swarm/` → pass; opt-in or mode `allow` → pass; a push whose targets are all known and unprotected → pass; otherwise ask, or deny when `canAsk` is false.
5. **Allowed existing-test edits** (a test author tries them first and lists any exception before `review start`)
   - `tests/v3/guard.test.mjs`: the v2.2 block at `:232-249` is re-expressed on a v3 ACTIVE run; TC-10 (`:395`) leaves out `bash-law5-deny`, asserted separately with `[E_PUBLISH_BLOCKED]`. The other subtests pass unedited with the reference.
   - `tests/hooks.test.mjs`, `tests/guardrails-v22.test.mjs`, `tests/fixtures/{claude,codex}/doc-sourced-contracts.json`: start from the `v3-p5` versions. The temp directories of `tests/hooks.test.mjs` and `tests/doc-contracts.test.mjs` get `git init` and `.swarm/`; the latter file is edited for that only. In `hooks.test.mjs` the agy and codex cases push `origin main`, and the agy case expects `force_ask`. They already drop the v2.2 activation, roles and session cases. Remove the TC-05 exemption that branch added.
   - `tests/models.test.mjs:192-256` (start from `v3-p5`), `tests/state.test.mjs:110,114,144` (length of `commandAllowlist`), `tests/sync-adapters.test.mjs:163,177,353,366,501,502,597`, `tests/plan.test.mjs:241,243`: pins on the deleted scripts in prompts.
   - `tests/policy-core.test.mjs`, `tests/templates.test.mjs` and `spec/**` are not edited. `policy-core.mjs` stays until P6-AC7.
6. **Prompts (AC-7):** minimal edits; P6-AC2 does the rewrite. Replace `check-plan` with `d3n-swarm plan check <dir>`, `check-task` with `d3n-swarm spec check <spec dir>`, and `check-close` with `d3n-swarm close`. Reviewers write no `Reviewed-Diff` line, because the CLI binds the fingerprint at `review start`. Remove the two dead regexes from each reviewer's `commandAllowlist`. In the two reviewer prompts, delete the `check-plan` and `--fingerprint` steps instead of replacing them: their allowlist would deny the new command, and the orchestrator runs `plan check` before it asks for an audit.
7. **Order of work:** tests red first → `rules` → `guard` → `tests-legacy` and `prompts`. Tasks stay `running` until all reviews pass. `deps` are empty for that reason.

## Test Matrix
- **TC-01 (null/empty):** empty string, spaces, `;;`, an unterminated quote, a heredoc without an end → no group, no throw.
- **TC-02 (corpus):** every `rows` and `codexRows` entry × idle and ACTIVE, one assertion per entry with the command in the message.
- **TC-03 (publish matrix, claude and codex payloads):** repo {no `.swarm/`, no config, `allow`, own `protectedBranches`, broken, oversized, symlinked config} × opt-in {on, off} × {idle, run} × {push main, push feature, bare push, `$B`, `gh pr merge`, `npm publish`, `terraform apply`}; the agy payload too; root, subagent and `SWARM_ROLE`; each claude `permission_mode`, an unknown one and none. Assert the rendered output, not only the verdict. Branchless pushes on `main` and on a feature branch: from a subfolder → by the current branch; after `cd`, `pushd`, `popd`, `checkout`, `switch` or `gh pr checkout` anywhere earlier in the command, also inside `( )`, `$( )` or `bash -c` → ask.
- **TC-04 (scale):** a 100 KB heredoc, 200 segments, and 100 KB of repeated `(`, `$(`, backticks, quotes, `/`, or zeros after `perl -`: ≤ 100 ms each, no throw.
- **TC-05 (data positions):** table rows inside commit messages, heredocs, `grep` patterns and `echo` strings → pass.
- **TC-06 (recovery):** corrupt `run.json` denies `echo bad > src/app.js` and passes `git status` and `cp /tmp/a /tmp/b`; a guard exception denies while a run exists and passes when idle.
- **TC-07 (wiring):** a v2.2 `SHARED_MEMORY.md` with `Status: ACTIVE` changes no verdict; agy PostToolUse with no run creates no file.
- **TC-08 (PAUSED):** root orchestrator file write to `current/reviews/spec.md` → deny; to `src/a.js` → pass.
- **TC-09 (prompts):** no deleted script name in the five prompt files or their claude, codex and generic exports.

## NFR & Performance Budget
- Expected Data Scale: commands up to 100 KB.
- Performance Budget: AC-8; at most one extra git spawn (current branch), only for a push without a branch name, run in the payload's `cwd`.
- Verification Layer: integration through `decide()`, plus spawned `hook-claude.mjs` for timing.

## Out of Scope
- Spellings in `knownLimits` and others like them.
- The run-state seal (P5b).
- A native ask for Codex and OpenCode (ADR-0018 "Later").
- Deleting `evaluate()`, `policy-core.mjs`, `shell.mjs` and other v2.2 modules, and `resume.mjs` / `archive-run.mjs` (P6-AC7).
- Letting reviewers run `node --test`, and shell writes by paused subagents. Both stay as they are today.
- `spec/**`, README and other prose about the old flow (P6-AC2).

## Audit answers (rev 1 → rev 2)
| Finding | Answer |
|---|---|
| Codex publish detection lost | section 2 "Nested shells"; `codexRows` |
| `tests/state.test.mjs` not owned | section 5; `tests-legacy` globs |
| `inspect` result too thin; `publish.mjs` exports open | sections 2 and 4 |
| No command table | `reference.mjs` |
| Verb matching blocks ordinary commands | section 2 "Verbs"; rows added |
| Heredoc inside `"$( )"` | section 2 "Scan"; rows added |
| Path rules block ordinary commands | section 2 "Protected paths"; rows added |
| `Law #5` text pinned | section 3 |
| Self opt-in no longer denied | group `optIn`, AC-4 |
| Reviewer prompt would order a blocked command | section 6 |

## Audit answers (rev 3 → rev 4)
| Finding | Answer |
|---|---|
| Line continuation hides a command | section 2 "Scan"; rows added |
| Push after a branch or directory change | replaced in rev 5 |
| `v1` and `tag v1` pushes pass | `reference-publish.mjs`; rows added |
| Allowed test edits not sufficient | section 5, tried in a scratch clone |
| `git rm --cached .claude` denied | section 2 "Index-only git"; rows added |
| Minor: `../` paths, `git push -n`, opt-in missing in the spec | section 2; rows added; spec P5-AC4 |

## Audit answers (rev 4 → rev 5)
| Finding | Answer |
|---|---|
| C1 `cd` forgets a branch change; C2 `cd` leaks out of a subshell; I2 `checkout <file>` | tracking removed; section 2 "Moved"; rows added |
| I1 two `cd` steps into a protected directory pass | section 2 "Protected paths"; rows added |
| Minor: `restore -S`, `git -C . checkout`, 1.7 s on repeated `cd` | fixed in `reference.mjs`; rows added; 27 ms |

Further findings on the rules become corpus rows during the run. The plan itself is audited again only after a Critical finding.

## Open Questions
None.
