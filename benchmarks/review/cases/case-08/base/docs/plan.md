# Plan: Accept readable durations in the settings

## Objective

Let users write `timeout: "1h30m"` in the settings file.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL read a duration made of hours, minutes and seconds, in that order, each at most once, such as `1h30m`, `90s` or `2h`.
- [ ] AC-2 [ADDED] IF the text has any other form, THEN THE SYSTEM SHALL throw a TypeError that shows the value.
- [ ] AC-3 [ADDED] IF the duration is zero or longer than 24 hours, THEN THE SYSTEM SHALL throw a RangeError.
- [ ] AC-4 [ADDED] WHERE the settings have no timeout, THE SYSTEM SHALL use 30 seconds.

## Contracts

- [ADDED] `parseDuration(text)` in `src/duration.mjs`; returns whole seconds.
- [MODIFIED] `readSettings(raw)` returns `timeoutSeconds`. `raw` is the parsed settings object.
- A part may exceed its usual range: `90m` is valid.

## Test Matrix

- TC-01: each unit alone and combined; a part above 59.
- TC-02: wrong order, repeated unit, unknown unit, no unit, spaces, sign, fraction, upper case, empty, not a string.
- TC-03: zero; exactly 24 hours; one second more; a number too large for a float.
- TC-04: settings with and without `timeout`, and with a bad one.

## Out of Scope

Days, milliseconds, README (written in a later plan).
