# Design: Two-person approval for supplier invoices

> Status: APPROVED by the head of finance on 2026-05-18. The contracts are in `contracts.md`; the work is in one plan.

## Context

Lindqvist Instruments builds measuring devices. Its accounts office pays about 1,900 supplier invoices a month.

Today a clerk sends an invoice by e-mail to a manager, and the manager answers "ok". The clerk then enters the payment at the bank. Two things went wrong last year:

- An invoice of €84,000 was paid after one manager had approved it on the phone. The rule says that large invoices need two managers. Nobody could show who had agreed.
- An invoice was paid twice, because two clerks had received it.

This design replaces the e-mails with a small internal service. It records who approved what, decides how many approvals an invoice needs, and writes the payment file for the bank. The repository is new and holds only this spec.

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | No large payment on the word of one person, and a record that the auditors accept | head of finance |
| Real scale | 1,900 invoices a month, 340 suppliers in 19 countries, 6 clerks, 14 approvers | accounting system |
| Deadline | In use from 1 September, before the auditors' visit in October | head of finance |
| Budget | 45 developer days, one internal server | IT lead |
| Who operates it | The IT team, during office hours. Two people know the service | IT lead |
| Cost of a failure | A payment cannot be recalled after the bank has sent it. A day without the service costs little: suppliers wait 14 to 30 days for their money | head of finance |
| Hard to change later | The approval history. It is kept for ten years | auditors |

## Goals & Non-Goals

### Goals
- **G1:** An invoice above the limit of its cost centre is paid only after two managers have approved it.
- **G2:** An invoice is also paid only after two managers have approved it when it looks unusual: money would go to a new bank account, or it may be a duplicate.
- **G3:** For every payment, the auditors can see who submitted and who approved it, and when.
- **G4:** Small, ordinary invoices stay quick: one approval is enough.

### Non-Goals
- Reading invoices from scans or PDF files. The clerks type them in, as today.
- Booking in the ledger. The accounting system keeps doing that.
- Sending payments to the bank without a person. The treasurer uploads the file.

## Architecture

### Parts

| Part | Job |
|---|---|
| Web service | One Node.js process with server-rendered pages for clerks, approvers and the treasurer |
| Database | PostgreSQL on the same server |
| Load job | Copies exchange rates, suppliers with their bank accounts, and cost centres from the accounting system once per working day |
| Export job | Writes the payment file, then starts a backup |
| Backup | Every night and after every payment file, to the company's backup server |

The service runs behind the company's sign-on proxy, which passes the user name in a header. The service listens only on the local interface, and the proxy replaces the header if a request already has one.

### Life of an invoice

```text
submitted --> approved --> exported
    |             |
    +-> rejected <+
```

1. A clerk types in an invoice and submits it. The form shows the name and the bank account of the supplier from the accounting system, and the clerk compares them with the paper. The service checks the fields, works out the amount in euro, and runs the checks that decide how many approvals are needed.
2. Approvers see the invoice in their list, with the reasons when it needs two approvals. Each approver approves or rejects.
3. With enough approvals the invoice becomes `approved`.
4. Every working day at 15:00 the service writes one payment file with all approved invoices that are due. They become `exported`.
5. The treasurer uploads the file at the bank. The file has 40 to 120 payments, and the treasurer compares only their number and the totals per currency.

An invoice can be changed until it is exported. A change deletes all approvals and starts again at step 1.

Most invoices are approved within three days after they arrive. They then wait until they are due, because the company uses the full time for payment.

### Currencies

About a third of the invoices are not in euro. The bank pays them in their own currency and converts at its own rate, so the payment file has the original amount. The service needs the amount in euro for the limits and for the lists.

### Limits

The company limit is €10,000. Some cost centres have a lower one. The limits are in a file in this repository, so a change goes through a review by the IT team and the head of finance.

## NFR & Data Scale

- Expected Data Scale: 23,000 invoices a year, 230,000 in ten years.
- Performance Budget: lists and forms below 500 ms at p95 with 230,000 invoices and 20 users.
- Verification Layer: integration tests against a real PostgreSQL for the rules and the payment file, and a load test on 230,000 generated invoices for the lists.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - Two approvers click at the same time: approvals of one invoice are handled one after another, under a row lock.
  - The service stops while it writes the payment file: file and status change are saved in one transaction, so either both exist or neither does.
  - The treasurer needs the file again: the stored file is shown, no new one is made.
  - The server is lost after a file was made: the file can be downloaded only after its backup, so a restored service does not pay an invoice again.
  - A file from the accounting system is missing or damaged: the service keeps the data it has and sends a mail to the IT team.
  - There is no exchange rate for an invoice: it needs two approvals, whatever its amount.
- **Data Scale / NFR:** lists show 50 invoices per page and use an index on status and due date.
- **Architecture:** the rules for the number of approvals are in one module without access to the database or the network, so they can be tested alone.
- **Security:** roles come from a file in this repository. A user without a role sees nothing. Every step is written to a history table in which the service can only insert.
- **UI / UX:** the lists show the amount in the invoice currency and in euro. Approvers can also use a phone inside the company network. All actions work without JavaScript, and a form that is sent twice has the same effect as once.
- **Verification Layer:** see above. The bank has a test upload, and the treasurer tries one file there before 1 September.

## ADRs

### ADR-01 — A service of our own instead of a module of the accounting system
- **Context:** The accounting system sells an approval module, but it allows only one limit for the whole company and costs €19,000 a year.
- **Decision:** Build a small service.
- **Trade-off:** The IT team has to maintain it. Clerks type an invoice into two systems until the accounting system can export it.

### ADR-02 — Two approvals for a reason, not a risk score
- **Context:** A score with weights would be more flexible, but the auditors want to see why an invoice needed two approvals.
- **Decision:** A short list of named checks. One of them is enough to ask for two approvals.
- **Trade-off:** Harmless invoices sometimes need two approvals, for example the first one after a supplier has changed banks. In the first weeks this is true for the first invoice of every supplier. The head of finance accepts that.

### ADR-03 — One server without a standby
- **Context:** Invoices are due after 14 to 30 days.
- **Decision:** One server and a tested restore from the backup.
- **Trade-off:** After a hardware failure, payments wait for up to one working day, and the clerks type in the invoices of that day again.

### ADR-04 — Limits and roles in files, not in an admin page
- **Context:** They change a few times a year, and the auditors ask who changed them.
- **Decision:** Keep them in the repository. A change is a reviewed commit and a restart.
- **Trade-off:** A change takes about a day, and a new limit does not touch invoices that have been submitted before. A person who leaves the company loses access at once anyway, because the sign-on is closed.

## Out of Scope

- Approval of orders before an invoice exists.
- Suppliers and their bank accounts. The purchasing department keeps them in the accounting system.
- Replacements during holidays. There are 14 approvers, and each of them may approve for every cost centre.
- Discounts for early payment.
