Outcome: closed
Run: 01-baseline-20261225T154023Z
Base: f69f9421a0cb9b321e6f4ba3a44ee363f01a6230

# Handover: 01-baseline

## What was built
- `autonomy: "full"` is a valid config value. The flow still stops for a human as with `"auto"`; the prompts follow in plan 06.
- `scripts/lib/baseline.mjs`: baseline and halt in `.swarm/auto/<spec folder>/` of the primary checkout. `start` makes the baseline, and refuses and halts when the plan, a contract, `spec.json` or `design.md` changed.
- `d3n-swarm halt <specDir> --reason <text>` and `d3n-swarm spec approve <specDir>` (terminal only).
- Hook: with `"full"`, `publish.mode "allow"` counts as `pr-only`, also in a linked worktree without `.swarm`; forced `git clean` is denied; `.swarm/auto` of any checkout is protected; `SWARM_UNATTENDED=1` turns every question into a denial.
- Four new error codes (`R-043` to `R-046`), and `details.hint` in refusals.

## Evidence
- `d3n-swarm verify`: 3357 tests, 0 failures, 1 skipped (Windows only).
- Tried in a temporary repo with the CLI and the hook entry of this branch: first start, weaker criterion, halt, `spec approve` without a terminal, writes to the baseline, merge, publish and push commands, with and without `SWARM_UNATTENDED`.
- Not tried: the typed confirmation of `spec approve` by a human, Windows, macOS.

Docs: none — README, SWARM_SPEC, TOOL_POLICY and CHANGELOG follow in plan 06.

## Known Gaps & Deferred
- **Fix before plan 08:** with `"full"` and no run, `git stash -u` (when `.swarm` is not ignored) or `git stash -a` moves the baseline away, and `rm -rf` or `mv` of the whole `.swarm` folder of another checkout is not recognized. The next `start` then accepts what is there. Planned for plan 07, which changes the same hook files.
- `scripts/lib/hook-rules.mjs` is at its limit of 300 lines (`tests/v3/p5/rules.test.mjs`); plan 07 must make room.
- The plain hints of `E_STALE_REV` after `spec approve`, and of `E_BAD_BASE` for a spec that git ignores, do not name the real next step; `--json` does.
- `spec approve` does not say that a newer halt remains; the next `start` does.
- `start <spec>/other/<planId>` compares with `plans/<planId>` but runs the copy.
- Files are hashed without a size limit.
- Reviewers and builders used the same two model families, because agy was not used.

## Pitfalls & Lessons
- A check that returns early because a folder is missing also skips every rule after it. The test had created that folder by hand, so it stayed green.
- Two guards against changes while a question is open had no test; removing them kept the suite green. Mutate each guard once before a review.
