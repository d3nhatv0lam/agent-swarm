# Plan: Show the free time in a day

## Objective

Given the meetings of a day, return the gaps that can still be booked.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL return the free slots inside working hours, in time order.
- [ ] AC-2 [ADDED] WHEN meetings overlap, touch or contain each other, THE SYSTEM SHALL return no slot between them.
- [ ] AC-3 [ADDED] WHEN a meeting lies partly or fully outside working hours, THE SYSTEM SHALL count only the part inside.
- [ ] AC-4 [ADDED] THE SYSTEM SHALL accept meetings in any order and leave the given list unchanged.

## Contracts

- [ADDED] `freeSlots(day, meetings)` in `src/slots.mjs`. `day` and every meeting are `{ start, end }` in whole minutes since midnight, end exclusive.
- Every meeting comes from `createMeeting`, which guarantees whole minutes and `start < end`. `day` is a constant with `start < end`.

## NFR

At most 50 meetings a day.

## Test Matrix

- TC-01: no meetings; one meeting in the middle.
- TC-02: overlapping, touching and contained meetings.
- TC-03: meetings that start before, end after, lie outside, or cover the whole day.
- TC-04: unsorted input, input unchanged.

## Out of Scope

Time zones, meetings over midnight, a minimum slot length, README (written in a later plan).
