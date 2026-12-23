# Plan: Add the autonomy setting to the config and CLI

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-23-autonomy`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

Let the human set `autonomy` in `.swarm/config.json`, and let `close` and `verify-merge` use it. The prompts change in plan 02.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN .swarm/config.json sets autonomy to manual or auto, THE SYSTEM SHALL accept the config, and IF it holds any other value, THEN THE SYSTEM SHALL treat the config as invalid.
- [ ] AC-2 [ADDED] WHEN the main session proposes an edit that changes autonomy, THE hook SHALL ask with the old value, the new value and what the setting controls.
- [ ] AC-3 [MODIFIED] WHEN close succeeds, THE SYSTEM SHALL return autonomy in JSON and print it in plain text, using manual when the config or the key is missing.
- [ ] AC-4 [MODIFIED] WHERE the committed spec sets no merge policy for a group, verify-merge SHALL use the config's autonomy as the policy.
- [ ] AC-5 [MODIFIED] WHERE the committed spec sets a merge policy, or cannot be read from the target branch, verify-merge SHALL ignore autonomy as C-03 states.
- [ ] AC-6 [MODIFIED] WHILE a run exists and autonomy is auto, THE hook SHALL still deny git commit and git push.
- [ ] AC-7 [MODIFIED] WHEN autonomy is auto, verify-merge SHALL still refuse protected branches, conflicts and cross-plan overlaps.

## Scope / Lanes

- `scripts/schemas/config.schema.json` — code-agent (cli)
- `scripts/schemas/spec.schema.json` — code-agent (cli)
- `scripts/lib/config-edit.mjs` — code-agent (cli)
- `scripts/lib/cmd/close.mjs` — code-agent (cli)
- `scripts/lib/cmd/worktree.mjs` — code-agent (cli)
- `scripts/swarm.mjs` — code-agent (cli)
- `tests/v3/autonomy.test.mjs` — test-agent (tests)
- `tests/v3/spec-worktree.test.mjs` — test-agent (tests)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `cli` | code-agent | normal | Small changes, one of them to a human gate. |
| `tests` | test-agent | heavy | Covers a loosened human gate. |

## Contracts

- [ADDED] C-01, C-02. [MODIFIED] C-03. All in `../../contracts.md`.
- An invalid config already makes `close` refuse: `diffGate` calls `loadTestGlobs`, which fails with `E_PLAN_INVALID` before `readConfig` is used. Keep that.
- `close.mjs` already calls `readConfig(paths, { bundleRoot, fs })` and sets `config` to `null` unless its status is `ok`. Reuse that value; do not read the file again.
- `worktree.mjs` reads the policy at `committedSpec?.groups?.[group]?.merge`. `readCommittedJson(repoRoot, ref, relPosixPath, gitOpts)` returns `null` when the file is absent or not JSON. That case must stay `manual`, so it must be told apart from a missing `merge` key. Check the committed spec with `validate(schemas["spec.schema.json"], …)`; `schemas` is already in scope in `verify-merge`.
- `CONTROLS` in `config-edit.mjs` maps each key to its explanation. Add `autonomy: "whether agents commit, merge groups, push the feature branch and open a draft PR without asking"`.
- `spec.schema.json`: update only the text. Remove `"default": "manual"` from `merge`, because the default now comes from the config, and say so in the description.
- Allowed existing-test edits: `tests/v3/spec-worktree.test.mjs` may gain cases: TC-07 to TC-11 go there, because its fixture helpers are local. Existing assertions stay unchanged.

## Test Matrix

Problem types: many conditions (merge policy) and permission (a human gate is loosened).

- TC-01: config with `manual`, `auto` → valid. `"AUTO"`, `""`, `true`, `null` → invalid.
- TC-02: a proposed edit from no value to `auto`, and from `manual` to `auto` → `ask`; the reason has both values and the explanation. The same edit during a run or from a subagent → deny.
- TC-03: `close` with `auto`, `manual`, no key and no config → `auto`, `manual`, `manual`, `manual`. Broken JSON or `"AUTO"`, written just before `close` → `E_PLAN_INVALID` and the run stays open.
- TC-04: `close` without `--json` → prints `autonomy: auto` after `handover:`.
- TC-05: `close` in a linked worktree without its own config, primary config says `auto` → `auto`.
- TC-06: the config changes from `auto` to `manual` after `start` → `close` returns `manual`.
- TC-07, `verify-merge --apply` without a TTY:

| Committed `merge` | `autonomy` | Expected |
|---|---|---|
| missing | missing or `manual` | `E_HUMAN_REQUIRED` |
| missing | `auto` | applied, `mergePolicy: "auto"`, tests run |
| `manual` | `auto` | `E_HUMAN_REQUIRED` |
| `auto` | `manual` | applied |

- TC-08: the spec sets `manual` on the target branch and the working copy removes the key, `autonomy: "auto"` → a dry run returns `mergePolicy: "manual"`.
- TC-09: the spec is absent or not valid JSON on the target branch and valid in the working copy, `autonomy: "auto"` → a dry run returns `mergePolicy: "manual"`; `--apply` returns `E_BAD_BASE` because the tree is dirty.
- TC-09b, `autonomy: "auto"`, dry run, each of these committed `groups` → `mergePolicy: "manual"`: `{"g": "manual"}`, `{"g": {"merg": "manual"}}`, `"manual"`, `[]`, and `{"G": {"merge": "manual"}}` when the plans use `g`.
- TC-10: `autonomy: "auto"` with `--into main --apply` → `E_PUBLISH_BLOCKED`; with an overlapping file or a text conflict → `E_OUT_OF_SCOPE`. The target branch keeps its commit.
- TC-11: `autonomy: "auto"` and tests that fail after the merge → `E_NO_EVIDENCE`.
- TC-12: `autonomy: "auto"` with an active run: `git commit` and `git push origin feat/x` from the main session and a subagent → deny.

## Out of Scope

Prompts, README and CHANGELOG (plan 02); hook changes; a spending limit.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
