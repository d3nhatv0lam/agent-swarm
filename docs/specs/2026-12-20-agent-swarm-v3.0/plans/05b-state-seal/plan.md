# Plan: v3.0 Plan 05b — Run-state seal and restore

> Status: DRAFT rev 1 (2026-12-20). Not yet [plan-audit]ed, and not measured against the existing tests (Contracts section 5).
> Code citations are pinned to `c847a7a` and must be re-checked after `05-thin-hook` closes.
>
> Read first: `../../decisions/0020-thin-hook-outcome-checks.md`, `../../contracts/cli.md`, `../05-thin-hook/plan.md`.
> Routing: ADR-0016.

## Plan Metadata
- Spec-Folder: `docs/specs/2026-12-20-agent-swarm-v3.0`
- Depends-On: `05-thin-hook`
- Inherited-Invariants: INV-01 … INV-07

## Objective
The thin hook lets rare spellings through. This plan notices when something other than the CLI changed or deleted `run.json`, stops the run, and gives the human one command to restore it.

## Acceptance Criteria
- [ ] AC-1 — Every CLI write of `run.json` also writes a seal outside `.swarm/`: the hash of the new and the previous content, plus a copy of `run.json` and the plan snapshot.
- [ ] AC-2 — When `run.json` matches neither hash, `readRun` fails with `E_STATE_CORRUPT` and `details.reason: "seal"`. Every command and the hook then behave as for a corrupt file.
- [ ] AC-3 — When the seal names an open run but `current/` is missing, `status` reports `lost: true` with the run id, and `start` refuses with `E_RUN_EXISTS`. Its message names `restore` and `abort`.
- [ ] AC-4 — `d3n-swarm restore` (human only: TTY and typed plan id) writes the sealed `run.json` and snapshot back. It keeps the damaged `current/` under `archive/_corrupt/`.
- [ ] AC-5 — `close` and `abort` remove the seal. `abort` also works on a lost run. A run without a seal, started by an older CLI, keeps working.
- [ ] AC-6 — A crash between the seal write and the `run.json` write does not look like damage.
- [ ] AC-7 — No extra git spawn; hook p95 stays ≤ 150 ms; `npm test` is 100% green on Linux.

## Scope / Lanes
- `scripts/lib/seal.mjs` (new), `scripts/lib/run.mjs` — code-agent (`seal`)
- `scripts/lib/cmd/restore.mjs` (new), `scripts/lib/cmd/{start,status,abort,common}.mjs`, `scripts/swarm.mjs` — code-agent (`cmds`)
- `tests/v3/**` — test-agent (`tests`)

## Contracts
1. **Place:** `<absolute git dir>/d3n-swarm/seal.json`, `run.json` and `plan.snapshot.json`. The git dir is per worktree, survives `rm -rf .swarm` and `git clean`, and needs no home directory. `resolveRun` (`run.mjs:112`) gets it from the same spawn: `git rev-parse --show-toplevel --absolute-git-dir`.
2. **`seal.json`:** `{schema: "d3n-swarm/seal@1", runId, planId, rev, sha256, prevSha256}`.
3. **Write order under the run lock:** copy → `seal.json` → `run.json`, each by tmp and rename. After a crash, `run.json` still matches `prevSha256` (AC-6). A change of the snapshot by `plan amend` refreshes its copy.
4. **No new error code.** `cli.md` gains the `restore` row and the `lost` field of `status`. Both edits land with the plan commit, before `start`.
5. **Existing tests:** 11 places in `tests/v3/{cli,guard,scenarios,state}.test.mjs`, `p3/cli-check.test.mjs` and `p4/brief.test.mjs` write `run.json` directly. Tests that write a *valid* changed run will now see `E_STATE_CORRUPT`. Before this plan is READY, measure which ones and pin a `reseal` test helper for them.

## Test Matrix
- **TC-01:** no seal, empty seal, seal over 1 MB, symlinked seal → treated as no seal, never a crash.
- **TC-02:** one byte changed, file replaced by an older revision two steps back, file deleted, `current/` deleted, `.swarm/` deleted.
- **TC-03:** two CLI commands at once; a crash injected after each of the three writes.
- **TC-04:** `restore` without a TTY → `E_HUMAN_REQUIRED`; after `restore`, `status` is ACTIVE at the sealed revision.
- **TC-05:** two worktrees of one repo have separate seals; `close`, `abort` and a new `start` leave no old seal.

## NFR & Performance Budget
- Expected Data Scale: `run.json` up to 1 MB.
- Performance Budget: one extra file read per command and hook call.
- Verification Layer: integration through the CLI and `decide()`.

## Out of Scope
- Task exit records and review files under `current/`: a lost run restores without them, so those reviews must be repeated.
- Deliberate tampering with both the state and the seal.
- Hook config and bundle files.

## Open Questions
None for the user. Contracts section 5 needs a measurement at intake.
