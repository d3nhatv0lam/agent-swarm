# Plan: <title>

> Status: DRAFT. Fill every section, remove all `[NEEDS CLARIFICATION]` markers, and run `d3n-swarm plan check <planDir>` (or `node <bundle>/scripts/swarm.mjs plan check <planDir> --json`).
> The swarm will not start (`E_PLAN_INVALID`) until schema checks, disjoint globs, and Open Questions (`None.`) all pass.

## Plan Metadata

> (optional — omit for standalone 1-plan tasks)

- Spec-Folder: `docs/specs/<spec-id>`
- Depends-On: `<plan-id>`, `<plan-id>` | None
- Parallel-Group: `<group-id>` | None
- Inherited-Invariants: `INV-01`, `INV-02` | None

## Objective

<One paragraph: what changes and why. Name the user-visible outcome.>

## Acceptance Criteria

> For brownfield changes, tag each criterion with `[ADDED]`, `[MODIFIED]`, or `[REMOVED]`.

- [ ] [ADDED] <Verifiable criterion, e.g. "`npm test` green; new test TC-01 covers empty input">
- [ ] [MODIFIED] <Each item must be checkable by a command or a diff, not an opinion>

## Scope / Lanes

<Paths each role may edit. One backticked path or glob per item; used for task globs in plan.json.>

- `src/module/**` — code-agent
- `tests/module/**` — test-agent
- Order: tests first (default) | parallel, because <how `## Contracts` fixes every output the tests check>

## Contracts

> Frozen interfaces shared by lanes (automatically injected as `contractNotes` by `d3n-swarm task brief`). Verify every internal/library signature against source (mark unverified items `UNVERIFIED` until checked). Tag brownfield deltas with `[ADDED]`/`[MODIFIED]`/`[REMOVED]`, or write `None`.

- [ADDED] `export function example(input: string): Result` — throws `TypeError` on non-string.

## Test Matrix

<Seeds for the Spec-First Test Matrix with independent expected oracles covering all 6 edge-case groups: null/empty, inclusive/exclusive boundaries, concurrency / duplicate submit, scale / large dataset, malformed / untrusted input, I/O / error recovery.>

- TC-01: <case> → <expected>

## NFR & Performance Budget

> (optional — required when touching UI lists/tables or unbounded data)

- Expected Data Scale: <e.g. 10,000 tasks per user>
- Performance Budget: <e.g. filter/search < 100ms p95 on seeded 10k dataset>
- Verification Layer: <unit | integration | e2e-browser | load> — <test id(s)>

## Out of Scope

<What this plan will not touch. Write `None` only if truly nothing is excluded.>

## Open Questions

None.
