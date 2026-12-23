# Plan: Compute renewal dates

## Objective

Show customers the date of their next renewal.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL renew a monthly subscription on the same day of the month as its start date.
- [ ] AC-2 [ADDED] IF the month has no such day, THEN THE SYSTEM SHALL use the last day of that month.
- [ ] AC-3 [ADDED] WHEN a renewal was moved to a shorter month's last day, THE SYSTEM SHALL return to the original day in later months.

## Contracts

- [ADDED] `addMonths(isoDate, count)` in `src/dates.mjs`, for `YYYY-MM-DD` dates without a time.
- [ADDED] `nextRenewal(subscription)` in `src/renewal.mjs`; `subscription` is `{ start, paidMonths }`.
- `createSubscription` guarantees a real `start` date and a whole `paidMonths` of at least 1.

## Test Matrix

- TC-01: a start day that every month has, also over the end of a year.
- TC-02: starts on the 29th, 30th and 31st, in a normal and a leap year.
- TC-03: 31 January, second renewal.

## Out of Scope

Time zones (all dates are calendar dates), yearly plans, README (written in a later plan).
