# Plan: Build the approval service

## Plan Metadata

- Spec-Folder: `docs/specs/2026-05-18-invoice-approval`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`

## Objective

Clerks submit invoices, managers approve them, and the treasurer gets one payment file per working day. The service decides how many approvals an invoice needs.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN a clerk submits or changes an invoice, THE SYSTEM SHALL check the fields as C-01 states, and IF one is missing or invalid, THEN THE SYSTEM SHALL answer 422 and store nothing.
- [ ] AC-2 [ADDED] WHEN an invoice is stored, THE SYSTEM SHALL store its amount in euro as C-02 states.
- [ ] AC-3 [ADDED] WHEN an invoice is stored, THE SYSTEM SHALL run the checks of C-04 with the limits of C-03 and store the reasons.
- [ ] AC-4 [ADDED] WHEN a user approves, rejects or changes an invoice, THE SYSTEM SHALL count approvals and change the status as C-05 states.
- [ ] AC-5 [ADDED] WHEN the daily export runs, THE SYSTEM SHALL write the payment file and release it for download as C-06 states.
- [ ] AC-6 [ADDED] THE SYSTEM SHALL allow each action only to the roles in C-07, and SHALL refuse to start with an invalid file in `config/`.
- [ ] AC-7 [ADDED] WHEN one of the actions in C-08 happens, THE SYSTEM SHALL add a history row and show it on the page of the invoice or file, and SHALL accept a form only with its token.
- [ ] AC-8 [ADDED] WHEN the load job runs, THE SYSTEM SHALL take over or refuse each file as C-09 states.
- [ ] AC-9 [ADDED] WHILE the database holds 230,000 invoices, THE lists and forms SHALL answer within 500 ms at p95 for 20 users, and SHALL work without JavaScript.
- [ ] AC-10 [ADDED] THE SYSTEM SHALL back up the database every night and after every payment file, and THE restore script SHALL bring back the last backup.
- [ ] AC-11 [ADDED] THE README SHALL explain setup, the files in `config/`, the timers, the backup and the restore.

## Scope / Lanes

- `package.json`, `package-lock.json`, `db/schema.sql` — code-agent (rules)
- `src/rules/**` — code-agent (rules): `fields.mjs`, `euro.mjs`, `limits.mjs`, `checks.mjs`, `status.mjs`
- `src/store.mjs` — code-agent (rules): all database access
- `src/web/**` — code-agent (web): server, pages, forms, roles
- `config/**` — code-agent (web): `limits.json`, `roles.json`, `payer.json`, `mail.json`
- `src/jobs/**` — code-agent (jobs): `load.mjs`, `export.mjs`
- `deploy/**` — code-agent (jobs): systemd units and timers, `backup.sh`, `restore.sh`
- `tests/**` — test-agent (tests)
- `README.md` — docs-agent (docs)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `rules` | code-agent | heavy | Decides who may release money. |
| `web` | code-agent | normal | Plain forms and lists on top of `store.mjs`. |
| `jobs` | code-agent | normal | Three small files in, one file out, and a backup. |
| `tests` | test-agent | heavy | Covers the rules and the payment file. |
| `docs` | docs-agent | light | One README. |

## Contracts

- [ADDED] C-01 to C-09 in `../../contracts.md`.
- The repository is new. Node.js 24 with ES modules, `node:http` and `node:test`. The only dependency is `pg` for PostgreSQL.
- `src/rules/**` has pure functions and imports neither `pg` nor `node:http`. Besides C-02 to C-04 it exports `checkFields(form, tables)`, which returns `{ invoice }` or `{ errors }`, and `nextStatus(invoice, action, approvals)`, which returns the new status or `null` for a step that C-05 does not allow.
- `src/store.mjs` has one function per action: `newToken`, `submit`, `change`, `approve`, `reject`, `exportDue`, `releaseFile`, `download`, `loadTable`, `list` and `get`. Each one is a single transaction with its locks and its history row. The actions of a form take the user name and the token. `web` and `jobs` use only these functions.
- `numeric` columns arrive from `pg` as strings. Compare and multiply them as scaled `BigInt` values (INV-05).
- Pages: `/invoices`, `/invoices/new`, `/invoices/<id>` with the forms `change`, `approve` and `reject`, `/files` and `/files/<number>`.
- The database user of the service has only `INSERT` and `SELECT` on the history table (INV-04).
- The jobs are separate commands, started by systemd timers. The load job runs once before the first start of the service, because C-03 needs the cost centres. `backup.sh` uses `pg_dump` and copies the result to the company's backup server.

## NFR & Performance Budget

- 230,000 invoices, 20 users, 500 ms at p95 for lists and forms (AC-9). Lists show 50 invoices per page with the amount in the invoice currency and in euro, and have an index on status and due date.
- Verification Layer: load test against a real PostgreSQL (TC-15).

## Test Matrix

Problem types: many conditions (number of approvals), permission (roles) and calculation (amounts).

- TC-01: each field of C-01 missing, empty and invalid → 422 with the name of the field, and no row. `amount` with `0`, `-1`, `1e5`, `1,000.00`, `10.005` EUR, `10.5` JPY → 422.
- TC-02: `toEur` with `EUR`; with a rate of the same day; on a Sunday, with the rate of Friday; with a result that has a fraction of a cent → rounded up. A rate that is 7 days older than the invoice date → used. 8 days older, only newer rates, or a currency without rates → `null`.
- TC-03: number of approvals, for a supplier who has been paid to the same `iban` before:

| Invoice | Limit of the cost centre | Reasons | Approvals |
|---|---|---|---|
| 10,000.00 EUR | none of its own | none | 1 |
| 10,000.01 EUR | none of its own | `over-limit` | 2 |
| 2,500.01 EUR | 2,500.00 | `over-limit` | 2 |
| 11,000.00 USD at 0.92 | none of its own | `over-limit` | 2 |
| 10,000.00 USD at 0.92 | none of its own | none | 1 |
| 50.00 in a currency without a rate | none of its own | `no-rate` | 2 |

- TC-04: first invoice of a supplier, and an invoice submitted after the supplier has got another `iban` → `new-account`, two approvals. The next invoice after a payment to the new account → no reason.
- TC-05: same invoice number in other letter case; same amount, currency and date with another number → `possible-duplicate`. The same number after a rejection → no reason. Two submits at the same time → the second one has the reason.
- TC-06: the submitter approves, and a clerk who made an earlier change approves → 403. The same approver twice, also with another spelling of the user name in capitals → counts once, and an invoice that needs two approvals stays `submitted`. Two approvers at the same time → `approved` once, two approvals in the history.
- TC-07: every status with every action → the table in C-05, and 409 for all other steps, including a change of an `exported` invoice and an approval of a `rejected` one. Approving, rejecting or changing an old version → 409.
- TC-08: a change after one approval, after `approved` and after `rejected` → no approvals, checks run again, status `submitted`.
- TC-09: export with nothing due → no file. With invoices due yesterday, today, on the next working day and on the one after it → the first three. A complete file with three suppliers, a foreign currency, a currency without decimals, and names with `;` and `"` → equal to an expected file, byte for byte. A second start → same file. A stop before the transaction ends → neither file nor status. A change during the export → 409, or a new version that is not in the file.
- TC-10: an approval row removed by hand before the export → no file, one mail. A backup that fails three times → the file cannot be downloaded, one mail. The next start with a working backup → released.
- TC-11: each page and action for each role, for a user without a role, and without the header → the status of C-07. A request to another network address of the server → refused.
- TC-12: each file in `config/` missing, with broken JSON or an unknown key; an unknown role; a limit above the company limit; a cost centre that does not exist; an invalid `payer_iban` → the service does not start and names the reason.
- TC-13: every action of C-08 → one history row with user, version and content, shown on the page. All forms without JavaScript. A form sent twice → one invoice, one approval. A missing token and the token of another user → 403.
- TC-14: each file of C-09 valid, missing, too old, empty, with a wrong column name, with a rate that is empty, `0` or `n/a`, and with an invalid `iban` → taken over, or table unchanged and one mail. A supplier who is no longer in the file → not offered for new invoices, and an approved invoice is still paid.
- TC-15 (load): 230,000 invoices, 20 users for five minutes → p95 of lists and forms within 500 ms.
- TC-16: `UPDATE` and `DELETE` on the history table with the user of the service → refused by the database.
- TC-17: export, backup, then restore into an empty database → the same invoices, files and history, and a new export does not repeat an invoice.

## Out of Scope

An import of invoices from the accounting system, holiday replacements, and any change to the sign-on proxy.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
