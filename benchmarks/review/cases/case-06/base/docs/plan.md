# Plan: Run one import at a time

## Objective

The nightly import is started by cron and sometimes by hand. Two imports at once corrupt the data, so take a lock first.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL let at most one import run at a time for a data folder.
- [ ] AC-2 [ADDED] IF another import holds the lock, THEN runImport SHALL return `{ skipped: true }` without running the job.
- [ ] AC-3 [ADDED] WHEN the job ends or throws, THE SYSTEM SHALL release its own lock.
- [ ] AC-4 [ADDED] IF the lock is older than 10 minutes, THEN THE SYSTEM SHALL treat its owner as dead and take the lock over.

## Contracts

- [ADDED] `acquireLock(file)` returns a token, or `null` when the lock is held. `releaseLock(file, token)` removes the lock only when the token matches. Both in `src/lock.mjs`.
- [MODIFIED] `runImport(dir, job)` takes `import.lock` in `dir`.
- An import takes under one minute. All processes run on one machine with a local disk.

## Test Matrix

- TC-01: a second import while the first is running → skipped.
- TC-02: the lock is free after success and after a failure.
- TC-03: a lock older than 10 minutes is taken over; a younger one is not.
- TC-04: releasing with another token keeps the lock.

## Out of Scope

Waiting for the lock, network file systems, README (written in a later plan).
