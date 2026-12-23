# Design: Short links for the summer reading programme

> Status: DRAFT, ready for approval. The plans follow after approval.

## Context

The library association runs a reading programme for children every summer. Each participating library gets posters and bookmarks with a QR code:

| Item | Number | QR code |
|---|---|---|
| Poster, A3 | 50,000 | 8 cm wide, in the lower right corner |
| Bookmark, 5 × 15 cm | 600,000 | 1 cm wide, under the reading list on the back |

Last year all items carried the same code, `https://lesesommer.example`. It led to the association's start page. Readers had to search for their library there, and the association could not say which libraries used the material.

This year the layout stays the same, but every library gets its own code. It leads to the page of that library: opening hours, reading list, events. The pages belong to the libraries and move from time to time. Last July a district changed its website, and the links of 40 libraries on the start page were dead for nine days, because nobody had told the association.

This design adds the service behind the codes, `lies.example`. It does not touch the pages themselves.

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | Bring readers from a poster or bookmark straight to the page of their library | programme office |
| Real scale | 2,600 libraries, 650,000 printed items, about 1.4 million scans over the ten weeks, nine out of ten from bookmarks. Around 90 pages move during a programme | last year's numbers |
| Deadline | The print files go to the printer on 8 May. The programme runs from 15 June to 23 August | programme office |
| Budget | 20 days of one freelance developer in April and May, for all web work of the programme. €80 a month for hosting. Printing costs €46,000 and is paid once | programme office |
| Who operates it | The programme office looks after the links. The hosting partner watches the alarms, restarts services and installs updates during office hours. Its developers can repair faults for an hourly fee, and €1,500 are set aside for that | programme office |
| Cost of a failure | If the service is away for some hours, readers try again later. Dead or wrong links are worse: readers of that library find nothing until somebody corrects them, and the ministry, which pays for the programme, asked about the nine days last year | programme office |
| Use of the numbers | Scans per library in the closing report to the ministry in October | programme office |
| Hard to change later | Everything that is printed, and the domain | programme office |

## Goals & Non-Goals

### Goals
- **G1:** A reader who scans a printed code with a phone gets to the page of the right library.
- **G2:** The programme office can change the target of a code after printing, and the change is live on the same working day.
- **G3:** The closing report shows how often the codes of each library were scanned.
- **G4:** The service stores nothing that identifies a reader. Many of them are children.

### Non-Goals
- Links for other programmes of the association.
- Counting unique readers. The report speaks of scans.
- Hosting or changing the library pages.

## Architecture

### Overview

| Part | Job |
|---|---|
| Web service | One container at the hosting partner. Answers the printed addresses and serves the editor page |
| Database | One small managed PostgreSQL with a daily backup |
| Code script | Creates the printed addresses and the QR images for the printer |

### What is printed

An item cannot be changed once it is printed. Its address therefore carries everything that we may want to know about it later, and a signature that shows that it is one of ours:

`https://lies.example/<data>.<signature>`

| Part | Content |
|---|---|
| `data` | Format version, library number, kind of item, print run and date of issue, as JSON in base64url |
| `signature` | Ed25519 signature over `data`, in base64url |

An address has about 200 characters. The script creates two for each library, one for posters and one for bookmarks, and writes them as QR images in SVG format, as the printer asks for. The private key stays in the association's password safe and is only needed for a new print run. The service holds the public key.

The first targets come from the order forms. The form showed each library its page under the address that it had entered, and the library confirmed it. Before the office approves the print files on 8 May, it opens the printer's PDF on a screen, scans the codes of 20 libraries and compares the page that opens.

### Redirect

1. Check the signature and read the library number and the kind of item.
2. Look up the target of the library. The service keeps all targets in memory, loads them at the start and again every 60 seconds.
3. Answer `302` with `Cache-Control: no-store`, because a target can change.
4. After the answer, add one to `scans(library, item, day)`. Requests from known link-preview agents are not counted.

When the database is not reachable, the service continues with the targets in memory, and the scans of that time are not counted. After a restart without a database, and for an address without a valid signature or with an unknown library, it leads to the association's search page for libraries.

### Editor page

An editor searches the library, enters the new address, and optionally the day from which it applies. The page accepts only `https` addresses, opens the address, shows the title of the page it finds, and offers a link to look at it. A change without a day is live within a minute. The page keeps the old address, the time and the editor's name, and an earlier target can be put back with one click.

Every night the service opens all targets once. The office gets a mail with the ones that did not answer or that lead to another address than the day before. The check changes nothing by itself: the office asks the library. All three members of the programme office are editors and log in through the association's sign-on.

### Report

The editor page has a table with the scans per library and week, and an export as CSV for the closing report.

### Plan split

| Plan | Scope | Days | Depends on |
|---|---|---|---|
| `01-codes-and-redirect` | Tables, signed addresses, QR images, redirect | 5 | none |
| `02-editor-page` | Search, changes, history, nightly check, sign-on | 3 | 01 |
| `03-scans-and-report` | Counting, table, export | 2 | 01 |

Plan 01 is finished by 24 April because of the printer. The sign-up form (see Out of Scope) is built next, in 8 days, and plans 02 and 03 follow. Together that is 18 of the 20 booked days, and two stay as a reserve.

## NFR & Data Scale

- Expected Data Scale: 2,600 targets, 5,200 printed addresses and at most 364,000 rows of daily scans per summer.
- Peak load: the busiest minute of last year had 1,700 requests. We plan for 60 per second. One signature check takes well under a millisecond.
- Performance Budget: redirect below 80 ms at p95, measured in the data centre.
- Availability: an outage of some hours is acceptable. The hosting partner gets an alarm when a test address does not lead to its expected page for five minutes, or when the database is away for ten. The test address belongs to a library number of its own that is not in the report.
- Hosting cost: €41 a month for the container, the database and the alarm.
- Verification Layer: integration tests for all parts and a load test at 60 requests per second.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - A library closes or merges: the office points it to the page of the new library.
  - Two editors change the same library: the page shows the second one that the target has changed since it was opened, and asks again.
  - The new address does not answer when it is entered: the page says so, and the editor looks at the address and decides.
  - A library page is offline: the redirect still leads there; the page belongs to the library.
  - The private key is lost: printed items keep working, because the service needs only the public key. A new print run gets a new key, and the service accepts both.
- **Data Scale / NFR:** the redirect reads from memory. The counter is one update per scan, spread over 5,200 rows per day.
- **Architecture:** redirect and editor page are one program, but the redirect does not depend on the sign-on.
- **Security:** the redirect goes only to targets that a library or an editor has entered. The service opens only public addresses, never one in the network of the hosting partner. No cookie is set for readers and no IP address is stored; the access log is switched off for the redirect. The data in a printed address says nothing about its reader.
- **UI / UX:** the editor page is a table with a search field, usable by keyboard, and it also works on a phone.
- **Verification Layer:** the tests cover valid, changed and cut-off addresses, a database that is away at the start and later, and changes with and without a day.

A job deletes the scans on 31 December, after the closing report. The redirect stays online because bookmarks stay in books. The domain is paid for five years, and the hosting partner renews domain and service until the association cancels them.

## ADRs

### ADR-01 — Our own service instead of a public shortener
- **Context:** Public shorteners set cookies or show advertising, and the readers are children.
- **Decision:** Run a small service on the association's own domain.
- **Trade-off:** The association has to keep the domain and the service for as long as the printed items are in use.

### ADR-02 — Printed addresses describe themselves
- **Context:** Nothing can be added to an item after printing. A question about item types or print runs may come up when the report is written, and then it is too late.
- **Decision:** Put all data about the item into the address, and sign it, so that nobody can send us scans of items that do not exist.
- **Trade-off:** Nobody can type the address by hand. The start page of the association is printed next to the code for readers without a camera.

### ADR-03 — The nightly check only reports
- **Context:** Some library websites refuse automatic requests or are switched off at night, although readers can open them during the day.
- **Decision:** The check sends a list and never changes a target.
- **Trade-off:** The office looks through some false reports every week.

### ADR-04 — One container and no second location
- **Context:** A second location would bridge an outage of the data centre, but it doubles the hosting and needs care.
- **Decision:** One container. The hosting partner restarts it.
- **Trade-off:** On a weekend an outage can last until Monday. The programme office accepts that.

### ADR-05 — No protection against repeated scans
- **Context:** Telling repeated scans apart would need an identifier for the reader.
- **Decision:** Count every scan, apart from known link-preview agents.
- **Trade-off:** One child who scans ten times counts ten times. The report says so.

## Out of Scope

- The sign-up form for reading groups. It has its own design. The same developer builds it in 8 days, and it is online before 1 June, as the ministry's grant requires.
- New texts or pictures on the library pages, and changes to the layout of posters and bookmarks.
- Printed codes for the winter programme.
