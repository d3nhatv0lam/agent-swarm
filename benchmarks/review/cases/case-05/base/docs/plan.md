# Plan: Split an amount over invoice lines

## Objective

Spread a discount or a credit note over the lines of an invoice without losing a cent.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL split a total in proportion to the line amounts, and the parts SHALL add up to the total.
- [ ] AC-2 [ADDED] WHEN cents are left after rounding, THE SYSTEM SHALL give them to the lines with the largest remainders, the earlier line first on a tie.
- [ ] AC-3 [ADDED] THE SYSTEM SHALL accept a negative total, which is a credit note.
- [ ] AC-4 [ADDED] IF there are no lines, or every line amount is zero, THEN THE SYSTEM SHALL throw a RangeError.

## Contracts

- [ADDED] `allocate(totalCents, weights)` in `src/allocate.mjs`; returns whole cents in the order of `weights`.
- [ADDED] `applyAdjustment(invoice, totalCents)` in `src/invoice.mjs`; returns a new invoice whose lines carry `adjustmentCents`.
- Line amounts are whole cents, zero or more, checked by `createInvoice`.

## NFR

Totals and line amounts stay below 10,000,000 cents, so products stay exact.

## Test Matrix

- TC-01: even and uneven splits; the parts add up.
- TC-02: the remainder order, with a tie.
- TC-03: a credit note.
- TC-04: no lines, zero lines, a total that is not whole cents.

## Out of Scope

Taxes, currencies without cents, README (written in a later plan).
