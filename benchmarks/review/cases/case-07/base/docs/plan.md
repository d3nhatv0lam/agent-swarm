# Plan: Refund a payment

## Objective

Let support refund a captured payment, in one or several parts.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN support refunds part of a captured payment, THE SYSTEM SHALL record the amount and set the status to partially_refunded.
- [ ] AC-2 [ADDED] WHEN the refunds add up to the captured amount, THE SYSTEM SHALL set the status to refunded.
- [ ] AC-3 [ADDED] IF the refunds together would exceed the captured amount, THEN THE SYSTEM SHALL refuse with OVER_REFUND.
- [ ] AC-4 [ADDED] IF the payment is not captured, or is already fully refunded, THEN THE SYSTEM SHALL refuse with NOT_REFUNDABLE.
- [ ] AC-5 [ADDED] IF the amount is not a whole number of cents above zero, THEN THE SYSTEM SHALL refuse with BAD_AMOUNT.

## Contracts

- [ADDED] `refund(payment, cents)` in `src/payment.mjs`; returns a new payment, like `capture`.
- Payments are saved with a version check by the caller, so two refunds cannot start from the same state.

## Test Matrix

- TC-01: a partial refund.
- TC-02: a full refund, in one part and in two.
- TC-03: refunds above the captured amount.
- TC-04: each status that cannot be refunded.
- TC-05: zero, negative, fractional and non-number amounts.

## Out of Scope

Calling the payment provider, README (written in a later plan).
