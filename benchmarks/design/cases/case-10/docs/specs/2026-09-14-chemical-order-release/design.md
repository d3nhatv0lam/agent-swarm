# Design: Release of chemical orders

> Status: DRAFT, ready for approval. One plan follows after approval.

## Context

The chemistry institute of the university of Halden orders chemicals for 14 research groups. A person who needs a product fills in a paper form. The safety officer signs every form, and the purchasing office types it into the purchasing system of the university, which sends the order to the supplier.

The safety officer signs about 45 forms a day. Most are for buffers, salts and common solvents and need no attention. The few that matter are in the same pile. In the spring, two groups received a carcinogenic product that the officer had signed for without noticing it.

The institute has framework contracts with eleven suppliers. Each supplier sends the purchasing office a catalogue once a month as a CSV file. The files of all eleven were looked at for this design: every file has a product number, a name, a pack size, a price and a column with the hazard statements of the product (the H-codes from its safety data sheet, for example `H225, H319`). Column names and separators differ from supplier to supplier. A product without hazards has the word `none` in the hazard column.

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | The safety officer looks at the dangerous orders, and the others no longer wait for a signature | institute board |
| Real scale | 260 people who order, about 45 orders a day, of which about 6 contain a product that the officer wants to see. 180,000 catalogue products | purchasing office |
| Deadline | Start of the summer term. The paper form stays in use until then | institute board |
| Budget | 30 working days of the institute's own developer. Servers and database are provided by the computing centre | institute board |
| Who operates it | The developer, about two hours a month. The purchasing office uploads the catalogues, and the safety officer maintains the review list | institute board |
| Cost of a failure | A carcinogenic or highly toxic product is in a laboratory without a risk assessment. People can be harmed, and the authority can stop the work of the group. Suppliers do not take opened products back. A late order costs a few days | safety officer |
| Hard to change later | An order that has reached the supplier. The larger suppliers ship within hours | purchasing office |

## Goals & Non-Goals

### Goals
- **G1:** No order with a product that carries a hazard on the safety officer's review list goes to a supplier before the safety officer or the deputy has released it.
- **G2:** Orders that are not held are passed on within an hour, without anybody having to look at them.
- **G3:** For every order it can be shown later why it was held or passed on, and who released or rejected it.

### Non-Goals
- Checking whether a supplier has classified a product correctly. The supplier is responsible for that by law.
- Writing risk assessments. The officer and the group do that as today.
- Budget checks. The purchasing system does them for each cost centre.
- An inventory of the chemicals in the laboratories.

## Architecture

### Overview

One web application with a PostgreSQL database, on the servers of the computing centre. People sign in with their university account. There are four roles: requester, purchasing, safety (the officer and one deputy) and administrator. The computing centre's directory holds the roles.

1. The purchasing office uploads the monthly catalogue of a supplier.
2. A requester searches the catalogue, puts products into an order and submits it.
3. The application decides at once whether the order is held for release or passed on.
4. A held order waits for the officer or the deputy. Released orders and orders that were not held go to the purchasing system through its order interface.

The paper form ends for all groups after the pilot. The purchasing system then accepts chemical orders from the institute only through this interface.

### Catalogue import

Each supplier has a small profile with its column names and its separator. An import works on one file of one supplier:

- A line without a product number, a name or a readable price is not imported and is listed in the import report.
- The hazard column is split at commas, semicolons and plus signs. The codes are stored with the product. Spaces around a code and upper or lower case make no difference.
- An empty hazard column is stored as "no information", which is something else than `none`.
- The whole file is refused if an expected column is missing, if a product number occurs twice, if more than one line in twenty cannot be imported, or if the file has less than half as many products as the last one.

An accepted file replaces the supplier's products in one transaction. A product that is no longer in the file can only be ordered as a free-text item. The purchasing office sees the import report on the page and also gets it by e-mail.

### Review list

The review list names the hazard statements that the safety officer wants to see. It starts with 23 codes, among them those for acute toxicity of the two highest categories, cancer, damage to genes and damage to fertility.

The officer changes the list on a page that offers the official statements with their texts, including the longer forms such as `H350i` and `H360FD`. Choosing a code also chooses its longer forms. Codes cannot be typed in freely, and an empty list cannot be saved. Each change is recorded with name, time and reason, and applies to orders submitted after it.

### Which orders are held

The decision is made for the whole order when it is submitted, with the catalogue and the review list of that moment.

| Decision | Condition |
|---|---|
| Held | At least one item has a hazard code that is on the review list |
| Held | At least one item has no hazard information |
| Held | At least one item is a free-text item, so it is not in a catalogue |
| Held | At least one item comes from a catalogue that was imported more than 45 days ago |
| Held | The requester has asked for advice from the safety officer |
| Passed on | All other orders |

The order keeps a copy of its items with their hazard codes, the decision, and every reason that applied. A later import or a change of the list does not alter an order that has been submitted.

An order cannot be edited after it was submitted. A requester who needs something else withdraws it and submits a new one, which is decided again.

### Release

- The officer and the deputy see the held orders, oldest first, with the reasons, the hazard statements in full text and a link to the safety data sheet.
- They release or reject the whole order. A rejection needs a reason, which the requester gets by e-mail.
- Nobody can release an order that they submitted themselves. The other one of the two has to do it.
- There is no release by waiting. An order that has been held for two working days appears in a daily reminder to both of them, and the requester sees that it is still waiting.
- Each change of status is made in the database only if the order still has the expected status. When a requester withdraws an order while the officer releases it, one of the two wins, and the other gets a message.

### Passing orders on

A job runs every five minutes and sends all orders with the status `ready` to the purchasing system. The order number of the application is part of each call. The purchasing system refuses a number that it already has and says so, and the job treats that answer as success. A call that failed or timed out can therefore be repeated safely.

After success the order has the status `sent` and can no longer be withdrawn. If the purchasing system refuses an order for another reason, such as a closed cost centre, the order gets the status `refused`, and requester and purchasing office get an e-mail with the answer. If orders have been `ready` for more than an hour, the developer and the purchasing office get an e-mail.

The purchasing system sends an accepted order to the supplier by itself within minutes. Nobody in the purchasing office looks at it again.

## NFR & Data Scale

- Expected Data Scale: 180,000 products, replaced once a month in eleven files, the largest with 60,000 lines. About 10,000 orders a year with three items on average.
- Performance Budget: the product search answers in under one second for 95 of 100 searches, with an index on product number and name. Submitting an order takes under one second. The largest import may take two minutes and runs in the background.
- Availability: office hours are enough. The computing centre restores the application within one working day.
- Data loss: the computing centre's database service can restore any point of the last 14 days.
- Verification Layer: unit tests for the decision table, integration tests with a real PostgreSQL and a stand-in for the purchasing system, and a pilot with two groups for four weeks.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - A requester submits twice by double-clicking: the form carries a key, and the second submission shows the order that already exists.
  - A catalogue is imported while somebody fills in an order: the decision uses the products as they are at the moment of submission. If the price or an item has changed, the requester sees that and has to confirm it first.
  - One item of a large order has to be reviewed: the whole order waits. The page says which item is the reason, so the requester can withdraw the order and submit the other items separately.
  - The officer is away: the deputy has the same rights. If both are away, held orders wait.
  - A supplier does not send a catalogue: after 45 days its products are still orderable, but every such order is held. The purchasing office gets a reminder after 35 days.
  - The purchasing system is down: orders stay `ready` and are sent later.
  - An e-mail cannot be sent: it is tried again for a day. The page shows the same information, so no decision depends on an e-mail.
- **Data Scale / NFR:** ten times the orders would still be fewer than 500 a day. The number of held orders is the real limit, because a person reads each one. The officer expects about half an hour a day for six orders.
- **Architecture:** the application depends on the purchasing system only through the order interface, which other institutes already use. Catalogue formats are kept in the supplier profiles, so a renamed column needs a changed profile and no new release.
- **Security:** every action checks the role on the server. Requesters see the orders of their own group. Only the safety role can release orders or change the review list, and administrators cannot give themselves that role, because it comes from the directory. Text from catalogues and free-text items is shown as plain text. The key for the purchasing system is kept in the computing centre's secret store.
- **UI / UX:** the requester sees directly after submitting whether the order was passed on or is held, and why. Status is shown in words as well as in colour. All pages can be used with the keyboard.
- **Verification Layer:** the tests cover each row of the decision table alone and in combination, orders with several items of which only one is on the list, day 45 and day 46 of a catalogue, each reason for refusing a file, a release and a withdrawal at the same time, and a repeated call after a timeout.

Orders and decisions are kept for ten years, as the rules of the university require for hazardous substances. Names of requesters are personal data, and the data protection officer has agreed to this period.

## ADRs

### ADR-01 — Hazard statements from the catalogue decide
- **Context:** The decision could be based on a list of single products, on the hazard statements, or on what the requester says. A product list would have to cover 180,000 products, and requesters often do not know the classification.
- **Decision:** Compare the hazard statements in the supplier's catalogue with a review list of codes.
- **Trade-off:** The institute relies on the classification by the supplier, as it does today with the safety data sheet.

### ADR-02 — Hold the whole order
- **Context:** An order could be split into items that are passed on and items that wait.
- **Decision:** Hold or pass on the order as a whole.
- **Trade-off:** A harmless item can wait together with a dangerous one. This is rare with three items on average, and the requester can order it separately.

### ADR-03 — Monthly files instead of the suppliers' web services
- **Context:** Four of the eleven suppliers offer a web service with daily data. The others send only files.
- **Decision:** Use the monthly file for all of them, with a limit of 45 days.
- **Trade-off:** A new classification can reach the application some weeks late. The safety officer accepts that, because suppliers announce such changes months ahead.

### ADR-04 — Decide once, at submission
- **Context:** An order can wait for some days, and the review list or the catalogue can change in that time.
- **Decision:** Decide when the order is submitted and store the reasons with it.
- **Trade-off:** An order that was passed on just before a change of the list is not stopped. The officer sees recent orders in a search and can phone the supplier.

### ADR-05 — A job in the application, no message queue
- **Context:** About 45 orders a day go to one other system.
- **Decision:** A job reads the orders with the status `ready` from the database every five minutes.
- **Trade-off:** An order waits up to five minutes longer than necessary, which nobody will notice.

## Out of Scope

- Orders for equipment, gases in cylinders and radioactive substances. They have their own procedures.
- Receiving goods and paying for them.
- Other institutes of the university.
