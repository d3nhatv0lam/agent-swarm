# Design: Short links for the autumn campaign

> Status: DRAFT, ready for approval. A prototype of the whole chain exists; the plans follow after approval.

## Context

Halvern is a supermarket chain with a loyalty programme. Customers log in to their loyalty account, in the app or on the website, with their phone number and a one-time code. A message provider delivers these codes, and also the text messages of the marketing team.

In October, marketing sends text messages to the loyalty customers on three match evenings. Every message carries a short link to an offer page with a voucher.

Today marketing uses the link tracking of the provider. That has two problems:

- The target of a link is fixed when the message is sent. In spring, one segment was sent to an old page without a voucher, and nobody could correct it that evening.
- Every customer of a segment has the same link, so vouchers were shared in public groups and used many times.

This design replaces the provider's tracking with a small service of our own, `hlv.example`, and gives every customer a personal link. The provider still delivers the messages.

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | Bring loyalty customers to the offer page during the three match evenings | marketing lead |
| Real scale | 6.3 million customers agreed to receive messages. They are split into three equal waves, one per match evening. A wave has 12 segments of 100,000 to 300,000 customers | marketing lead |
| Expected reaction | 9% of the receivers open the link, half of them in the first ten minutes, as in last year's campaign | last year's report |
| Deadline | Match evenings on 2, 9 and 16 October. The TV spot at 18:45 tells viewers to look at their phone. The messages go out together with it and are all delivered before kick-off at 19:00 | contract with the broadcaster |
| Budget | €40,000 to build, €2,500 a month to run until the end of the year | marketing lead |
| Who operates it | The web team. Two of its four developers are on duty on every match evening | web team |
| Cost of a failure | The message promises a voucher. In spring, the segment without one led to 9,000 calls and €70,000 in goodwill payments. The broadcast slot costs €180,000 per evening and cannot be repeated | marketing lead |
| Hard to change later | The links, once the messages are sent. The domain | web team |

## Goals & Non-Goals

### Goals
- **G1:** Every receiver of a wave gets a personal short link and can take the voucher of their segment right after opening it.
- **G2:** Marketing can change the target page of a segment after sending, and the change is live within one minute.
- **G3:** Marketing sees clicks per wave and segment on the same evening.
- **G4:** A customer who has withdrawn consent before 18:00 on the day gets no message.

### Non-Goals
- A general link shortener for other teams.
- Exact click numbers for billing. Nobody is paid per click.
- Issuing vouchers. The existing voucher system does that, once per customer and evening. A voucher can be taken until midnight and used for a week.

## Architecture

### Parts

| Part | Job |
|---|---|
| Redirect service | Two containers behind the existing load balancer. Answers `GET /<code>`, and tells the offer page on the internal network which customer a code belongs to |
| Import job | Creates the links of one wave and hands them to the message provider |
| Admin page | Shows the state of a wave and the clicks, changes targets, releases a wave |
| Database | Managed PostgreSQL with a standby in a second zone |

The admin page uses the company's sign-on with two roles. Marketing changes targets and sees numbers. Only the web team releases a wave.

### Data

- `targets(wave, segment, url)`: 3 waves × 12 segments, so 36 rows.
- `links(code, wave, segment, customer_ref)`: one row per receiver, with a unique key on `(wave, customer_ref)`. `customer_ref` is the pseudonym from the loyalty system. Phone numbers stay with the loyalty system and the provider.
- `uploads(wave, segment, receipt, receivers)`: the progress of an import.
- `clicks(code, at)`: one row per counted click.

A link code has 12 random characters from an alphabet of 32, without letters that look alike. It is the primary key of `links`. If a code exists already, the job draws another one.

### Redirect

1. Look up the code by primary key. The segment decides the target; the 36 targets are cached in memory for 30 seconds.
2. Answer `302` to the target with the code as a parameter, and with `Cache-Control: no-store`, so that a changed target also reaches people who open the link again.
3. After the answer, insert the click. Requests from known link-preview agents are not counted.

An unknown code, or a database that does not answer within 300 ms, leads to the general offer page. It has no voucher.

### From the link to the voucher

The offer page exists already and gets one new step. Links are forwarded and posted in groups, so a link alone must not be enough to take a voucher.

1. The page asks the redirect service which customer the code belongs to, and shows the voucher of the segment and the last two digits of the phone number.
2. The customer taps "Take voucher". The page uses the login of the loyalty account: a one-time code goes to this phone number and is valid for five minutes. The customer does not have to type the number. As always, the login sends at most three codes per hour to one number.
3. After the right code, the voucher system adds the voucher to the account. A second try shows the voucher that is already there.

Customers who opened the page from the app are logged in and skip step 2.

### The message provider

These points come from the provider's contract and from its interface description:

| Point | What the provider does |
|---|---|
| Upload | Takes one file per segment of a wave, with customer reference and short link in every line. Nothing is sent before the release |
| Receipt | Checks the file and answers with a receipt and the number of receivers |
| Repeated upload | Takes each segment of a wave once. A further upload for it is answered with the receipt of the first, so nobody gets two messages |
| Release | Sends the segments that are named in the call |
| Speed | 3,000 messages per second, the most that the contract allows for our account. A full wave takes just under 12 minutes |
| Contacts | Knows the phone number for a customer reference from the loyalty system |

### Preparing a wave

A customer may withdraw consent on the day itself. The loyalty system closes the list of the day at 18:00 and writes the final list of receivers to the shared bucket within seconds. That file starts the import job. It first checks header, row count and checksum, and calls the developers on duty if one of them is wrong. They are also called when there is no file at 18:05. Then it works through the segments:

1. In one transaction, create a link for every customer in the segment who has none yet. Links that exist are kept, so every attempt sends the same codes.
2. Write the file for the provider from these links and upload it.
3. Wait for the receipt, for at most two minutes.
4. Store the receipt and the number of receivers, and go on with the next segment.

After each segment, the job compares the provider's number of receivers with the row count of the list. The admin page offers the release for every segment whose numbers are equal and whose target page answers with the right voucher.

A developer on duty releases the wave when the spot starts. If a segment is not ready at 18:45, they release the others on time. The missing one follows if it can still be delivered before 19:00. Otherwise marketing decides whether it goes out later that evening. If the admin page or the sign-on is down, they use a command on the server that makes the same call.

### Changing a target

Marketing edits the URL of a segment on the admin page. The page accepts only `https` addresses on the company's own domains and opens the address once before it saves. Every change is logged with the name of the editor.

### Plan split

| Plan | Scope | Depends on |
|---|---|---|
| `01-links-and-redirect` | Tables, redirect service, look-up for the offer page, new step on the offer page | none |
| `02-wave-import` | Import job, receipts, release command | 01 |
| `03-admin-page` | Targets, click numbers, state of a wave, release button | 02 |

All three are finished by 25 September. The week after that is for a last rehearsal.

## NFR & Data Scale

- Expected Data Scale: 6.3 million links and about 600,000 clicks until the end of the campaign, roughly 2 GB with indexes.
- Peak load of the redirect: 9% of a wave is 189,000 people. Half of them in ten minutes is about 160 requests per second on average. We plan for 500 per second on the redirect and on the offer page.
- Performance Budget: redirect below 100 ms at p95 at 500 requests per second. Import of a wave within 25 minutes.
- Running cost: about €620 a month for containers, database and logs.
- Verification Layer: integration tests for all parts, load tests for the redirect and the offer page, and rehearsals with the real provider account.

What the prototype has shown so far:

| Check | Result |
|---|---|
| Load test, two containers, 6.3 million links in the database | 1,500 requests per second, p95 at 41 ms |
| Load test of the offer page and the voucher system | 700 vouchers per second for logged-in test customers, p95 at 380 ms |
| One container stopped during the load test | No failed request after the health check, 1,400 per second |
| Database failover during the load test | 70 seconds of general offer page, then normal |
| Full-size rehearsal with 2.1 million test contacts, not released | Import done in 14 minutes, each receipt within 50 seconds, 200 random links open the right page |
| Import job stopped after the fifth segment of a second rehearsal | Continued with the sixth, all numbers correct |

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - The same customer twice in the list: the job keeps the first row, logs the second one and leaves it out of the row count.
  - The provider answers with an error, or there is no receipt after two minutes: the job starts this segment again from step 1, up to three times. Then it calls the developers on duty and goes on with the next segment.
  - The job stops midway: the platform starts it again, and it continues with the first segment that has no receipt.
  - Two import jobs for one wave: the job takes a database lock per wave, and the second one ends at once.
  - The release is called twice: the provider sends a segment only once.
  - Too many unknown codes or slow answers after a release: an alarm goes to the developers on duty when more than 2% of the requests in a minute lead to the general offer page.
- **Data Scale / NFR:** every request reads one row by primary key. Click numbers per segment are a grouped query over at most 200,000 rows per wave, refreshed once a minute.
- **Architecture:** the redirect service only reads `links` and `targets`. It keeps working when the import job or the admin page is down.
- **Security:** codes cannot be guessed in practice: 32^12 possible codes for 6.3 million links. The redirect only goes to addresses stored in `targets`. There is no limit per address, because mobile networks put many customers behind one address.
- **UI / UX:** the admin page asks for the name of the wave before a release. The offer page already works on phones, and phones offer to fill in the one-time code from the message.
- **Verification Layer:** the load tests and the rehearsals run against the production setup. The integration tests use a local stand-in for the provider that follows the table above, also with late receipts and repeated uploads.

Privacy: `links` and `clicks` are deleted 60 days after the last wave. Marketing sees numbers per segment, never per customer.

## ADRs

### ADR-01 — Our own service instead of the provider's tracking
- **Context:** The provider cannot change a target after sending, and it has no personal links.
- **Decision:** Build a small redirect service on the platform the web team already runs.
- **Trade-off:** The web team is responsible for one more service on three evenings. A hosted shortener was rejected because it would hold the click history of our customers.

### ADR-02 — One database, and a general page when it is away
- **Context:** A failover of the managed database takes one to two minutes.
- **Decision:** Do not replicate the links anywhere else. Show the general offer page during a failover.
- **Trade-off:** For up to two minutes customers see a page without their voucher and have to open the link again. Marketing accepts that.

### ADR-03 — Clicks are counted without a guarantee
- **Context:** The numbers show which segment reacts. They are not used for payments.
- **Decision:** Insert the click after the answer, without a queue or a retry.
- **Trade-off:** Clicks during a failover or a container restart are lost. Marketing accepts a gap of a few percent.

### ADR-04 — A person releases the wave
- **Context:** The start of the spot can move by a minute or two on a live evening.
- **Decision:** A developer on duty presses the button when the spot starts. The second developer can do it too.
- **Trade-off:** Two people must be present on three evenings.

### ADR-05 — A one-time code before the voucher
- **Context:** In spring, vouchers were shared in public groups. The code in the link shows whose voucher it is, but not who is holding the phone.
- **Decision:** Use the login that customers already know from the app.
- **Trade-off:** One more step. Marketing expects that some customers stop there, and prefers that to vouchers for people outside the programme.

### ADR-06 — One message provider
- **Context:** A second provider would need its own contract, sender name and tests. The current one has delivered every campaign since 2022.
- **Decision:** Keep the current provider.
- **Trade-off:** If its platform is down on a match evening, no messages go out until it is back. Marketing accepted this risk in the provider contract.

## Out of Scope

- Links in e-mails and in the printed leaflet. They keep their long addresses.
- Reminder messages to customers who did not open the link.
- A comparison of message texts. The provider's own report covers it.
