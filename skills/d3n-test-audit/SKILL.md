---
name: d3n-test-audit
description: Test-strength audit skill for agent-swarm that picks edge cases by problem type, finds tests that would stay green when the code is wrong, and reports each uncovered risk as a GAP.
---

# Test Audit (`d3n-test-audit`)

Choose edge cases that fit the problem, and find tests that would still pass if the code were wrong.

- **`d3n-plan-intake`:** steps 1 and 3, before freezing the acceptance criteria.
- **`test-agent`:** steps 1 and 2, while writing tests. Report uncovered risks under `GAPS:`.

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

## 3. Ask of requirements

- Is each acceptance criterion measurable, so that a test can fail on it?
- Are the error, recovery and rollback behaviors stated?
- Does normal use hold? Play one week of it on paper, step by step, with what is stored after each step: the same action several times in a row, what each field and selection holds afterwards, every way in which people write an input (separators, units, short forms), a double tap, leaving or cancelling while something runs, coming back later or the next day. If a likely step stores a wrong value, changes the wrong item or loses data without a clear sign, the answer is "no", also when a criterion asks for exactly that.

Settle a "no" before freezing the plan. Do not leave it for the implementer to guess.
