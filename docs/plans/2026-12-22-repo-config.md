# Plan: Repo-owned models and commands in `.swarm/config.json`

> Status: APPROVED by the user on 2026-12-23, including the default model order. Branch `feat/repo-config`, from `origin/main` at `1fc9788`.
> Work directly in the repo with tests first. Do not start a swarm run. One draft PR, no merge.

## Goal

Let a repo choose its own models and declare its own command-line tools without editing the bundle, which an upgrade overwrites. Let an agent propose the config change and the human approve it.

## Decision

**D1 (user, 2026-12-23): agents on Antigravity may edit the config, with the same `ask` as Claude Code.** The config serves every harness. Accepted risk: `agy --dangerously-skip-permissions` approves `force_ask` without showing it, and the hook payload does not reveal that mode, so an edit (including `publish.mode`) can pass unseen there. Document it in the README. Codex hooks cannot ask, so there the agent prints the JSON for the user to paste. The generic harness has no hook, so nothing blocks or asks.

## Findings (2026-12-22)

Reproduced on `1fc9788`:

| Command or action | Role | Today | Wanted |
|---|---|---|---|
| `mkdir -p .swarm/current/tasks/<own id>` | worker | deny | pass |
| `abc git push origin main`, idle | root | pass | same as `git push` |
| `abc git push`, `abc rm -rf .swarm/current`, `abc rm -rf src/other` | worker | pass | deny |
| `abc git diff` | reviewer | deny | pass when `abc` is declared |
| `jq . package.json` | reviewer | deny | pass when declared |
| Write `.swarm/config.json`, idle | root | deny | ask |

Does a hook `ask` survive automatic approval? Tested headless: the file was not created, so `ask` was honored.

- Claude Code 2.1.355: yes in Manual, acceptEdits, auto and bypassPermissions, even with an allow rule for `Write`. Manual arrives in the payload as `"default"`. The docs confirm auto only.
- agy: yes in normal mode, `--mode auto` and with an allow rule. **No** with `--dangerously-skip-permissions`.
- Codex cannot ask.
- Not tested: interactive screens.

`agy models` (2026-12-23, 1.6.2) on two accounts of the same user: the first had only Hydrogen and Helium; the second also has Neon, Carbon, Claude Opus 5.5 and Claude Sonnet 5.5. So a fixed list goes stale when the account changes, not only when versions change. Claude Code aliases already follow the latest version. Codex is not installed here, so listing its models was not checked.

Reading the config costs about 1 ms on the first read, so the hook can read it for each shell command.

## Config shape

```json
{
  "schema": "d3n-swarm/config@1",
  "models": {
    "normal": [{ "model": "agy:gemini-*hydrogen", "effort": "high" }],
    "reviewer": [{ "model": "agy:gemini-*helium", "effort": "high" }]
  },
  "commands": {
    "wrappers": ["abc", "abc run"],
    "readOnly": { "spec-reviewer": ["jq"] }
  }
}
```

All keys are optional. Without them, only the default order in `models.json` changes (step 1).

## Steps

Each step: write the tests, see them fail for the right reason, then code. Commit per step.

### 1. `models`

**D2 (user, 2026-12-23): lists name model families in order of preference; the account decides which one is used.**

Config:
- `scripts/schemas/config.schema.json`: `models` with `light`, `normal`, `heavy`, `reviewer`, each `models.schema.json#/$defs/list`, as in `plan.schema.json`. No `orchestrator`: the CLI never reads that list.
- `scripts/lib/models.mjs`: one helper that returns the list for a key. Order per key: `plan.models`, `config.models`, `models.json`. A list replaces the lower one; lists are not merged.
- `scripts/lib/cmd/task.mjs` (`start`) and `scripts/lib/cmd/review.mjs` use it.
- An invalid config refuses both commands with `E_PLAN_INVALID`, like `start` and `verify` do. Falling back silently would use models the human did not choose.
- A human edit during a run applies to the next `task start` or `review start`. Unlike `plan.json`, the config is not in the snapshot.
- Update the `E_MODEL_NOT_ALLOWED` hint in `common.mjs`: it names only `models.json`.

Families:
- The entry pattern in `models.schema.json` accepts `*`. It matches only a version: digits, dots and hyphens, or nothing. `agy:gemini-*neon` matches `gemini-4-neon`, not `gemini-pro-orchestrator-neon`; `agy:gemini-*helium` matches `gemini-helium`.
- `pickEntry()` matches the family. `--model` must be a real name, so a `*` in it is refused. The run and `dispatch` hold the real name, never the pattern.
- `agy models` prints names with an effort suffix (`gemini-4-neon-high`). The agent passes the name without it, plus `--effort`. Check on real agy that `--model gemini-helium --effort high` is accepted; if not, `dispatchFor()` must add the suffix.
- `agents/orchestrator.md` and the `agent-swarm` skill: on agy, run `agy models` before dispatching, then take the first entry of the list that is available; for a reviewer, the first that did not build. If `agy models` fails, try the list in order. No model names in these files (`BANNED_MODEL_NAMES`).
- Diversity check (R-024): an entry counts as used when a builder's model matches it. Today a listed model that the account lacks also counts as an unused alternative, so `review start` can refuse forever. Only when the check is about to refuse on agy, the CLI runs `agy models` (about 3 s) and ignores entries that are not available. If that call fails, it refuses as today.
- The CLI does not check that the agent took the first available entry, only that the model is in the list.

Default order in `models.json` (approved 2026-12-23). agy entries only; Claude Code (`opus`, `sonnet` aliases), Codex and generic entries stay as they are:

| List | 1 | 2 | 3 | 4 |
|---|---|---|---|---|
| `heavy` | Neon, high | Carbon, high | Claude Opus via agy, high | Helium, high |
| `normal` | Neon, medium | Hydrogen, high | Claude Sonnet via agy, medium | Helium, medium |
| `light` | Hydrogen, low | Neon, low | Helium, low | |
| `reviewer` | Carbon, high | Claude Opus via agy, high | Neon, high | Helium, high |

The order of Neon, Carbon and Hydrogen is the current one, except that Neon is new in `reviewer`. The places of Helium and Claude via agy are a judgement, not a measurement. Hydrogen stays out of `reviewer`: it is the light-work model.

Tests: precedence for each key; a config with only `reviewer` leaves the weights alone; Helium as the only reviewer works for an `agy` run; invalid config refuses; a linked worktree without its own config uses the primary one; family match and the two non-matches above; `--model` with `*` refused; run and dispatch hold the real name; diversity with a family entry; diversity with a fake `agy` on `PATH` that lists only the builder's model (passes with the warning), lists another (refuses), or fails (refuses).

### 2. `commands.wrappers`

- Schema: list of strings, each one or more plain words.
- Match: the command starts with exactly the words of an entry. The first word is compared by file name, so `/usr/bin/abc` matches `abc`. The longest entry wins.
- `hook-rules.mjs` `inspect()` takes `wrappers`, and `argvOf()` treats them like `LAUNCHERS`, including skipping flags. So `abc --x git push` is recognized for every role, idle or in a run. An option that takes a separate value (`abc -c f git push`) is not recognized; the user can declare `abc -c f`.
- `checkRoleCommands()` in `guard-v3.mjs` and `readOnlyCommandWrites()` skip only the exact entry. For a reviewer, `abc --x git diff` stays denied unless `abc --x` is declared. `rtk` and `rtk bypass` stay built in. Put the skipping in one shared function; today the `rtk` rule exists in three places.
- Environment assignments before and after a wrapper are still checked (`abc GIT_EXTERNAL_DIFF=x git diff`).
- Refuse entries whose first word the hook already knows (`git`, `rm`, `npm`, `sh`, `node`, ...): skipping them would hide `git push`. Do this in `readConfig()` after the schema check, so `start` and the hook agree. Export the check from `hook-rules.mjs`.
- A wrapper that renames commands (`cat` to `abc read`) also needs the new name in `readOnly`. A renamed write (`abc del`) cannot be recognized; document this.

Tests: every row of the table; both spellings of a two-word entry; nested `sudo abc git push`; `sh -c "abc git push"`; `abc abc git push`; `abc` alone; a wrapper name used as an argument (`echo abc git push` passes); `git` as a wrapper is refused; invalid config means no wrappers and no crash.

### 3. `commands.readOnly`

- Schema: keys are only the four read-only roles; values are lists of plain-word command prefixes, not regexes. `docs-agent` has no shell and stays out.
- Match whole words, case-sensitive: `jq` allows `jq . a.json`, not `jqx`; `npm ls` does not allow `npm install`.
- Added to the role's `commandAllowlist` check only. `$(...)`, `>` writes, write targets, git location and `readonly-rules.mjs` still apply.
- The hook cannot tell whether an unknown program writes or runs code. Say in the README that adding `node` or `npm test` lets a reviewer change the repo.

Tests: declared for one role does not help another; `jq . a > b`, `jq $(x)` and `jq . a; rm b` stay denied; adding `find` does not allow `find -delete`; adding `git push` stays denied by the publish rule; workers are unaffected.

### 4. Agent edits of the config

In `guardV3()`, file tools only. Shell writes to the config stay denied, because the hook cannot show or check the result.

Deny when any of these holds:
1. Session is a subagent, `SWARM_ROLE` is set, or `ctx.canAsk` is false.
2. `.swarm/current` exists: ACTIVE, PAUSED or corrupt.
3. A linked worktree has a run and no config of its own, because it reads this one. Use `listWorktrees()`; it runs git only for this edit.
4. The new content cannot be computed, or does not pass `readConfig()`'s checks. The message lists the errors. For a failed `Edit` simulation, tell the agent to use `Write` with the whole file.

Otherwise ask. The reason names the changed top-level keys and warns when they loosen limits or run commands: `publish`, `verify`, `worktree`, `retries`, `models`, `commands`.

- Compute the content from `ctx.fileChanges`: full text for `Write`, replacements applied to the current file for `Edit` and `MultiEdit`.
- Split the schema and wrapper checks out of `readConfig()` so both use the same code.
- When a call edits the config and another protected file, deny wins. A publish `ask` in the same call must not hide a deny.
- The deny text for Codex and other sessions that cannot ask says: print the full JSON for the user to paste.
- Deleting or moving the config stays denied.

Tests: each deny case above; valid `Write` and `Edit` ask and name the keys on Claude Code and agy; Codex denies with the paste text; new file when `.swarm/` does not exist; broken JSON; unknown key; `Edit` whose old text is missing; `replace_all`; symlink and `../` paths; `bypassPermissions` and `dontAsk` keep denying (`ASKING_MODES`); the existing TC-05 assertion in `guard.test.mjs` stays, because that context cannot ask.

### 5. Worker `mkdir`

- In the `state` check of `guardV3()`: allow a hit when the command is `mkdir` or `md`, the run is ACTIVE, and every state path it creates is the task folder of the worker's own running task or inside it. Reuse `allowedWrite()`; resolve the role before this check.
- `inspect()` hits need the target path for this.
- Everything else stays denied: another task's folder, `.swarm/current` itself, mixed targets, a path with `$`, an unbound worker when two tasks of its role run, and shell file writes such as `echo x > .../exit.md`.

Tests: the cases above, relative and absolute, and after `cd` when the path is also valid from the start folder; `mkdir -p <own> && rm -rf .swarm/current` denied; read-only roles unchanged.

### 6. Docs

- Commit `docs/plans/2026-12-21-lite-profile-proposal.md` unchanged, still a draft: `docs/BACKLOG.md` links to it.
- `README.md` (config section, "Only humans may edit"), `CHANGELOG.md`, `spec/TOOL_POLICY.md`, `spec/SWARM_SPEC.md`, `spec/HARNESS_MATRIX.md`, `rules/AGENTS.md`, `agents/orchestrator.md`, `skills/agent-swarm/SKILL.md`, the config schema title, and R-021 in `constitution.json`.
- `README.md`, new section: Kimi and DeepSeek through Claude Code (`ANTHROPIC_BASE_URL`, key and model variables). Link to the vendors' guides instead of copying URLs and model names, which change. Say that it is not tested here, that the run still records `claude:opus`, and that the diversity check is fooled when two aliases point to one model.
- `CHANGELOG.md` upgrade note: older versions, including a global 0.1.0, reject a config with the new keys. Add them only after upgrading.
- `docs/BACKLOG.md`: close the finished items; replace model Step 2 with what is left (listing Codex models). Add a Kimi Code CLI adapter: it has `PreToolUse` hooks and subagents, but it is blocked until someone with a Kimi account can test it live. Add: the publish gate also uses `force_ask`, so agy with `--dangerously-skip-permissions` approves a protected push unseen, like config edits (D1).
- `docs/LESSONS.md`: test `ask` in every approval mode of each harness, since one of them approved it silently.

### 7. Check and publish

1. Full test suite, the two halves in parallel; hook latency tests stay within budget.
2. Live Claude session on a packed `--local` build (method in memory `roadmap-to-020`):
   - a reviewer runs a declared wrapper and a declared command; an undeclared one is denied;
   - a worker creates its task folder with `mkdir`;
   - a reviewer model that only the config allows is accepted;
   - on agy, the orchestrator reads `agy models` and dispatches an available family (spends agy quota);
   - an idle config edit asks (headless shows it as a denied request), and one during a run is denied.
   The global hook blocks writing `.swarm/`, so the user creates the scratch config, or a test script does it with the user's approval.
3. One look at the real prompt in an interactive session, by the user: does it show the change clearly?
4. Independent agent reviews the whole diff, told to find bypasses. Fix real defects.
5. Push, open a draft PR, update memory. No merge, no global install, no `git clean`, existing worktrees untouched.

## Risks

- **Wrapper skipping hides a dangerous command.** Mitigated by exact matching for reviewers, one plain command after a wrapper, scanning quoted scripts, and refusing known programs. The independent review (2026-12-23) found the quoted-script, bare-wrapper, wrapped-`cd` and scratch-folder gaps; all have tests.
- **`ask` changes behavior in a later harness version.** The hook cannot detect that. The final report lists the versions tested.
- **The config can run commands** (`verify.test`, `worktree.bootstrap`). An approved edit is as powerful as approving that command, so the prompt names those keys.

## Out of scope

A Kimi or DeepSeek adapter (the user has no Kimi account to test with), ranking unknown models automatically, the `autonomy` switch, browser tools for `ui-agent`, fixing the publish gate on agy, new config for `orchestrator` models, regex allowlists.
