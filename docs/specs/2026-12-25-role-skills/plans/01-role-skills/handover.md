Outcome: closed
Run: 01-role-skills-20261225T032829Z
Base: 788ee59eef3e8c6c30d00219d4a6c078d725890e

# Handover: 01-role-skills

## Result

- `skills` in `.swarm/config.json` lists skill folders per role. Workers find them in `task brief`, reviewers in `review start`. `start` warns about a folder that is not found, and the run goes on.
- A reviewer does not get a skill that changed since the base of the run, or when git cannot tell.
- One helper, `scripts/lib/skills.mjs`. The hook rules, `run.json` and `plan.json` did not change.

## Verification

- `d3n-swarm verify`: 3107 pass, 0 fail, 1 skipped (Windows only). An earlier run failed once in `powershell-tool.test.mjs` (105.7 ms, a wall-clock limit). The hook files are unchanged and the test passed four times alone, so it was the load of the machine.
- Design challenge: 3 Important and 1 Minor finding, all fixed. Plan audit: 5 findings fixed, 1 rejected (it assumed that `task done` runs the tests).
- Reviews: `spec` PASS; `quality` FAIL, then PASS, with a second `spec` PASS after the fix. Fixed: a retargeted symlink, a submodule or a nested repository above the skill folder was not seen as a change.
- 17 conditions were broken one at a time in a copy. 16 made a test fail; the last one (a linked folder whose `SKILL.md` is a link elsewhere) got a test. Run again after the fix, no broken condition stayed green; one of the 17 no longer applied to the new code.
- The process of the last `quality` review was stopped by its time limit after it had written its complete verdict.
- Not run: Windows and macOS (file symlinks in the new tests have their first Windows run in CI), Codex CLI.

## Open points

- Whether agents follow a listed skill is an instruction, not a check.
- A worker can change a skill that another worker reads, if its globs allow it.
- Skills in an ignored folder are not checked for changes.

## Docs

Docs: README.md, CHANGELOG.md, docs/BACKLOG.md, spec/SWARM_SPEC.md

## Pitfalls & Lessons

- The contract said "a changed path equals or lies under the folder". Git reports a symlink, a submodule and an untracked nested repository only as their own path, so a change above the folder was missed. The contract and its tests had the same gap.
- The first Windows run in CI failed: git follows a junction there, and two files of the same size from the same second count as unchanged. Give the two sides of such a test different sizes. A skill swapped that way on Windows would be missed too.
- A test that edits files outside the task globs must do so after `task done`, or R-020 refuses it.
- `agy` in headless mode: a 76 KB prompt and free tool use ran into the time limit, small prompts with the text included took 18 to 37 s. Workers and reviewers ran without skipping permissions: `--no-server`, `--settings` with a list of allowed commands, and `SWARM_ROLE` and `SWARM_TASK` for the hook.

Lessons: added to docs/LESSONS.md
