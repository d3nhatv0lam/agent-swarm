# Plan: Retry the exchange rate request

## Objective

The rates service is briefly unavailable a few times a day. Retry instead of failing the checkout page.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] IF the service answers with a 5xx status, or the request fails or times out, THEN THE SYSTEM SHALL try again, up to 3 attempts in total.
- [ ] AC-2 [ADDED] THE SYSTEM SHALL wait 200 ms before the second attempt and 400 ms before the third.
- [ ] AC-3 [ADDED] IF the service answers with a 4xx status, THEN THE SYSTEM SHALL fail without another attempt.
- [ ] AC-4 [ADDED] IF the last attempt fails, THEN THE SYSTEM SHALL throw its error.

## Contracts

- [MODIFIED] `getRates(currency, { fetch, sleep })` in `src/rates.mjs`. Production uses the global `fetch` of Node 22; both options exist for tests.
- The service answers `{ "rates": { "<currency>": <number> } }` with status 200, and `{ "error": "<text>" }` with any other status.
- Each attempt times out after 2 seconds.

## Test Matrix

- TC-01: success at the first attempt; the URL.
- TC-02: 503, then success; a network failure, then success; the waits.
- TC-03: 404 → one attempt.
- TC-04: 503 three times → the error, after 3 attempts.

## Out of Scope

Caching, a fallback rate, README (written in a later plan).
