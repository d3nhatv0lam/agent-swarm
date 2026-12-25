# Plan: Workers install the packages of the plan

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-live-run-fixes`
- Depends-On: `02-plan-packages`
- Parallel-Group: None
- Inherited-Invariants: None

## Objective

A worker installs the packages that the approved plan lists for its task, without stopping the run for the human. Every other dependency change stays refused.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN a shell call has exactly one dependency command and it meets all eight conditions of C-04 THE SYSTEM SHALL let the dependency check pass, for npm, pnpm, yarn and bun.
- [ ] [MODIFIED] AC-2: IF one condition of C-04 is not met THEN THE SYSTEM SHALL refuse with `[E_PUBLISH_BLOCKED]`, name the first reason, and for a worker with packages list the entries it may install.
- [ ] [MODIFIED] AC-3: IF one call holds an allowed install and any refused command THEN THE SYSTEM SHALL refuse the whole call, whatever their order.
- [ ] [MODIFIED] AC-4: THE SYSTEM SHALL decide frozen installs, commands without a run, and removing or updating packages exactly as in 0.7.0.
- [ ] [ADDED] AC-5: WHEN the same call comes from Claude Code, Antigravity or Codex CLI, or from the PowerShell tool, THE SYSTEM SHALL give the same decision for the same role and task.
- [ ] [MODIFIED] AC-6: THE SYSTEM SHALL tell `code-agent` and `test-agent` with the sentence in `## Contracts` what they may install, and `spec-reviewer` with the sentence in C-04 to compare the manifest with the plan.
- [ ] [MODIFIED] AC-7: THE SYSTEM SHALL tell the planner, in `skills/d3n-plan-intake/SKILL.md`, how to plan new packages, with the paragraph in `## Contracts`.
- [ ] [MODIFIED] AC-8: THE SYSTEM SHALL describe the rule, the four programs and the limits D-2 and D-3 in the README, `spec/TOOL_POLICY.md`, `rules/AGENTS.md` and the changelog, with no sentence left that says all mutating installs are blocked.
- [ ] [MODIFIED] AC-9: WHEN `npm test` runs on Linux THE SYSTEM SHALL pass with 0 failures; skipped Windows-only tests are allowed.

## Scope / Lanes

- `hook-tests` (test-agent, heavy): `tests/v3/package-installs.test.mjs`, `tests/fixtures/skills/d3n-plan-intake.expected.md`
- `hook` (code-agent, heavy): `scripts/lib/hook-rules.mjs`, `scripts/lib/guard-v3.mjs`
- `install-prompts` (code-agent, light): `agents/code-agent.md`, `agents/test-agent.md`, `agents/spec-reviewer.md`, `skills/d3n-plan-intake/SKILL.md`
- `install-docs` (docs-agent, light): `README.md`, `CHANGELOG.md`, `spec/TOOL_POLICY.md`, `rules/AGENTS.md`
- Order: tests first. New tests fail until the code task is done.
- The exact text for AC-7 is in `## Contracts`, because the golden file of the tests holds the same text.

## Contracts

C-04 of `contracts.md`, with the lockfile names of C-03. Today `scripts/lib/guard-v3.mjs` looks only at the first `deps` hit, and before it reads the run; the new check needs all hits and the run, and a missing or corrupt run refuses. `inspectEntry` in `scripts/lib/hook-rules.mjs` gives each hit `argv` and `moved`; it must also say whether it is the first command of the call and whether something stood in front of it.

Text for rule 5 of `agents/code-agent.md`, which replaces it, and for the end of rule 7 of `agents/test-agent.md`:

> Install packages only when your brief has `## packages`, and only those: from the repo root, as the first command of the call, spelled as in the brief. Every other dependency change is refused during a run unless frozen (`npm ci`, `--frozen-lockfile`, `--immutable`). Name under `GAPS` each package whose install script was blocked.

Text for `skills/d3n-plan-intake/SKILL.md`, a new paragraph at the end of item 3 (**Scope / Lanes**), indented like `**Tests first:**`:

> **New packages:** a worker can install only what its task lists in `packages` (npm, pnpm, yarn or bun, in the repo root), for example `"packages": ["react", "vite@^7"]`. Use one small first task for all new packages of the plan, without `acs`: it owns `package.json` and the lockfile, and every task that needs the packages depends on it, the test tasks too. Check that git ignores `node_modules` before `start`. Workspaces, other tools, and removing or updating packages need the human, before `start`.

## Test Matrix

- TC-01: `npm install react vite@^7 -D` by the bound worker whose task lists both → passes; the same with `i` and `add`, and for pnpm, yarn and bun
- TC-02: bare `npm install`, `npm install react left-pad`, `react@18` when the plan says `react` → refused, with the reason and the allowed entries
- TC-03: `-g`, `--global`, `--prefix x`, `--registry=x`, `-w a`, `--` before a name → refused
- TC-04: `cd sub && npm install react`, a start folder below the root, `npm_config_registry=x npm install react`, `sudo npm …`, `bash -c "npm install react"`, `npm() { :; }; npm install react`, `export npm_config_registry=x; npm install react`, `npm config set registry x && npm install react`, `$env:npm_config_registry='x'; npm install react` → refused with condition 6
- TC-05: `npm install react && npm install evil`, and the other order; `npm install react && npm in evil`; `npm install react && git reset --hard` → refused
- TC-06: `npm install react && npm test`, `rtk bun add react`, `rtk pnpm install react`, and output sent to `/dev/null` → passes
- TC-07: orchestrator, each reviewer, `docs-agent` without packages, an unmapped session, a paused run, a task that is `pending` or `done` → refused
- TC-08: two running tasks of one role without a bound session → refused; one running task → passes
- TC-09: task without the lockfile in its globs (a `run.json` edited by the test), or no `package.json` in the root → refused
- TC-10: npm with only `yarn.lock` in the globs → refused
- TC-11: `npm uninstall react`, `npm update`, `pip install x`, `cargo add x`, also with `packages` → refused; `npm ci` → as today
- TC-12: quotes: `npm install "vite@^7"`, `npm install "a@>=1"` and the PowerShell form → passes; `npm install $PKG`, `` `x` ``, `{react,evil}` → refused
- TC-13: for each of the three harnesses and the PowerShell tool, through the real hook entry `decide()`: one call that passes and one that is refused, each with the expected result named
- TC-14: missing or corrupt `run.json` → refused, never a crash; a command with 10,000 words → answers within the limit of the hook
- TC-15: manifest: an extra `evil` added by hand, `react` with a value `git+https://x`, `file:../x` or `npm:evil`, a changed `overrides`, invalid JSON → refused with condition 8; an old dependency that was there at the base commit, one listed by another task of the run, and a repo without `package.json` at the base commit → passes
- TC-16: every refused case above also asserts which condition is named, because the error code alone is the same as today
- TC-17: the three prompt texts are compared word for word
- TC-18: break each of the eight conditions once in a copy → at least one test fails for each
- TC-19: search the README, `spec/TOOL_POLICY.md` and `rules/AGENTS.md` → each names `packages`, and none says without exception that mutating installs are blocked

## Out of Scope

- Workspaces and several manifests, and pip, uv, poetry, cargo, go and dotnet.
- Checking what install scripts do (D-2), and setting `allowScripts` for npm 12.
- Stopping other tasks while `node_modules` changes; the planner orders the tasks instead.
- Release 0.7.1: the human decides after the live check.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
