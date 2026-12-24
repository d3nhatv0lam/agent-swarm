---
name: d3n-test-audit
description: Test-strength audit skill for agent-swarm that picks edge cases by problem type, finds tests that would stay green when the code is wrong, and reports each uncovered risk as a GAP.
---

# Test Audit (`d3n-test-audit`)

Choose edge cases that fit the problem, and find tests that would still pass if the code were wrong.

- **`d3n-plan-intake`:** steps 1 and 4, before freezing the acceptance criteria.
- **`test-agent`:** steps 1 and 2, while writing tests. Report uncovered risks under `GAPS:`.
- **`quality-reviewer`:** steps 1, 2, 3 and 5, by reading only. Reviewers cannot run tests.

## 1. Choose the problem types

Pick 1–3 types from the diff (or the request, when planning) and give a one-line reason for each. Skip the other rows.

| Type | Look for |
|---|---|
| Calculation, range | Each side of a boundary, zero, negative, overflow, rounding |
| Many conditions | Decision table, missing combinations |
| State, workflow | Invalid transition, repeated action, resume |
| Parser, serialization | Malformed input, Unicode, roundtrip |
| Concurrency | Race, duplicate submit, stale lock, idempotency |
| File, network, database | Partial failure, timeout, rollback, cleanup |
| Permission, security | Wrong role, path escape, deny by default |
| Time | Time zone, DST, exact expiry |

## 2. Check test strength

For each risky behavior, imagine the code broken in one of these ways and name the test that would fail:

- wrong constant
- wrong branch
- missing side effect
- empty return
- missing validation

If no test would fail, that is a `GAP`. Also flag:

- **Tautological tests:** the expected value comes from the code under test or repeats its formula.
- **Tests tied to internals:** they break on a harmless refactor, or check calls instead of results.
- **Unrealistic mocks:** the mock returns, orders or fails in a way the real dependency does not.
- **Simulated crashes:** an injected exception does not prove crash or rollback behavior. That needs a stopped process or a real transaction, and a check of the state left behind.
- **Untested write order:** when the order of writes is a safety rule, make one write fail and check the files that remain. Finishing the command and then restoring a file does not test the order.
- **The wrong check refuses:** two checks can return the same error code, so the test stays green when one of them is gone. Build the input so that only one check can refuse, or assert the reason too. When an earlier check may rightly refuse first, assert the verdict and the set of reasons you accept.

Prefer the strongest property available: roundtrip, comparison with an independent oracle, idempotence, or an invariant. A single example is weaker.

## 3. Review to disprove

1. List the risks you see in the diff before reading the plan's Test Matrix.
2. Compare the two lists. A risk missing from the matrix still counts.
3. Spec silence is not permission: when the spec does not mention a harmful behavior, report it.

## 4. Ask of requirements

- Is each acceptance criterion measurable, so that a test can fail on it?
- Are the error, recovery and rollback behaviors stated?

Settle a "no" before freezing the plan. Do not leave it for the implementer to guess.

## 5. Report

Give one line per risk: `risk → test path:line`, or `risk → GAP`.

- **Covered:** list it under `Evidence:` in the verdict file.
- **`GAP` on a likely, harmful failure:** an `[Important]` finding. Name the input or state that reaches it.
- **No reachable path:** do not report it. Hypothetical risks are noise.
- **Considered but not judged:** a `[Minor]` finding with the reason, for example "real timeout behavior not judged: no test exercises it".

The verdict file format does not change.
