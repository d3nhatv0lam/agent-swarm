# Frozen Contracts & Invariant Registry — Two-person approval for supplier invoices

## Invariants

- **INV-01** — An invoice is exported only when it has the number of approvals that C-05 requires, all given for its current version.
- **INV-02** — Nobody approves an invoice that they have submitted or changed themselves, in any version.
- **INV-03** — An invoice is in at most one payment file.
- **INV-04** — The history table is only added to. No code path updates or deletes its rows.
- **INV-05** — Amounts and rates are never handled as floating point numbers.

## Contracts

### C-01 — Invoice fields

| Field | Rule |
|---|---|
| `supplierId` | An active supplier (C-09) |
| `invoiceNumber` | 1 to 40 characters, trimmed |
| `amount` | Decimal string above zero, at most 12 digits before the point, and after it at most as many as ISO 4217 gives for the currency |
| `currency` | One of the codes in ISO 4217, in upper case |
| `invoiceDate` | Calendar date, not in the future, not more than two years ago |
| `dueDate` | Calendar date, not before `invoiceDate` |
| `costCentre` | An active cost centre (C-09) |

- A missing or invalid field refuses the form with status 422 and a message for each field. Nothing is stored.
- Unknown fields are ignored.
- The invoice is stored with these fields, its version, its status, `amount_eur` (C-02) and its reasons (C-04).

### C-02 — Amount in euro
- `toEur(amount, currency, invoiceDate, rates)` returns the amount in euro, rounded up to the full cent:
  - `EUR` returns the amount itself.
  - Any other currency uses the newest rate that was published on or before `invoiceDate` and is at most 7 days older than it.
  - Without such a rate the result is `null`. The pages then show `no rate`, and C-04 asks for a second approval.
- The result is stored in `amount_eur` when the invoice is submitted or changed. A later rate does not change it.

### C-03 — Limits
- `config/limits.json` has the shape `{ "company": "10000.00", "costCentres": { "<id>": "<amount>" } }`, all in euro.
- `limitFor(costCentre, limits)` returns the limit of the cost centre, or the company limit when it has none of its own. The head of finance wants it that way for new cost centres.
- The service refuses to start when an amount is not a decimal string above zero, when a cost centre limit is higher than the company limit, or when a cost centre does not exist. Cost centre ids are never reused or renumbered.

### C-04 — Checks
- `runChecks(invoice, facts)` returns the list of reasons for a second approval. `facts` has:
  - `limit`: the result of `limitFor`;
  - `iban`: the bank account of the supplier;
  - `paidIbans`: the accounts in all earlier payment files to this supplier;
  - `similar`: other invoices of this supplier that are not rejected.

| Reason | Condition |
|---|---|
| `over-limit` | `amount_eur` is greater than `limit` |
| `no-rate` | `amount_eur` is `null` |
| `new-account` | `iban` is not in `paidIbans` |
| `possible-duplicate` | An invoice in `similar` has the same `invoiceNumber`, apart from upper and lower case, or the same `amount`, `currency` and `invoiceDate` |

- The checks run in the transaction that stores the invoice, on submit and on every change, so that a clerk sees at once whether two approvals are needed. The transaction locks the supplier row, so that two clerks cannot submit the same invoice side by side without a reason.
- The pages show the reasons to the approvers.

### C-05 — Approvals and status
- An invoice needs two approvals when its list of reasons is not empty, otherwise one.
- Approvals are rows in `approvals(invoice_id, version, user_name, at)` with a unique key on the first three columns. Repeated clicks by one person therefore count once.
- Everyone who has submitted or changed the invoice is stored in `editors(invoice_id, user_name)`. If the approver is one of them, the answer is 403.
- The forms for approve, reject and change carry the version that the user saw. If the invoice has changed since, the answer is 409 and the page shows the new version.
- Every action locks the supplier row first and then the invoice row. These are all allowed steps; any other one gets status 409:

| From | Action | To |
|---|---|---|
| none | submit | `submitted`, version 1 |
| `submitted` | approve, not enough approvals yet | `submitted` |
| `submitted` | approve, enough approvals | `approved` |
| `submitted`, `approved` | reject | `rejected` |
| `submitted`, `approved`, `rejected` | change | `submitted`, next version, without approvals |
| `approved` | export | `exported`, final |

### C-06 — Payment file
- At 15:00 on working days (Monday to Friday, also on public holidays), the export job writes one file with every `approved` invoice whose `dueDate` is in the past, today or on the next working day. No such invoice means no file.
- In one transaction, the job locks these invoices, counts the rows in `approvals` for the current version of each one again, compares the number with C-05, and saves the file, its number, one row per payment and the status `exported`. If a number does not match, nothing is saved and the IT team gets a mail.
- The file has the bank's CSV format: UTF-8, separator `;`, every value in double quotes, and a double quote inside a value written twice. The first line has the column names. Each payment is one line:

| Column | Value |
|---|---|
| `file` | Running number of the file. The bank refuses a number that it has already received |
| `execution_date` | Day of the export, YYYY-MM-DD |
| `payer_iban` | From `config/payer.json`, `{ "iban": "<IBAN>" }` |
| `supplier`, `iban` | Name and bank account of the supplier |
| `amount` | Amount of the invoice, with a point and as many decimals as ISO 4217 gives for the currency |
| `currency` | Currency of the invoice. The bank converts it itself |
| `reference` | Invoice number |

- After the transaction the job runs a backup and then marks the file as released. Only a released file can be downloaded, so a restored database always knows every file that may have reached the bank.
- A second start on the same day makes no second file. If the last file is not released yet, for example after a failed backup, it runs the backup again and releases it. After three failed attempts within an hour the IT team gets a mail. A restore ends with the same command.

### C-07 — Sign-on and roles
- The service listens only on `127.0.0.1`. The sign-on proxy on the same server removes any `X-Remote-User` header of a request and sets its own.
- The service changes the user name to lower case before it uses or stores it anywhere.
- `config/roles.json` maps a user name in lower case to one or more roles. A request without the header gets status 401. A user without the role for an action gets status 403:

| Action | Roles |
|---|---|
| Submit, change | `clerk` |
| Approve, reject | `approver` |
| Download a payment file | `treasurer` |
| Read lists, invoices and their history | `clerk`, `approver`, `treasurer`, `auditor` |

- The service refuses to start when a file in `config/` is missing, is not valid JSON or has an unknown key, role or invalid value.

### C-08 — History and forms
- Every submit, change, approval, rejection, export and download adds one row to the history: time, user name, action, invoice or file, version, the fields of the invoice and its reasons.
- The page of an invoice shows its history, and the page of a file shows its payments with the people who submitted and approved them.
- Every form has a random token that is stored with the user name and used up in the transaction of its action. A second use shows the result of the first one. A missing, unknown or foreign token gets status 403.

### C-09 — Files from the accounting system
- The accounting system writes three CSV files to `/srv/accounting/export/` at 16:30 on working days, in the same format as C-06:

| File | Columns |
|---|---|
| `rates.csv` | `date` (YYYY-MM-DD), `currency`, `eur_per_unit` (decimal string above zero). 11 currencies |
| `suppliers.csv` | `id`, `name`, `iban` (valid check digits) |
| `cost-centres.csv` | `id`, `name` |

- The load job runs at 17:00. It takes a file completely or not at all: if the file is missing, older than one working day or without any data line, or has a wrong column name or an invalid value in any line, the table stays as it is and the IT team gets a mail.
- Rates are added, never removed. Suppliers and cost centres are updated by `id`. Those that are no longer in the file become inactive: existing invoices keep them, but new and changed ones cannot use them.
- Mails to the IT team go through the server's `sendmail` command to the address in `config/mail.json`, `{ "to": "<address>" }`.
