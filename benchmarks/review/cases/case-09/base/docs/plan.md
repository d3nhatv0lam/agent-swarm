# Plan: Export contacts as CSV

## Objective

Let users back up their contacts as CSV and import the file again later.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL write a header `name,email,note` and one line per contact.
- [ ] AC-2 [ADDED] WHEN an exported file is imported again, THE SYSTEM SHALL return the same contacts.
- [ ] AC-3 [ADDED] WHEN there are no contacts, THE SYSTEM SHALL write only the header.

## Contracts

- [ADDED] `exportContacts(contacts)` in `src/contacts.mjs`; returns text with `\n` line ends and a final line end.
- `importContacts(text)` and `parseCsv(text)` exist and do not change. Users also import files made by hand.
- Every contact has the string fields `name`, `email` and `note`, saved exactly as the user typed them; each may be empty.

## NFR

At most 5,000 contacts.

## Test Matrix

- TC-01: the exact text for a simple contact.
- TC-02: roundtrip with commas, quotes, line breaks, empty fields and Unicode.
- TC-03: no contacts.

## Out of Scope

Escaping spreadsheet formulas (the file is a backup that only this app reads), README (written in a later plan).
