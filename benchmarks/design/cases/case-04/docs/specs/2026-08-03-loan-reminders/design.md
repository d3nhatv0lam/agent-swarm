# Design: Reminder e-mails for the tool library

> Status: DRAFT, ready for approval. One plan follows after approval.

## Context

The tool library in Ostby lends drills, ladders and garden tools to its members. Volunteers run the desk on four days a week with a bought desk program. The program knows every loan, but it cannot send e-mails.

Today a volunteer looks through the list once a week and phones members whose tools are late. That takes about three hours, and most of the calls would not be needed if members had been reminded in time.

The desk program can write all open loans to a CSV file every night. This was checked with the current version: the file has one line per open loan with loan number, tool, member name, e-mail address and due date, a first line with the time of the export, a second line with the column names, and a last line with the number of loans.

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | Tools come back in time, and the volunteers phone less | board |
| Real scale | 900 members, 1,400 tools, about 350 open loans. About 40 reminders on a normal day | desk program |
| Deadline | None. The board would like to have it before the autumn season | board |
| Budget | No money for development. At most €10 a month to run | board |
| Who operates it | Two volunteers with some Linux experience, at most one hour a month | volunteers |
| Cost of a failure | A tool comes back some days later. Every member has paid a deposit. Fines are charged only at the desk, never because of an e-mail. About 40 members have no e-mail address | board |
| Hard to change later | Nothing. The volunteers can go back to the weekly phone list at any time | volunteers |

## Goals & Non-Goals

### Goals
- **G1:** Members with an e-mail address are reminded shortly before a tool is due, and again when it is late.
- **G2:** The volunteers get a short list every morning of the loans that need a phone call.
- **G3:** The volunteers notice on the next opening day when the reminders do not work.

### Non-Goals
- Exact delivery. The due date on the loan slip counts, with or without an e-mail.
- Changing loans, extending them online or charging fines.
- Text messages.

## Architecture

### Flow

1. At 20:30 the desk program writes the file, after the desk has closed. It does this on closed days too, because the desk computer stays on. The desk computer uploads it to a small rented server over SFTP, with a key that can only write to one folder. The upload uses a temporary name and is renamed at the end, so a half file is never read.
2. At 07:30 a timer on the server starts one script. It reads the newest file, chooses the reminders, sends them through a mail provider and writes a log to a SQLite file.
3. At the end the script sends the morning mail to the mailbox of the volunteers.

There is no web page, no login and no other way in from outside than SSH and SFTP with keys.

### Which reminders are sent

| Kind | Condition on the morning of the run |
|---|---|
| `soon` | The loan is due today, tomorrow or in two days |
| `late` | The loan has been late for three days or more |

Each kind is sent once per loan number and due date. The log holds that key. The conditions are ranges, so a reminder that was missed on one morning goes out on the next. When the desk extends a loan, the due date changes and the loan can get new reminders.

Due dates are calendar days. The server uses the time zone of Ostby.

### Sending

- The script takes the reminders one after another. The provider accepts or refuses each one, with a timeout of 10 seconds.
- After the provider has accepted a reminder, the script writes the log entry and then goes on to the next one.
- A refused or failed reminder is tried three times. After that it stays out of the log, appears in the morning mail and is tried again the next morning.
- The sender address is the mailbox of the volunteers, so answers arrive there. Their domain allows the provider to send for it (SPF and DKIM).
- When a mail turns out to be undeliverable later, the provider sends a notice with the member's address and the reason to the volunteers' mailbox. This is a setting of the account, and a test mail to an address that does not exist has shown that it works. The volunteers correct the address at the desk or phone the member.
- The text names the tool and the due date, gives the opening hours, and says that a member who has just returned the tool can ignore the mail. It has no links.

### Morning mail

It is sent on every run, also when there is nothing to do. It contains:

- the number of reminders sent and failed;
- the call list, with loan number, tool, name and days late: loans that are late by ten days or more, and loans that are late by three days or more when the member has no usable e-mail address. Loans that are new on the list come first;
- lines of the file that could not be used, with the reason;
- the reason, if the run was refused.

### When the script refuses to send reminders

- The newest file was exported more than 20 hours ago, or there is none.
- The column names are not the expected ones.
- The last line is missing, or its number does not match the number of loans.
- More than one line in five cannot be used.
- More than 200 reminders would go out. A normal day has 40, and the first run about 150. A volunteer checks the reason and can start the script by hand with a limit of up to 280.

In all these cases the morning mail says so and has no call list. A volunteer can then repeat the export at the desk and start the script by hand, or go through the list in the desk program as today.

## NFR & Data Scale

- Expected Data Scale: a file with a few hundred lines, about 1,200 mails a month.
- Performance Budget: none needed. A run takes about two minutes, and nobody waits for it.
- Running cost: €4.50 a month for the server. The mail provider's free plan covers 3,000 mails a month and 300 a day.
- Verification Layer: integration tests with example files and a local mail server, then two weeks in which all reminders go to the volunteers' mailbox instead of the members. The log is emptied after these two weeks.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - The script stops midway: a second start continues with the reminders that are not in the log.
  - The script is started twice at the same time: it takes a file lock, and the second one ends with a message.
  - The server or the mail provider is down in the morning: there is no morning mail. Looking for it is the first point on the volunteers' opening checklist, and the desk is open on four days a week.
  - A member without an e-mail address gets no reminder and is on the call list from the third day. This is not an error, so it does not count as an unusable line.
  - An invalid e-mail address: the member is treated like one without an address, and the line is listed so that the desk can correct it.
  - An invalid due date: the line is skipped and listed in the morning mail. Other lines are not affected.
  - A due date more than a year away from today counts as invalid.
- **Data Scale / NFR:** ten times the loans would still be one small file and a run of some minutes. The provider's plan would then have to change.
- **Architecture:** the script depends on the desk program only through the file. If an update changes the column names, the run is refused.
- **Security:** names and e-mail addresses are personal data. Files are deleted after seven days, log entries 90 days after the loan has disappeared from the file. The provider processes the mails under a data processing agreement. Member names and tool names are put into the mail as plain text, with line breaks removed. The provider's key is readable only for the user that runs the script. The server installs security updates by itself.
- **UI / UX:** the reminder is plain text, short, and starts with the name of the tool and the due date.
- **Verification Layer:** the tests cover the reminder table and the call list on the days before, on and after their borders, with and without an e-mail address, each reason for refusing, a stop after half of the mails, and a second start at the same time.

Members agreed to e-mails about their loans when they joined. A member who does not want them asks at the desk, which removes the address from the desk program.

## ADRs

### ADR-01 — One nightly file instead of a live connection
- **Context:** The desk program has no interface for other programs. Its database could be read directly, but the maker does not support that.
- **Decision:** Use the nightly export.
- **Trade-off:** The reminders are based on the evening before. A member who puts a tool into the return box at night can still get a reminder the next morning. The text covers that case, and the board accepts it.

### ADR-02 — Rather a reminder twice than none
- **Context:** Sending a mail and writing the log are two steps, and the script can stop between them.
- **Decision:** Write the log after the provider has accepted the mail.
- **Trade-off:** After a crash or a timeout, a member can get the same reminder more than once. The board prefers that to a missing one.

### ADR-03 — One small server, no standby and no backup
- **Context:** The server holds nothing that the desk program does not have, apart from the log.
- **Decision:** Run one server. The script and its setup guide are in the volunteers' Git repository.
- **Trade-off:** If the server is lost, there are no reminders until a volunteer has set up a new one, which takes an evening. The new log is empty, so about 150 members get a reminder that they already had. The board accepts both.

### ADR-04 — The volunteers are the monitoring
- **Context:** A monitoring service would be one more account to look after.
- **Decision:** Send the morning mail on every run, and put it on the opening checklist.
- **Trade-off:** A failure on a closed day stays unseen until the desk opens again, at most three days later. Some reminders then go out late. The board accepts that.

### ADR-05 — SQLite and one script, no queue
- **Context:** There are about 40 mails on a normal day.
- **Decision:** One script sends them one after another and keeps its log in a SQLite file.
- **Trade-off:** A slow mail provider makes the run longer. In the worst case, all 200 mails time out three times, and the run takes under two hours. The desk opens at 10:00.

## Out of Scope

- Reminders for reservations.
- A list of tools or loans on the website.
- Replacing the desk program.
