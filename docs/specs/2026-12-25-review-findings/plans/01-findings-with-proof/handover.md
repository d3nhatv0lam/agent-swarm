Outcome: closed
Run: 01-findings-with-proof-20261225T095121Z
Base: a6947bdd20ee772af76613c5eb2f91e5470b6193

# Handover: Findings with scenario, proof, cause and risk

## Summary

- The four reviewer prompts ask for `Scenario`, `Proof`, `Cause` and `Risk` below a blocking finding, and rate what is unlikely and cheap as `Minor` (C-01, C-02).
- The orchestrator passes scenario and cause on to the worker, and does not reopen a task for a `Minor` alone (C-03). The test author stops at the Test Matrix (C-04).
- Both forms of a verdict read the same; nothing under `scripts/` changed (C-05).
- `npm test`: 3239 tests, 3238 passed, 0 failed, 1 skipped (Windows only). Reviews: `spec` PASS, `quality` PASS, first round each.

Docs: `CHANGELOG.md`, `spec/SWARM_SPEC.md`

## Known Gaps & Deferred

- Minor (spec review): `docs/BACKLOG.md` still says "not started". Plan 02 owns that file and updates it (AC-6).
- The tests read the prompts only. The benchmark and a live session follow before the PR; their result is in the handover of plan 02.

## Pitfalls & Lessons

- During a run the hook refuses `npm install` in every folder, also in a scratch folder outside the repo. Prepare trial projects that need packages before `start`.

Lessons: see `docs/LESSONS.md`, `[Test]`.
