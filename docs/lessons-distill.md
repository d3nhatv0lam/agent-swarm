# Approved distilling table

Approved by the user on 2026-12-23. Numbers are positions in `docs/LESSONS.md` before the first edit. Procedure: `spec/DISTILL.md`.

| # | lesson | action | target | reason | status |
|---|---|---|---|---|---|
| 1 | Wall-clock p95 tests flake when the machine is loaded: compare against base with an … | `keep` | - | still holds | done |
| 2 | A worker's "done" is a claim: a hook may have denied the edit. Open the changed file … | `prompt` | agents/orchestrator.md, skills/agent-swarm/SKILL.md | repeats for the orchestrator | done |
| 3 | Test hook changes in a live session on each harness, with the user's other plugins on: … | `keep` | - | still holds | done |
| 4 | Test a new build next to a global install without touching it: overlay the plugin … | `merge` | lesson 15 | same subject | done |
| 5 | Briefs for cheap builders must quote the real signatures of the helpers to reuse; … | `remove` | - | covered by code-agent rule 1 and Contracts in d3n-plan-intake | done |
| 6 | Headless CLI workers auto-deny permission prompts and `mcp` tools and may abort the run: … | `keep` | - | still holds | done |
| 7 | Reviewers whose allowlist blocks `node` return bypass findings as reasoned-only; the … | `prompt` | agents/orchestrator.md, skills/agent-swarm/SKILL.md | repeats for the orchestrator | done |
| 8 | Never chain `cd <dir> && …` in agent shell commands; a failed `cd` runs the rest in the … | `keep` | - | still holds | done |
| 9 | Widening a frozen name list (e.g. `LOOSE_SKILL_NAMES`) also widens every consumer's … | `merge` | lesson 48 | same subject | done |
| 10 | Long runs can lose a session to quota mid-phase: update `.swarm/CHECKPOINT.md` at every … | `remove` | - | CHECKPOINT.md is not used by any code or prompt; v3 keeps the state in run.json | done |
| 11 | Any tool a restricted role may run on a path it chooses (e.g. `--repo <dir>`) must pin … | `check` | tests/v3/repo-config.test.mjs | exists; seen failing when the guard no longer refuses git outside the repo | done |
| 12 | Mode B `claude -p` reviews must pass `--allowedTools` so non-interactive Claude does not … | `merge` | lesson 6 | same subject | done |
| 13 | When an installed file moves, list everything that points at it before deleting the old … | `keep` | - | still holds | done |
| 14 | When the CLI returns a new field that a prompt tells agents to use, print it in the … | `keep` | - | still holds | done |
| 15 | To test a branch build of a CLI in a live session, bind it over the installed one for … | `keep` | - | still holds | done |
| 16 | A review finding and a worker's "the test goes red" are claims. Before you pass them on, … | `prompt` | agents/orchestrator.md, skills/agent-swarm/SKILL.md | repeats for the orchestrator | done |
| 17 | Before building a benchmark for a prompt, pilot it with a one-sentence prompt on a few … | `keep` | - | still holds | done |
| 18 | When a prompt benchmark hides its answers, run the reviewer in a sandbox without the home … | `keep` | - | still holds | done |
| 19 | Before building a benchmark that compares two prompts, run a few cases with the weaker … | `merge` | lesson 17 | same subject | done |
| 20 | Run each read-only command from every place an agent may call it, such as a linked … | `keep` | - | still holds | done |
| 21 | When a rule limits a role to "read-only" commands, test the options of each allowed … | `keep` | - | still holds | done |
| 22 | Before pinning "allowed existing-test edits" for a new gate, have a test author try them … | `merge` | lesson 48 | same subject | done |
| 23 | A negative-match fixture must not contain the forbidden token anywhere, including its own … | `keep` | - | still holds | done |
| 24 | When a plan changes a rule that fixtures feed (e.g. skill ownership), grep every fixture … | `merge` | lesson 48 | same subject | done |
| 25 | When an AC says "`npm test` passes 100%" but a known platform-specific failure predates … | `keep` | - | still holds | done |
| 26 | Reviewer verdict files must follow the parsed format exactly (no extra sections); run … | `remove` | - | check-close.mjs no longer exists; close checks the format | done |
| 27 | Spec-first tests written in parallel with code guess every output the AC does not pin … | `keep` | - | still holds | done |
| 28 | Policy deny tests should assert the verdict plus a set of acceptable reasons; an earlier … | `keep` | - | still holds | done |
| 29 | Source-scan invariants must use word-bounded regexes (`/\.swarm\b/`), not … | `keep` | - | still holds | done |
| 30 | Installer tests running inside an ACTIVE swarm repo must copy `BUNDLE_ITEMS` into a temp … | `remove` | - | verify runs the installer tests while a run is active, so a violation shows at once | done |
| 31 | Check every TC-xx sentence literally against test assertions (e.g., done `code-agent` vs … | `prompt` | agents/test-agent.md | work of one role; the INV-05 part belonged to an old spec | done |
| 32 | Get an independent review of direct edits too, before asking for a merge: in PR #18 it … | `keep` | - | still holds | done |
| 33 | To get a real review FAIL in a live test, finish the tasks by script with code that … | `keep` | - | still holds | done |
| 34 | When the order of writes is a safety rule, test it by making one write fail and checking … | `keep` | - | still holds | done |
| 35 | Test a hook's `ask` in every approval mode of each harness: Antigravity with … | `merge` | lesson 3 | same subject | done |
| 36 | A question that asks for approval must show the whole change or be refused: cutting long … | `check` | tests/v3/repo-config.test.mjs | exists; seen failing without the length limit | done |
| 37 | When a guard skips a prefix to find the real command, test it with a quoted script, no … | `keep` | - | still holds | done |
| 38 | When testing instruction text, also assert the sentences that lead from one step to the … | `keep` | - | still holds | done |
| 39 | When a prompt describes a flow that can be resumed, walk through it as a new session that … | `keep` | - | still holds | done |
| 40 | When a setting becomes the default for a missing value, "missing" must mean valid and … | `keep` | - | still holds | done |
| 41 | A fixed list of what an account offers goes stale when the user switches accounts, not … | `remove` | - | the orchestrator prompts already look up agy models at use | done |
| 42 | A review of only the changed files is safe only if the previous review read everything: … | `check` | tests/v3/delta-review.test.mjs | exists; seen failing without the INCONCLUSIVE branch | done |
| 43 | Before choosing an install location, check it against the rules that protect it: a bundle … | `check` | tests/v3/local-install.test.mjs | exists; seen failing with the old install location | done |
| 44 | Evidence must be bound to everything it proves (content, command, plan, base): clear or … | `keep` | - | still holds | done |
| 45 | An empty work list must not pass a gate by default: when the schema guarantees at least … | `merge` | lesson 40 | same subject | done |
| 46 | Security guards must list only data-only positions where literals may be stripped, … | `keep` | - | still holds | done |
| 47 | A gate that reads a JSON file must validate it against its schema first; defaulting a … | `merge` | lesson 40 | same subject | done |
| 48 | When rewriting a skill, expanding a frozen constant or deleting a file, search the whole … | `keep` | - | still holds | done |
| 49 | `[plan-audit]` cannot execute new validators; dry-run them against the live task folder … | `keep` | - | still holds | done |
| 50 | Allowlist exemptions must match the command exactly as typed (single line, anchored … | `merge` | lesson 46 | same subject | done |
| 51 | Any relaxation of an enforcement layer (e.g. paused runs) must be specified as "skip … | `keep` | - | still holds; drop the name of a function that no longer exists | done |
| 52 | In shell redirect parsing, `>&word` is fd duplication/close only when `word` is digits or … | `check` | tests/v3/guard.test.mjs, tests/v3/p4/proc-lock.test.mjs, tests/v3/state.test.mjs | exists; seen failing for each of the four rules | done |
| 53 | Treat `ENOTDIR` alongside `ENOENT` as deleted in file hashing/fingerprinting (for … | `check` | tests/v3/tasks-reviews-amend.test.mjs, tests/v3/delta-review.test.mjs | exists; seen failing for both rules | done |
