Outcome: closed
Run: 01-autonomy-config-20261223T034928Z
Base: 023e48de3c87dfe1e59d25ddd7c9c43848644e03

# Handover: 2026-12-23-autonomy / 01-autonomy-config

## Summary

- **Spec-Id:** `2026-12-23-autonomy`
- **Plan-Id:** `01-autonomy-config`
- **Branch:** `feat/autonomy`
- **Status:** the CLI knows `autonomy`. No prompt uses it yet, so `auto` only changes the merge default until plan 02 lands.

## Completed (with proof)

- Config key, approval text, `close` output, merge default — `scripts/lib/cmd/close.mjs`, `scripts/lib/cmd/worktree.mjs`, `scripts/lib/config-edit.mjs`, `scripts/swarm.mjs`, `scripts/schemas/` | `d3n-swarm verify` -> 1897 pass, 0 fail
- Tests — `tests/v3/autonomy.test.mjs`, `tests/v3/spec-worktree.test.mjs`. Restoring the first merge logic turns all 8 malformed-spec rows red.
- Docs: none — user docs are written in plan 02 (INV-07).

## Frozen Contracts & Invariants

- C-01 to C-03 as amended: only a valid committed spec whose `groups` keys all name a plan group may fall back to `autonomy`.
- INV-01 to INV-07.

## Known Gaps & Deferred

- `verify-merge` run from a linked worktree with its own config reads that config, not the primary checkout's. The flow in C-04 runs it from the primary checkout.
- A leftover, unused key in `groups` makes the policy `manual`. Plan 02 must document this.
- From the quality review (Minor, not fixed): a committed spec that lists one plan id twice, in `g` and `G`, can follow `autonomy` although `G` says `manual`. `spec check`, `start` and `spec worktree open` refuse such a spec, so it must appear after the plans ran. Possible fix: `validateSpecObject` from `plancheck.mjs` instead of `validate`.
- Duplicate JSON keys keep the last value, as in every JSON file the CLI reads.
- A typo in a plan's own `group` makes a separate group without a policy. The code cannot detect it; plan 02 should mention it.
- The approval question for `autonomy` is tested through the Claude hook only.

## Pitfalls & Lessons

- The first version treated a malformed or misspelled "manual" as "not set", so `auto` merged without asking. The spec review passed it because the contract said the same; the quality review found it. Prevention: see `docs/LESSONS.md`, `[Plan]`.
- The first contract said that `close` accepts an invalid config. It never did: an earlier step refuses it. The plan audit found this by running the CLI.

## Next Exact Action

Commit this plan, then start `02-autonomy-workflow`.
