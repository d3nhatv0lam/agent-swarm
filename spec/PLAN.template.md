# Plan: <title>

> Status: DRAFT. Fill every section, then run `node <bundle>/scripts/check-plan.mjs --plan <this file>`.
> The swarm will not start (`PLAN_NOT_READY`) until all required sections are present and Open Questions is `None`.

## Objective

<One paragraph: what changes and why. Name the user-visible outcome.>

## Acceptance Criteria

- [ ] <Verifiable criterion, e.g. "`npm test` green; new test TC-01 covers empty input">
- [ ] <Each item must be checkable by a command or a diff, not an opinion>

## Scope / Lanes

<Paths each role may edit. One backticked path or glob per item; used for roles.json and the single-agent hint.>

- `src/module/**` — code-agent
- `tests/module/**` — test-agent

## Contracts

<Frozen interfaces shared by lanes: signatures, DTOs, CLI flags, file formats. Write `None` if nothing is shared.>

- `export function example(input: string): Result` — throws `TypeError` on non-string.

## Test Matrix

<Seeds for the Spec-First Test Matrix: null/empty, boundary, duplicate, malformed/untrusted input, error paths.>

- TC-01: <case> → <expected>

## Out of Scope

<What this plan will not touch. Write `None` only if truly nothing is excluded.>

## Open Questions

None.
