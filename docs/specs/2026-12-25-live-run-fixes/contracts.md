# Frozen Contracts — Live run fixes (0.7.1)

Source: three items of `docs/BACKLOG.md` from a live run on a new web app: a fix that goes back to review without a test, UI reviews that find defects one round at a time, and dependency installs that the plan gives to a worker. `d3n-swarm skill add` is not part of this spec.

## Decisions

- **D-1 (human, 2026-12-25):** a worker may install only the packages that its task lists in the plan. Anything else needs an amended plan.
- **D-2 (human, 2026-12-25):** install scripts of these packages may run. The README says that the hook does not see what they do, and that the package manager itself may hold them back: npm 12 needs `allowScripts` in `package.json`.
- **D-3:** the first version covers npm, pnpm, yarn and bun, adding packages in the repo root. Removing, updating, workspaces and other tools stay refused during a run.
- **D-4:** the command must name each package exactly as the plan does, so that the hook compares text and interprets no version ranges.

## C-01 Review loop (plan 01)

In `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`, in the `On FAIL` bullet, directly before `After the fix, run the same check again`:

> Collect all findings of a round into one reopen per task. If a finding is a wrong behavior and no test fails on it, reopen the task that owns the tests first and finish it with a failing test, and only then reopen the code task; if no task owns the tests, add a test task with `plan amend`. Do not start a review again until a test fails without the fix and passes with it. If no automated test can show the finding, say so in the handover and give the reviewer your evidence.

`agents/orchestrator.md` stays at 90 lines or fewer. All other sentences of the bullet stay.

## C-02 UI checks (plan 01)

`skills/d3n-ui-audit/SKILL.md`, section 4, has 10 checks. Checks 1, 3, 6 and 7 stay unchanged. The others contain these sentences:

- **2 (repeated input), added:** `Two or three quick clicks, taps or Enter presses act once, and never on the item that moves into the place of the first.`
- **4 (errors), added:** `After a failed action the message is inside the viewport, next to the control that was pressed; try the last item of a long list at 360x640.`
- **5 (responsive), added:** `Repeat the main flow with text at 200%.`
- **8. Focus in view (new):** `Go through the screen with Tab and Shift+Tab: no focused control is hidden, even partly, by a fixed or sticky bar.`
- **9. Little room (new):** `Forms and dialogs stay usable at 360x330, the space left above an on-screen keyboard.`
- **10. While saving (new):** `A control that is saving shows it, and a blocked control shows why.`

The intro says `all 10 checks`. After the list: `In the first full review, list every check with its result under Evidence, so that nothing is left for a later round.` A failure of the added part of 2 is a `BLOCKER` when it creates, changes or deletes data; of 4, 5, 8 and 9 a `MAJOR`; of 10 a `MINOR`.

`agents/code-agent.md` gets a rule: `**Screens:** When your task changes what the user sees, read section 4 of <bundle>/skills/d3n-ui-audit/SKILL.md before you write, and meet its checks. Name under GAPS the ones you could not try.` (with the path in backticks). `agents/ui-agent.md`, checklist item 3, names focus hidden by fixed bars, messages outside the viewport, little room and text at 200%.

## C-03 `packages` in a plan (plan 02)

- `plan.json`, `tasks[].packages`: optional, 1 to 50 strings (a duplicate does no harm). Each is a registry name with an optional version, tag or range, for example `react`, `@types/node`, `vite@^7`.
- Pattern: `^(?!.*\.(?:[tT][gG][zZ]|[tT][aA][rR](?:\.[gG][zZ])?)$)(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*(@[A-Za-z0-9^~<>=*|][A-Za-z0-9._^~<>=*|+-]*)?$`. It refuses archives, folders, URLs, aliases and shell syntax. The schema checker of this repo has no `uniqueItems`; do not add it.
- `plan check` gives the error `{ "kind": "packages-role", "task": "<id>", "role": "<role>" }` when a task with `packages` is not a `code-agent` or `test-agent` task.
- Bad entries give the usual `schema` error of `plan check`.
- Lockfiles: npm `package-lock.json`, pnpm `pnpm-lock.yaml`, yarn `yarn.lock`, bun `bun.lock`.
- `plan check` gives the error `{ "kind": "packages-files", "task": "<id>", "missing": [...] }` when the globs of a task with `packages` do not match `package.json` (`missing` has `"package.json"`) or match none of the four lockfiles (`missing` has `"lockfile"`).
- `start` and `plan amend` copy `packages` into the task in `run.json` and leave the key out when the plan has none. A `run.json` without the key stays valid.
- `plan amend` is risky, and so needs a human, when the `packages` of any task differ from the snapshot: added, removed or changed, also for a new or a removed task that has them.
- `task brief` has `packages` in its JSON, and in the text a section `## packages` directly after `## globs`: one `- <entry>` line each, then `Install them from the repo root, spelled exactly like this, for example: npm install "<entry>". Nothing else may be installed.` Without packages, both are left out.
- An older CLI refuses a plan with `packages`.

## C-04 Hook decision (plan 03)

First, `DEPS.npm` in `scripts/lib/hook-rules.mjs` also gets the other spellings of installing: `in`, `ins`, `inst`, `insta`, `instal`, `isnt`, `isnta`, `isntal`, `isntall`, `it`, `install-test`, `link` and `ln`. They are refused during a run like any dependency change.

While a run exists, a call with `deps` hits passes this check only when it has exactly one such hit and that hit meets all of these. Otherwise it is refused with `[E_PUBLISH_BLOCKED]`, as today.

1. The run is `ACTIVE`, and the session is a `code-agent` or a `test-agent`.
2. The task is the one the session is bound to, or the only running task of that role. It is `running` and has `packages`.
3. The command is `npm install|i|add`, `pnpm install|i|add`, `yarn add` or `bun install|i|add`, with at least one package. A bare `npm install` is refused.
4. Every package word equals an entry of `packages`, character by character after shell quotes are removed.
5. The only other words are these flags: `-D`, `--save-dev`, `-E`, `--save-exact`, `--save`, `--save-prod`, `--dev`, `-d`, `--exact`, `--no-audit`, `--no-fund`, `--ignore-scripts`. Any other flag is refused, such as `-g`, `--prefix`, `--registry` or `-w`.
6. It is the first command of the call and starts in the repo root. Nothing stands in front of it: no assignment, wrapper or nested shell. The one exception is the exact word `rtk`, which the rtk plugin puts there before the hook sees the command. Commands after it are allowed and are checked as before.
7. `package.json` exists in the root, and the task may write both it and the lockfile of that program (`allowedWrite`).
8. The manifest holds nothing that the plan does not know, because an install by name also installs the rest of `package.json`. Compare the file with the same file at the run's `base` commit (no file there counts as empty):
   - In `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies`, each new or changed entry has a name that is in the `packages` of a task of this run, and a value of the form that C-03 allows after the `@`.
   - `overrides`, `resolutions`, `pnpm` and `workspaces` are unchanged.
   - A manifest that is no valid JSON object, or a git error other than "no such file in that commit", refuses.

The refusal names the first condition that failed, in this order, and for a worker that has packages also the entries it may install. Frozen installs, and commands without a run, behave as before.

**Known limits, to be stated in `spec/TOOL_POLICY.md`:** the hook does not see package manager settings from an earlier call or from `.npmrc`, and does not see a manifest that another process changes while the install starts. The review compares the manifest with the plan as a second check: `agents/spec-reviewer.md` gets the sentence `When package.json changed, compare its new dependencies with the packages of the plan's tasks; one that no task lists is Important.`
