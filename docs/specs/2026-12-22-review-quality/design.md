# Design: Stronger review quality, less re-reading

> Status: APPROVED on 2026-12-22, implemented in plans 01–04. The evaluation below ran on 2026-12-23 and showed no benefit for `quality-reviewer`, on cases that were too easy; see [`benchmarks/review/README.md`](../../../benchmarks/review/README.md). Replaces the direction of `docs/plans/2026-12-21-lite-profile-proposal.md`: keep both reviewers and cut repeated reading instead of cutting reviews.

> Re-checked on 2026-12-22 against `main` at `263551e` (PR #17 and #18).

## Context

Code quality and edge-case detection should be this repo's strength. Today they rest mostly on prompts:

- `plan check` rejects unknown AC ids but does not report an AC that no `test-agent` task covers (`scripts/lib/plancheck.mjs`).
- `close` reads only the `Verdict:` line, so a review file containing just `Verdict: PASS` is accepted (`scripts/lib/cmd/close.mjs`).
- `review start` neither returns nor stores the effort (`scripts/lib/cmd/review.mjs`).
- Reviewers use one fixed list of 6 edge-case groups for every kind of problem.
- Any content change makes every review stale, and each re-review starts from zero.

## Goals & Non-Goals

### Goals
- Find missing tests before coding and weak tests during review.
- Require evidence for every PASS.
- Re-review what changed, without re-reading everything.

### Non-Goals
- Merging `spec-reviewer` and `quality-reviewer` (ADR-0009 stands).
- A `lite` profile, or letting `code-agent` write its own tests.
- Lowering reviewer effort. Reconsider for `spec` only, once effort is recorded (plan 02) and measured.

## Architecture

| Plan | Subsystem | Runs |
|---|---|---|
| 01-ac-coverage | `plan check` | parallel (`foundation`) |
| 02-review-gate | `review start`, `close` | parallel (`foundation`) |
| 03-test-audit | skill, role prompts, Claude export | parallel (`foundation`) |
| 04-delta-review | `review start`, reviewer prompts | after all three |

Plan 04 edits `review.mjs` (plan 02) and the reviewer prompts (plan 03), so it cannot run beside them. It also owns the shared docs for all four plans (ADR-05).

## Sources distilled into `d3n-test-audit`

Read on 2026-12-22. Ideas are restated in our own words; no text is copied.

| Source | License | Idea used |
|---|---|---|
| obra/superpowers | MIT | Name the break a test catches; mental mutation check; "Declined to judge" list; spec silence is not permission |
| mattpocock/skills | MIT | Tautological tests, implementation-coupled tests, mock drift |
| addyosmani/agent-skills | MIT | Review to disprove; an injected exception does not prove crash or rollback behavior |
| trailofbits/skills | CC BY-SA 4.0 | Assert the strongest property: roundtrip, oracle, idempotence, invariant |
| github/spec-kit | MIT | AC coverage check; tests for requirements; `missing / partial / contradicts / unrequested` |

The problem-type table is our own design and is unproven until the evaluation below.

## NFR & Data Scale

- Expected Data Scale: repositories up to the size already covered by the existing perf tests.
- Performance Budget: no extra git process in `plan check`, `close` or `review start`; existing perf tests stay green.
- Verification Layer: integration, through the existing CLI tests.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:** missing, malformed or outdated review snapshots fall back to a full review.
- **Data Scale / NFR:** snapshots over `MAX_FILE_BYTES` fall back to a full review.
- **Architecture:** new run fields are optional, so existing `run.json` files stay valid.
- **Security:** only the CLI writes snapshots; reviewers keep write access to their own verdict file only.
- **UI / UX:** N/A.
- **Verification Layer:** CLI behavior by integration tests; skill usefulness by the evaluation below.

## Evaluation (human-run, after plan 03, before plan 04)

1. Prepare 8 small diffs, one per problem type, each with one seeded defect or weak test, plus 2 clean diffs.
2. Run `quality-reviewer` on each with and without `d3n-test-audit`, using the same model and effort.
3. Record defects found, false alarms and tokens.
4. Keep the skill if it finds more seeded defects without flagging more clean diffs. Otherwise revise or remove it.

This spends model quota, so the human starts it. One run per case is a signal, not proof.

## ADRs

### ADR-01 — Uncovered ACs warn first
- **Context:** A hard "every AC needs a builder task" rule would reject three valid v3.0 plans (03, 04, 05b), whose regression ACs have no builder.
- **Decision:** Check test coverage only, as a warning.
- **Trade-off:** A warning can be ignored. Promote it to an error in a later change if it proves free of false alarms.

### ADR-02 — The evidence gate checks presence, not truth
- **Context:** The CLI cannot judge whether evidence is good.
- **Decision:** `close` requires at least one evidence bullet on PASS.
- **Trade-off:** It blocks empty approvals only.

### ADR-03 — Delta review lists changed files
- **Context:** Storing full file copies would allow an exact diff but adds storage and cleanup.
- **Decision:** Store path hashes, then give the reviewer the changed paths and its previous verdict.
- **Trade-off:** The reviewer reads whole changed files plus their direct callers. This may miss distant side effects, so `--full` stays available. Reviewers must finish their scope before any PASS or FAIL; otherwise later deltas would skip unread files.

### ADR-04 — Narrow tests while editing, full suite before close
- **Context:** Large repos lose time running every test after each edit, but finding affected code by name misses dynamic calls, hooks and child processes.
- **Decision:** `code-agent` runs related tests through the repo's own runner; `verify` always runs the full command.
- **Trade-off:** This saves time while editing, not the final run or many tokens. No language-specific call graph to maintain.

### ADR-05 — Shared docs land in plan 04
- **Context:** Since PR #18, `spec-reviewer` fails a user-visible change that has no docs. Two plans in one parallel group cannot own the same file.
- **Decision:** Plan 04 writes `CHANGELOG.md`, the README CLI reference and `spec/` for plans 01–04. Plans 01–03 name this deferral in their Contracts, so their reviews do not count it as missing.
- **Trade-off:** Docs are incomplete between the `foundation` merge and plan 04. Do not release in between.

## Out of Scope

- Running mutation-testing tools, Option C (planner/dispatcher split), and Spec Kit's commands or folders.
