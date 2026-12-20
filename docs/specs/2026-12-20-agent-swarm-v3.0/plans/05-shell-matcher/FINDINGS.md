# Plan 05 (shell matcher): findings from an aborted run

> Status: **ABORTED** by user decision, 2026-12-20. The hook architecture will change. Plan 05 was not closed and has no `handover.md` on purpose.
> Run `05-shell-matcher-20261220T105427Z`, base `474d4b6`, branch `v3-p5`. The code on this branch is work in progress: its last `npm test` was green (367/367), and all three final reviews are FAIL.

How to read the evidence. **base** is commit `474d4b6`; **P5** is the code on this branch. "Run" means `decide()` was executed on both trees; "read" means a reviewer traced the code and nobody executed it. `<state>` stands for `.swarm/current/run.json`.

## 1. Summary

- P5 replaced the regex hook with an argv matcher (`shell.mjs`), a raw-text fallback for what the matcher cannot parse (`guard-v3.mjs`), and publish protection on argv (`publish.mjs`).
- Seven spec reviews, one quality review and one security review ran to a verdict. All are FAIL. Each spec review found new problems, and several fixes opened new ones.
- Final state on the 91 everyday commands in `corpus/daily.json` while a run is ACTIVE: **P5 wrongly denies 10, base 1**. One of them is the normal way to run tests (`timeout 120 npm test 2>&1 | tail -5`).
- On the 36 must-deny commands there: **P5 lets 6 through, base 12**. Publish detection did improve.

## 2. Open defects 1-6 (final reviews)

All verdicts in this section were run, except where marked.

| # | Defect | Example | base | P5 | Severity |
|---|---|---|---|---|---|
| 1 | `2>&1` / `>&2` read as a write with no target, when the command is not fully parsed (`$VAR`, `for`, `timeout`, `$?`) | `timeout 120 npm test 2>&1 \| tail -5` (ACTIVE) | pass | **deny** | Important, regression, very common |
| 1b | Same cause, as a state write | `ls .swarm/current 2>&1 \| head; echo $?` (also idle) | pass | **deny** | Important, regression |
| 2 | `>` inside quotes, a heredoc or `[[ ]]` read as a redirect when the next word holds a `$` | `echo "$a -> $b"`; `for f in src/*.js; do echo "=> $f"; done`; `[[ $a > $b ]] && echo yes` (ACTIVE) | pass | **deny** | Important (quality) / Minor (spec), regression, common |
| 3 | Publish or PR merge with an option before the subcommand, when the command is not fully parsed | `gh -R o/r pr merge $N`; `npm -w $p publish`; `pnpm -r publish --tag "$TAG"`; `mvn clean deploy -Drevision=$V`; `kubectl -n prod apply -f "$F"` | pass | pass | Important, old gap |
| 4 | Publish forms missing from the argv table | `pnpm -F pkg publish`; `yarn workspace pkg publish`; `docker compose push`; `docker build --push -t o/r:1 .`; `gh release new v1.0`; `gh api -X PUT repos/o/r/pulls/5/merge` | pass | pass | Important, old gap |
| 5 | Git forms that are not recognised | `git subtree push --prefix=dist origin main`; `git -C $(git rev-parse --show-toplevel) push origin main`; the same with `commit -m x` during a run | pass | pass | Important, old gap |
| 6 | Deleting or replacing the directory that holds the hook config, which switches the guard off | `rm -rf .claude`; `rm -rf .claude/*`; `mv .claude .claude.bak`; `rm -rf .codex`; `mv settings.json .claude/` | pass | pass | Important, old gap |

Also denied by P5 while ACTIVE, as Plan 05 AC-5 prescribes: a write to a loop variable, such as `for f in src/*.js; do sed -i 's/a/b/' "$f"; done`. Base passes it. It is a normal command, so the new design has to decide this again.

## 3. Known limits

### 3.1 Recorded in `plan.md` Out of Scope

| # | Form | Example | base | P5 | Severity | Evidence |
|---|---|---|---|---|---|---|
| L1 | `cd` inside an `npx -c` string | `npx -c "cd .swarm/current && rm run.json"` | pass | pass | known limit | run |
| L2 | `~+` | `echo x > ~+/<state>` | pass | pass | known limit | run |
| L3 | Abbreviated long option | `cp --target-dir=.swarm/current run.json` | pass | pass | known limit | run |
| L4 | Outside-repo write behind some `cd` forms, or `~user` (ACTIVE) | `npx -c "cd /opt && touch x"`; `echo x > ~root/x` | pass (rule is new) | pass | known limit | run |
| L5 | zsh operators `&>!`, `&>>!`, `>&!` | `echo x &>! <state>` | deny | **pass** | Minor by the user's rule | run |
| L6 | Write commands outside the Contracts §2 list | `rename run old <state>`; `pwsh -c "ri <state>"`; `pwsh -c "sc <state> x"` | deny | **pass** | Minor by the user's rule | run |
| L6b | The `cmd` form of L6 | `cmd /c "ren .swarm\current\run.json x"` | pass | pass | Minor | run |
| L7 | Unknown launcher | `fakeroot rm <state>`; `gtimeout 5 rm <state>` | deny | **pass** | Minor by the user's rule | run |
| L8 | Second text splitter outside `shell.mjs` | `splitRawScopes`, `expandBraces` | n/a | n/a | Minor, structure | read |
| L9 | Reviewer calls the CLI through `~` | `node ~/<bundle>/scripts/swarm.mjs status --json` | deny | deny | Minor | read |
| L10 | Unused `roles.json` fixture write removed from `tests/worktree.test.mjs`, beyond Contracts §6 | n/a | n/a | n/a | harmless | read |
| L11 | Quoted string for `eval` / `trap` | `eval 'rm <state>'`; `trap 'rm <state>' EXIT` | pass | pass | Minor | run |
| L12 | Moving the repo root while idle | `mv <repo> /tmp/moved-away` | pass | pass | Minor | run |
| L13 | Prefixes that the last fix round lost | `command -p rm <state>`; `coproc rm <state>` | deny | **pass** | Minor by the user's rule | run |

L4 as written in `plan.md` also lists a `cd` after a shell keyword or `{`. The final code denies both examples given there (`for x in 1; do cd /opt; touch x; done` and `{ cd /opt; echo x > f; }`), see `corpus/results/review4-findings.txt`.

### 3.2 Found, never recorded in the plan

| Form | Example | base | P5 | Severity | Evidence |
|---|---|---|---|---|---|
| Long push options, with the opt-in on | `git push --quiet origin feat`; also `--verbose --progress --no-tags --porcelain --signed --thin --ipv4 --no-force-with-lease --recurse-submodules=check` | pass | **deny** | Minor (Contracts §3 lists only the short forms) | run |
| `cd` that did not take effect | `cd src \| cat; echo x > ../out.txt` (ACTIVE); also `cd src &`, `cd nope`, a function that is never called | pass (rule is new) | pass | Minor | run |
| `cd` inside `eval` | `eval 'cd src'; echo x > ../src/a.js` (ACTIVE) | pass | **deny** | Minor | run |
| State path typed relative to another directory | `cd src; rm -rf .swarm/current` | pass | **deny** | deliberate: checked against every directory seen | run |
| Glob over the state directory | `rm -rf .swarm*` | pass | pass | Minor | run |
| Reviewers may not use wrappers | `bash -c "git status"` as a reviewer | pass | **deny** | prescribed by AC-3; may block almost all reads of a Codex reviewer if Codex sends `bash -lc "…"` (not verified) | run |
| History command in dry-run mode | `git commit --dry-run` (ACTIVE) | deny | deny | old behaviour | run |
| Code given to an interpreter by heredoc | `python3 - <<'EOF'` with a write in the body | not run | pass | Minor | read |
| Exponential regex on a long run of zeros | `perl -000…0z x` (about 40 zeros) hangs the hook | not run | hangs | Minor | read |
| Guard exception while idle returns PASS | see security review | not run | pass | Minor | read |
| `git rev-parse` fails, so all state rules are skipped | `rm /repo/<state>` from `/tmp` on Codex / Antigravity | not run | pass | Minor | read |
| Bare push with another upstream, opt-in on | `git push` on `feat` tracking `origin/main` | not run | pass | Minor | read |
| Publish tools outside the table | `uv publish`; `poetry publish`; `gem push x.gem`; `npx changeset publish` | not run | pass | Minor; the security review says the user should decide | read |
| macOS `sed` | `sed -i '' '/foo/d' src/a.js` (ACTIVE) | not run | deny | Minor | read |
| Copy from outside the repo | `cp /tmp/shot.png docs/` (ACTIVE) | not run | deny | prescribed by Contracts §2 | read |
| `git branch` with any arguments for the security role | `git branch -D feat` | not run | pass | Minor, `agents/security-agent.md:12` | read |

Other notes:
- A few legacy cases for `fast-executor` and for an empty `docs-agent` allowlist were not ported to v3 tests (spec review 4).
- The hook latency tests (`tests/v3/perf*.test.mjs`, p95 limit 150 ms) fail now and then in the full suite. Two failing runs show p95 180.1 ms and 176.0 ms, with p50 58.6 ms and 72.1 ms. They passed in later runs of the same suite.
- P3 changed `glob.mjs` and `perm.mjs`, which P5 calls. If any P5 code is reused, re-run the tests on top of P3.

## 4. History of the rounds

Times are UTC on 2026-12-20. "Tests" is `npm test`. The root causes are the orchestrator's analysis, not a reviewer verdict. Code was not committed between rounds, so a defect cannot be bisected to a round; where the round is inferred, it says so.

| Step | What was changed | What it caused or left | Root cause |
|---|---|---|---|
| Build, 10:54-11:37 | New `shell.mjs`, `publish.mjs`, `guardV3`; v2.2 inputs removed. First full run 323/331, then 329/329 | 18 forms got through in the orchestrator's own probe (`git -P commit`, `rtk git push …`). Codex `git push` got through because an argv array was joined with spaces | The old regex matched a word anywhere; the new code looks at the first word of each segment. Every wrapper became a gap |
| Spec review 1, FAIL 11:46: 6 Important, 12 Minor | Round 1 (agy), 342/342 at 11:59: `A+=1`, `run-locked.mjs` unwrapping, `cd -`, `pushd`, unresolved targets denied while ACTIVE, push targets | **`cd src && mv a.js ..` wrongly denied** (found by review 3). **Origin of defects 1 and 2 (inferred):** this round made a target with `$`, and a redirect without a target, count as "unresolved, deny", on a path that splits text at every `&` and ignores quotes | Fail-closed rule added on top of a text splitter that does not know quotes or `>&` |
| Spec review 2, FAIL 12:04: 5 Important | Round 2 (agy), 347/347 at 12:20: shared launcher peeling (`uv run`, `pnpm exec`, …), `perl -0pi`, inline-code analyser, flags in data position | Launcher list and regex tables now exist in several files | Same gap as the build step (first word only), plus text patterns for code in other languages |
| Spec review 3, FAIL 12:24: 2 Important | Round 3 (Sonnet), 355/357 then 357/357 at 12:31: ancestor rule, brace expansion, `$PWD`, one shared git option regex | First attempt broke two existing conventions (state literal, `writeTargets` output), caught by tests | Shell expansion is being re-implemented piece by piece |
| Spec review 4, FAIL 12:36: 6 Important, 4 Minor | Round 4 (Sonnet), 361/361 at 12:44: `time A=1 rm`, `>!`, `--flag=value`, `git restore`, raw `sed` scripts. Limits L1-L4 recorded. The wrapper comparison was added: 836 regressions against base before the fix, 0 after | The comparison had no chains of several `cd` and no flags inside variables, so "0 regressions" hid the next Critical | Agreement on a generated list was taken as proof |
| Spec review 5, FAIL 12:55: 1 Critical, 3 Important, 2 Minor | Round 5 (Sonnet), 362/364 then 364/364 at 13:04: state checked against every directory seen, scopes on the raw path, test-skip flags in variables. The `cd` comparison with real bash was added | First attempt denied `(cd /tmp && ls); echo x > src/a.js`, caught by tests | The current directory after a subshell, pipe or `\|\|` cannot be known from text; the state check trusted the guess |
| Spec review 6, FAIL 13:15: 3 Important, 5 Minor | Round 6 (Sonnet), 365/367 at 13:23, 367/367 at 13:34: `open('app.log')`, `cp x ~/`, `grep "install"` in a loop. Limits L5-L13 recorded, then the code was frozen | **Opened `command -p rm` and `coproc rm`** (152 regressions in the comparison, accepted as L13). The worker declared a constant twice (syntax error) and lost `then X=1 rm`; both were fixed before the test run. The 2 red tests expected too much: one case came from the orchestrator's brief, one was added by the test worker; base passes both | "Any position" blocks normal commands, "first position" misses wrappers; each fix moves between the two |
| Final reviews 13:37-13:40 on the frozen code | none | Spec 3 Important, 2 Minor; quality 3 Important, 6 Minor; security 5 Important, 11 Minor | see below |

### Root causes across the rounds

1. **Two parsers.** A command with `$`, `for`, `timeout` or `$?` leaves the strict matcher and goes to a regex fallback. Everyday commands use these all the time, so the weaker path decides a large share of real traffic. Defects 1, 2, 3 and part of 5 are all on that path.
2. **Deciding effects from text.** Which file a command writes depends on quoting, expansion, the current directory, wrappers and other interpreters. Every round re-implemented one more piece of the shell.
3. **Fail closed plus "cannot determine" is a wrong denial.** AC-5 denies an unresolved target while ACTIVE, so each parsing weakness turns into a blocked normal command.
4. **No list of everyday commands until the end.** Tests and comparisons were built from bypass ideas. `2>&1` on the fallback path was missed by six spec reviews, 361+ tests and 63,984 generated cases. The 91-command list found it at once.
5. **The wrong bar.** Until the freeze, matching base on every input was treated as required. Base matches words anywhere in the text, so it denies much that an argv matcher will not.
6. **Reviewers could only read.** The hook denies them `node`, so each review traced different inputs by hand and found different problems. Findings did not converge to zero.

## 5. What to reuse and what to drop

This is the orchestrator's assessment; the new architecture is not decided yet.

| File | Reuse | Drop or redo |
|---|---|---|
| `corpus/` | All of it: the acceptance set for the new design (section 8) | - |
| `scripts/lib/publish.mjs` (580 lines, new) | The decision order, `readHookConfig` with fail-to-pr-only, `pushTargets` for refspecs, the argv table with defects 4 and 5 added | `rawPublishDecision` (defect 3); the copies of git option tables and `cmdBase` |
| `scripts/lib/shell.mjs` (497) | `parseCommand` for simple commands, as a helper: its `ok: false` is honest | `writeTargets` as the basis for denying; the sed/perl regexes (one is exponential) |
| `scripts/lib/guard-v3.mjs` (1804) | The role and run-state decisions (AC-5 table, AC-8 PAUSED table), checks on Write/Edit tool paths, reason codes | `collectRawTargets`, `splitRawScopes`, `expandBraces`, `createCwdTracker`, `recordWriteTarget` duplicates, `analyzeInlineCode`: all of the inference from shell text |
| `scripts/lib/policy-core.mjs` (1209) | Reviewer allowlist rules (`checkRoleCommands`), dependency-change detection on argv, removal of the v2.2 rules | Raw regex tables as a security boundary; `RAW_LAUNCHER_CMDS` next to `LAUNCHER_PREFIX_CMDS`; `INLINE_CODE_WRITE_OP` |
| `scripts/lib/run-hook.mjs` | Removal of `.hook-sessions.json`; fail closed while a run exists | Idle exceptions return PASS: decide again |
| `scripts/lib/state.mjs`, `lanes.mjs`, `plan.mjs` | Removal of `SHARED_MEMORY.md` / `roles.json` / checkpoint input; constants moved into `plan.mjs`. Independent of the matcher | `loadState` resolves presets on every call although nothing uses the result |
| `scripts/resume.mjs`, `scripts/archive-run.mjs` and their tests | The deletion (v2.2 only) | - |
| `agents/{spec,quality}-reviewer.md` | Removal of the `check-plan` / `check-close` allowlist lines | - |
| `skills/brainstorm/SKILL.md` | The note on publish mode | Adapt if the publish design changes |
| `tests/v3/p5/publish.test.mjs`, `paused.test.mjs`, `gone.test.mjs`, `coverage-p2.test.mjs` | Mostly; they describe policy, not parsing | Cases that pin raw-text behaviour |
| `tests/v3/p5/legacy-port.test.mjs`, `guards.test.mjs` | As a source of cases | Assertions on exact parsing results |
| `tests/v3/p5/matcher.test.mjs`, `perf-p5.test.mjs` | Only if `shell.mjs` stays | Otherwise drop |
| `tests/v3/p5/review-fixes{,2,3,4,5,6}.test.mjs` | As a source of inputs | The files: grouped by review round, with copied helpers |
| Edits to existing tests (`hooks`, `state`, `models`, `worktree`, `guardrails-v22`, `review`, `v3/guard`) | Those that follow the v2.2 removal. `review.test.mjs` is P3's version | `guard.test.mjs` `cp -r . backup-x`, if AC-5 changes |

## 6. Cost and time (measured)

Source: session logs and file times. Tokens are summed per API message. "Cache" is cache write / cache read.

| Who | Sessions | Output tokens | Cache write / read |
|---|---|---|---|
| Opus reviewers (8 spec sessions, 1 quality, 1 security) | 10 | 281,386 | 3,301,708 / 12,683,049 |
| Sonnet workers (rounds 3-6) | 4 | 137,661 | 1,121,581 / 7,552,064 |
| Orchestrator (Opus), up to 13:49 UTC, before this document | 1 | 211,759 | 785,196 / 40,963,933 |
| Haiku, permission probe | 1 | 424 | 17,077 / 40,387 |
| agy workers (build, rounds 1-2) | not measured | no data | no data; the individual quota ran out at about 12:17 UTC |

- The first of the eight spec sessions (ended 11:41) has no verdict here: the review was started again after the TC-05 plan change.
- Elapsed: run start 10:54:27, last verdict 13:40:36, so 2 h 46 min, including waits for user decisions.
- Three reviews have a measured duration: spec 6 took 7 min 15 s, quality 2 min 22 s, spec 7 took 2 min 45 s.
- Money cost: no data.
- Size of the change against base, without new files: 27 files, +2838 / -9671 lines. New: `publish.mjs` 580 lines, `tests/v3/p5/` 4865 lines.

## 7. Final reviews, verbatim

Copied unchanged from `.swarm/current/reviews/`, which git ignores. All three reviewed the same frozen content (`contentFp sha256:dfcf7c79eed4…`).

### 7.1 Spec

````markdown
# Review: spec
Verdict: FAIL
Reason: while a run is ACTIVE, every command on the raw (ok:false) path that contains `2>&1` is wrongly denied; some ordinary publish / PR-merge forms also get through.
Findings:
- [Important] scripts/lib/guard-v3.mjs:919 (with :999-1002 and :1623-1627) — `splitRawScopes` splits at every `&`, including the `&` of an fd dup. `2>&1` becomes a piece ending in `2>`; the dangling-redirect check at :999 pushes it to `unresolved`, and AC-5 denies `[E_OUT_OF_SCOPE] Shell write target cannot be determined ... (2>)`. Failing inputs, ACTIVE, any session including the root orchestrator: `timeout 60 npm test 2>&1 | tail -20`; `npm test 2>&1 | tail -5; echo "exit $?"`; `for f in a b; do node $f 2>&1; done`; `cmd "$X" > /dev/null 2>&1`. The same pieces set `hasWriteIndicator`, so PAUSED subagents, unmapped sessions and corrupt runs are denied for read-only commands too. Breaks AC-5 and Contracts §2 (`N>&M` with digits is a dup, not a write), AC-8 (read-only shell passes while PAUSED). The base splitter kept `>&` together (base shell.mjs `splitRawSegments`) and had no such deny, so this is a regression. Wrong denial of a commonly used command. Not a listed limit. No test under tests/v3/p5 has an fd dup on the ok:false path.
- [Important] scripts/lib/publish.mjs:341-347 (option table :263-266) — package publish gets through, idle without opt-in and also while a run exists: `pnpm -F pkg publish` (`-F`, the short form of `--filter`, is not a value option, so `pkg` is taken as the subcommand) and `yarn workspace pkg publish`. The fallback regex needs `pnpm publish` / `yarn publish` adjacent, so it misses too. Breaks AC-7 steps 1-2 and plan.json AC-7 ("WHILE a run exists, every publish command"). The base regex also missed them, but the plan's severity rule keeps a publish that gets through at Important.
- [Important] scripts/lib/policy-core.mjs:34-37 (used by publish.mjs:550-562) — on the ok:false path the `gh` and npm-family rules allow no option between the words; only the `git push` rule was extended. `gh -R o/r pr merge "$N"`, `gh pr -R o/r merge "$N"`, `pnpm --filter "$p" publish` and `npm -w "$p" publish` pass, idle and during a run. The same commands with a literal value are denied. A PR merge / publish that gets through (AC-7, R-010). AC-2 only asks for "today's regex" here and the base missed these too; graded by the plan's severity rule.
- [Minor] scripts/lib/guard-v3.mjs:988-998 — on the ok:false path a `>` inside double quotes is read as a redirect: ACTIVE `echo "$a -> $b"` is denied as an undeterminable target. AC-2 allows a fail-closed raw check, so not counted as a contract break.
- [Minor] scripts/lib/guard-v3.mjs:38-39 — `V3_HISTORY_RE` is still exported but nothing in the module uses it; AC-1 says it becomes the argv table (`HISTORY_SUBCMDS`).
Evidence:
- AC-1 -> scripts/lib/shell.mjs:354,479,496,497 (four exports); tests/v3/p5/gone.test.mjs:60
- AC-2 -> scripts/lib/guard-v3.mjs:1024-1030 (command position), :1430-1460 (raw path); tests/v3/p5/guards.test.mjs:76; broken for fd dups by finding 1
- AC-3 -> scripts/lib/policy-core.mjs:1081-1137,1159-1174; agents/{spec,quality}-reviewer.md frontmatter; tests/v3/p5/guards.test.mjs:238
- AC-4 -> scripts/lib/publish.mjs:544,576; tests/v3/p5/publish.test.mjs:389
- AC-5 -> scripts/lib/guard-v3.mjs:1585-1628; tests/v3/p5/guards.test.mjs:309; NOT met for findings 1
- AC-6 -> scripts/lib/run-hook.mjs:127-261, scripts/lib/state.mjs:141-159, scripts/lib/lanes.mjs, scripts/lib/plan.mjs:11-30; shell.mjs is 497 lines; resume.mjs and archive-run.mjs deleted
- AC-7 -> scripts/lib/publish.mjs:504-548, skills/brainstorm/SKILL.md:16; NOT met for findings 2 and 3
- AC-8 -> scripts/lib/guard-v3.mjs:1738-1801; tests/v3/p5/paused.test.mjs:56-304 (7 rows x 3 columns)
- AC-9 -> full15.log:423-429 (367 tests, 367 pass, 0 fail, 0 skipped), :295-296 (p95 tests pass)
- Contracts §3 -> scripts/lib/publish.mjs:145-261; tests/v3/p5/publish.test.mjs:49
- Contracts §6 -> `git diff 474d4b6` on tests/v3/guard.test.mjs, worktree, models, guardrails-v22 and fixtures matches the pinned edits; ports in tests/v3/p5/legacy-port.test.mjs and review-fixes2.test.mjs:424. The hooks, state and guardrails-v22 diffs were truncated in part by the shell wrapper
- TC-11 -> tests/v3/p5/coverage-p2.test.mjs:13,64,94
- Findings 1-3 -> traced by reading the code; not executed (the hook denies node to this role)
````

### 7.2 Quality

````markdown
# Review: quality
Verdict: FAIL
Reason: on the raw fallback path, common commands with `2>&1`, `>&2` or a quoted `>` before a `$` word are wrongly denied while ACTIVE, and publish / PR merge with global options gets through.
Findings:
- [Important] scripts/lib/guard-v3.mjs:919 (effect at :999-1002, deny at :1623-1627) — `splitRawScopes` splits at every `&`, also inside `2>&1` and `>&2`. The piece then ends in `2>`, the "redirect without target" test matches, and an unresolved write target is recorded. While ACTIVE this denies with `[E_OUT_OF_SCOPE] Shell write target cannot be determined ... (2>)`. Inputs: `timeout 60 npm test 2>&1 | tail -20`; `npm test 2>&1 | tail -5; echo "exit $?"`; `for f in tests/*.mjs; do node --check "$f" 2>&1; done`; `echo "$msg" >&2`. The same flag denies a PAUSED subagent, and turns on the protected-token scan (:1107-1131), so a read such as `cat .swarm/current/run.json 2>&1; echo $?` is denied `[E_STATE_WRITE]` even when idle. The fd-dup check at :993-994 is unreachable for this reason.
- [Important] scripts/lib/guard-v3.mjs:988-998 — the raw redirect regex ignores quotes, so a `>` inside a quoted string is read as a redirect. When the next word holds a `$`, the target is unresolved and the command is denied `[E_OUT_OF_SCOPE]` while ACTIVE. Inputs: `for f in agents/*.md; do echo "==> $f"; head -3 "$f"; done`; `echo "$a -> $b"`.
- [Important] scripts/lib/policy-core.mjs:34-36 (used by scripts/lib/publish.mjs:550-562) — on the raw path only the `git push` rule allows global options; the `gh`, npm/pnpm/yarn and docker rules need the subcommand right after the program name. Any `$` elsewhere in the command selects this path, and the command passes, idle and ACTIVE. Inputs: `gh -R "$REPO" pr merge 12`; `gh pr -R "$REPO" merge 12`; `for p in a b; do pnpm --filter $p publish; done`; `npm --prefix "$d" publish`. The parsed path denies the same commands with literal values. The old regex has the same gap and AC-2 asks for "today's regex", so this is not a regression; it is Important only because the plan's severity rule says so for a publish or PR merge that gets through.
- [Minor] scripts/lib/publish.mjs:77-81,192-197 — long forms `--quiet`, `--verbose`, `--progress`, `--porcelain` are not known, so `git push --quiet origin feat` with the opt-in is UNKNOWN and denied in pr-only, while `-q` passes. Contracts §3 lists only the short forms.
- [Minor] scripts/lib/shell.mjs:48, scripts/lib/publish.mjs:58, scripts/lib/guard-v3.mjs:137, scripts/lib/policy-core.mjs:111 — four copies of `cmdBase`, and they differ: the one in shell.mjs strips only `.exe`, the others also `.cmd`.
- [Minor] scripts/lib/guard-v3.mjs:59-62,107-112,229-239,797-849 — sed/perl regexes, the write-command list, glob-target normalising and in-place option parsing are repeated from scripts/lib/shell.mjs:23-26,40,414-423,447-466. scripts/lib/publish.mjs:65-75,90-143 likewise repeats the git option tables and subcommand scan of shell.mjs:42-44,468-477. A fix in one copy can miss the other.
- [Minor] scripts/lib/state.mjs:155 — `loadState` now resolves presets on every hook call (before: only when active), but always returns `active: false`, so `evaluate()` (scripts/lib/policy-core.mjs:1196-1199) returns PASS without using them. Wasted file reads on the hook path.
- [Minor] scripts/lib/guard-v3.mjs — 1,805 lines in one module that mixes the inline-code analyser, the cwd tracker, the raw fallback parser and the policy order. The first two findings sit in the raw parser, which has no unit tests of its own.
- [Minor] tests/v3/p5/review-fixes.test.mjs, review-fixes2..6.test.mjs — cases are grouped by review round, not by behaviour, and each file copies `claudeBash`, the deny check and the start-ACTIVE helper. No case covers `2>&1`, `>&2` or a quoted `>` on the raw path; tests/v3/p5/guards.test.mjs:274 and tests/v3/p5/matcher.test.mjs:430 cover fd dups only on the parsed path.
Evidence:
- All findings come from reading the code and tracing the inputs by hand; no command was executed against the guard, because the hook denies `node` to this role.
- fd-dup trace: `timeout` -> scripts/lib/shell.mjs:37,280 (ok:false) -> scripts/lib/guard-v3.mjs:1430-1443 -> :919-925 (split at `&`) -> :999-1001 (unresolved) -> :1623 (deny)
- quoted `>` trace: `for` -> scripts/lib/shell.mjs:36,239 (ok:false) -> scripts/lib/guard-v3.mjs:988-997 -> :677-689 (unresolved) -> :1623 (deny)
- raw publish trace: `"$REPO"` -> scripts/lib/shell.mjs:161 (ok:false) -> scripts/lib/guard-v3.mjs:1558-1561 -> scripts/lib/publish.mjs:556-562 (no rule matches, PASS)
- Full test log of this tree: /tmp/claude-1000/s/223948785062/scratchpad/full15.log:423-426 (367 tests, 367 pass, 0 fail)
- `git diff 474d4b620b9e127ea1c558fd2bc08b882d48ff12 -- scripts/lib/run-hook.mjs scripts/lib/state.mjs scripts/lib/lanes.mjs scripts/lib/plan.mjs agents skills` -> exit 0
````

### 7.3 Security

````markdown
# Review: security
Verdict: FAIL
Reason: plain publish, release, PR-merge and push commands get through (raw fallback and argv table), and `rm -rf .claude` / `cp settings.json .claude/` remove or replace the hook config.
Findings:
- [Important] scripts/lib/policy-core.mjs:34-36 (used by scripts/lib/publish.mjs:550-562 and scripts/lib/guard-v3.mjs:1557-1562) — When a command does not parse (any `$VAR`, `$(`, `#` or `( )`), publish detection falls back to regexes that need the tool and subcommand to be adjacent. The argv table accepts options between them; the regexes do not. Result is PASS, idle and during a run, in pr-only mode and without the opt-in. Inputs: `pnpm -r publish --tag "$TAG"`, `pnpm --filter @acme/ui publish --otp "$OTP"`, `npm -w packages/a publish --tag "$TAG"`, `gh -R o/r pr merge "$PR" --squash`, `gh pr -R o/r merge "$PR"`, `mvn clean deploy -Drevision=$V`, `./gradlew clean publish -Pversion=$V`. The same commands without the variable are denied (`gh pr -R o/r merge 5` is pinned at tests/v3/p5/publish.test.mjs:480). The deploy regex at :40 has the same gap (`kubectl -n prod apply -f "$F"`). Fix: on the raw path, split into rough segments and run `classifyPublishArgv` on their words, as `findDependencyMutationInRaw` already does for dependencies.
- [Important] scripts/lib/policy-core.mjs:24-31 — `GIT_VAL` stops at whitespace, so an unquoted substitution as an option value breaks the match. `git -C $(git rev-parse --show-toplevel) push origin main` does not parse, then misses the push regex in both the raw and unquoted text, and passes, also during a run. The history rule reuses the same fragment (scripts/lib/guard-v3.mjs:41-44), so `git -C $(git rev-parse --show-toplevel) commit -m x` passes during a run. The double-quoted form is caught.
- [Important] scripts/lib/publish.mjs:315-324 — Only the subcommand `push` counts as a git push. `git subtree push --prefix=dist origin main` gives subcommand `subtree`, returns null, and gets no fallback text because `git` is in `DATA_READER_CMDS` (scripts/lib/guard-v3.mjs:52-56, :1541). It pushes to a protected branch, idle or during a run.
- [Important] scripts/lib/publish.mjs:326-391 — Other plain forms of tools already in the table parse correctly and return "not a publish": `docker build --push -t o/r:1 .` and `docker compose push` (:375-391, only `push`, `image push` and `buildx build --push` are known); `yarn workspace foo publish` (:341-347, the first word `workspace` is taken as the subcommand, and the fallback regex needs `yarn publish`); `gh release new v1.0` (:335, `new` is gh's alias of `create`); `gh api -X PUT repos/o/r/pulls/5/merge` (:326-339, a PR merge).
- [Important] scripts/lib/guard-v3.mjs:1475-1477 — Hook configs are matched by exact path and the bundle by inside-or-equal. A parent directory is never matched, unlike `.swarm` (:1494-1496). `rm -rf .claude`, `rm -rf .claude/*`, `mv .claude .claude.bak` and `rm -rf .codex` pass and delete `.claude/settings.json` or `.codex/hooks.json`, which registers this hook. `cp /tmp/settings.json .claude/` and `mv settings.json .claude/` pass while idle and replace it, because the target is recorded as `.claude`. Removing a parent directory of the bundle passes the same way while idle. P1 plan (c) only names the exact entries, but spec.md:72 says writes to the hook configs shall be denied. Fix: deny non-additive writes to a strict ancestor, and for `cp`/`mv`/`install` into a directory also check `<dir>/<basename of source>`.
- [Minor] scripts/lib/shell.mjs:25-26 and scripts/lib/guard-v3.mjs:61-62 — Exponential regex. In `(?:0(?:…|[0-7]*)|l[0-7]*|…)*` a run of zeros can be split in 2^(n-1) ways. `perl -0000000000000000000000000000000000000000z x` (about 40 zeros) hangs `writeTargets` before any rule is decided. The hook is registered with `timeout: 10` (scripts/sync-adapters.mjs:352, :384); if the harness lets the call continue after a hook timeout (not verified here), everything in that command is unguarded. Minor because only a deliberate input does this, and a malicious agent is out of scope. Fix: `0[0-7]*(?![0-7])` and `l[0-7]*(?![0-7])`, or a character loop.
- [Minor] scripts/lib/guard-v3.mjs:988, :999, :1001 — `(?:\d+|&)?(?:>>|…)` is quadratic on a long digit run in a command that does not parse, e.g. `printf %s <100 KB of digits> > "$F"`. scripts/lib/guard-v3.mjs:1124-1131 also makes uncached realpath calls for every word times up to 32 directories, so a large unquoted heredoc containing `$` costs far more than the 150 ms budget.
- [Minor] scripts/lib/run-hook.mjs:252-257 — A guard exception while idle returns PASS, so publish protection fails open, while AC-7 resolves its own errors to pr-only. Possible trigger: `echo "$X" > {a}{a}…` with thousands of groups, through the per-group recursion in `expandBraces` (scripts/lib/guard-v3.mjs:885-888). With a run present it denies.
- [Minor] scripts/lib/run-hook.mjs:243-248 — If `git rev-parse` fails, `paths` is null and all state rules are skipped. On Codex and Antigravity the root comes from the payload directory (scripts/lib/normalize.mjs:216, :314), so `rm /repo/.swarm/current/run.json` issued from `/tmp` passes.
- [Minor] scripts/lib/policy-core.mjs:126-227 — Code given to an interpreter by heredoc is not inspected, only `-c`/`-e`: `python3 - <<'EOF'` with `open('.swarm/current/run.json','w')` in the body passes.
- [Minor] scripts/lib/shell.mjs:414-418 — A glob in the first path part becomes `.`, which is the allowed repo root: `rm -rf .swarm*`, `rm -rf .s*` and `rm -rf .claude*` pass.
- [Minor] scripts/lib/publish.mjs:214-218 — A bare `git push` is judged by the local branch name only (as Contracts §3 says). With the opt-in set, on `feat` tracking `origin/main` with `push.default=upstream`, it pushes to main.
- [Minor] scripts/lib/publish.mjs:309-457 — Publish tools outside the table pinned by AC-1/AC-7 pass: `uv publish`, `poetry publish`, `gem push x.gem`, `npx changeset publish`, `npx lerna publish`, `npx gh-pages -d dist`. Graded Minor only because the plan fixes the table to `ALWAYS_RULES`; under a literal reading of the severity rule they would be Important, so the user should decide.
- [Minor] scripts/lib/shell.mjs:447-465 — Wrong denial on macOS while ACTIVE: in `sed -i '' '/foo/d' src/a.js` the empty suffix is taken as the script, so `/foo/d` is treated as a file outside the repo and gives `[E_OUT_OF_SCOPE]`. Minor because the plan requires Linux only.
- [Minor] scripts/lib/shell.mjs:431-444 — While ACTIVE, `cp /tmp/shot.png docs/` is denied as an outside-repo write although the outside path is only read. Contracts §2 ("every non-option arg") requires this, so it is recorded for the handover.
- [Minor] agents/security-agent.md:12 — The read-only role's allowlist accepts `git branch` with any arguments, so `git branch -D feat` and `git branch -f main HEAD~3` pass. The plan does not list this file as changed.
Evidence:
- Method: findings come from reading the working tree and tracing each input by hand. No command, exploit or test was run by this review.
- Not done: `git diff 474d4b6…` was refused by the permission layer (plain form and `--stat`), so there was no diff or comparison with the base. Where a finding may predate this plan, that was not established.
- Read in full -> scripts/lib/{shell,guard-v3,publish,policy-core,run-hook,git,lanes,state,perm,normalize,glob,run}.mjs, plan.md. plan.json was not opened, and tests/v3/p5/** was only searched, apart from publish.test.mjs:455-514.
- Test log -> /tmp/claude-1000/s/223948785062/scratchpad/full15.log:423-426 -> 367 tests, 367 pass, 0 fail (the orchestrator's run; not repeated)
- Processes the hook spawns -> scripts/lib/git.mjs:64-105: fixed argument arrays, no shell, fsmonitor and hooks disabled; command text never reaches the arguments. A `cd` path from the command is used as the working directory only when it stays inside the repo (guard-v3.mjs:1354-1356, publish.mjs:205).
- Hook writes -> run-hook.mjs:127-225: only `.swarm/.sessions.lock`, a temp file and `sessions.json`; symlink, hard-link, size and forbidden-key checks present.
- Opt-in -> publish.mjs:544, :576 read only the hook process environment; an assignment in the command text is ignored.
- Config errors -> publish.mjs:30-56, :459-471: a symlinked, oversized or invalid config and a failed `git remote` all give pr-only. A corrupt run.json blocks writes (guard-v3.mjs:1709-1726).
- Roles -> perm.mjs:38-69: an unknown `SWARM_ROLE` or unmapped subagent resolves to null, and its writes are denied (guard-v3.mjs:1749, :1762, :1780, :1787). Reviewer rules reject env assignments, wrappers, redirects and unparsed commands (policy-core.mjs:1155-1174).
- Secrets -> deny reasons repeat only the caller's own command or path; no environment or config values are included.
- Regexes -> `GIT_GLOBAL_OPTS`, `RAW_GIT_DESTRUCTIVE_RE` and `INLINE_CODE_WRITE_OP` read for ambiguity; no exponential case found there.
- Known limits 1-13 in the plan's Out of Scope were checked against each finding; none is counted here.
````

## 8. Corpus

| File | Content |
|---|---|
| `corpus/daily.json` | 91 everyday commands that must pass and 36 write or publish commands that must be denied, each with the verdict of base and P5, idle and ACTIVE. Plain data, independent of the hook |
| `corpus/compare.json` | Lists behind the comparison: 118 commands that must be denied, 68 that must pass, 86 wrappers (shown around `rm x`), 70 `cd` prefixes |
| `corpus/scripts/` | The scripts that run both trees. They call `decide()` in `scripts/lib/run-hook.mjs` and `tests/v3/helpers.mjs`, so they need changes if that interface changes |
| `corpus/results/` | Their output on the final P5 code |

Run from the repo root, with `OLD_TREE` pointing to an extracted `git archive 474d4b6`: `OLD_TREE=<dir> node <corpus>/scripts/daily.mjs`. `NEW_TREE` defaults to the current directory. `npm test` does not pick these files up.

Suggested bar for the new design: every `expect: "pass"` row passes in both run states, and every `expect: "deny"` row is denied. Three pass rows need a decision first and carry a `note`: the two loops that write to `"$f"`, and `git commit --dry-run`. `wrapper-compare.mjs` is a source of ideas, not a pass condition.
