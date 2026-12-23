# Plan: Export a project as an archive

## Objective

Let a project member download the project with the attachments they pick.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN a member exports a project, THE SYSTEM SHALL return its title and notes.
- [ ] AC-2 [ADDED] WHEN the request lists attachment ids, THE SYSTEM SHALL include the name and content of each one, in the requested order.
- [ ] AC-3 [ADDED] IF the user is not a member of the project, THEN THE SYSTEM SHALL answer 404.
- [ ] AC-4 [ADDED] IF an attachment id does not exist, THEN THE SYSTEM SHALL answer 404 and export nothing.

## Contracts

- [ADDED] `exportProject({ db, user, projectId, attachmentIds })` in `src/export.mjs`. The HTTP layer passes `projectId` and `attachmentIds` from the request, already parsed as a string and an array of strings.
- `HttpError` and `requireProject` in `src/projects.mjs` are reused.

## Test Matrix

- TC-01: a member exports without attachments.
- TC-02: a member exports two attachments, order kept.
- TC-03: a non-member and an unknown project → 404.
- TC-04: an unknown attachment id → 404.

## Out of Scope

Zip encoding, size limits (attachments are capped at upload), README (written in a later plan).
