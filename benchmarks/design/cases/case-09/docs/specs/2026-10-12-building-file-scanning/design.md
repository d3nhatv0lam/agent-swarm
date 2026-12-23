# Design: Scanning the paper building files

> Status: DRAFT, ready for approval. One plan follows after approval.

## Context

The building department of Halvern keeps the permit files of all buildings on paper, in a rented depot outside the town. The lease ends in June 2028 and will not be renewed. The files are to be scanned, put into the town's document system, and then shredded.

A small team will do this by hand, box by box. A box passes through several steps over several days, and different people work on it. The team needs a program that leads each box through the steps and knows at any time what has been done.

The document system is already in use for new permits. Its interface accepts a PDF with a file number, returns it again on request, and replaces the document when the same file number is sent a second time. This was tried out with 50 files.

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | The depot is empty when the lease ends, and nothing that was on paper is lost | head of department |
| Real scale | 1,400 boxes with about 25 files each. A box has about 1,000 sheets. A few files are asked for every day | depot list, count of 30 boxes |
| Deadline | The last box leaves the depot by 31 May 2028. The lease ends on 30 June 2028 | lease |
| Budget | Six people from January 2027, two rented scanners, and 40 days of development | head of department |
| Who operates it | The scanning team, led by a project lead. The town's IT department runs the server | project lead |
| Cost of a failure | A permit that is lost cannot be replaced. Owners and courts ask for files that are decades old | legal office |
| Hard to change later | Shredding. Everything before it can be repeated from the paper | head of department |

The town archive has agreed to the shredding, on the condition that G1 is met.

## Goals & Non-Goals

### Goals
- **G1:** No sheet is shredded before every page of its file is in the document system as a complete and readable image.
- **G2:** The last box leaves the depot by 31 May 2028.
- **G3:** A building officer who asks for a file gets it within one working day, whatever step the file is in.
- **G4:** The project lead sees every morning which boxes are in which step, and which ones are not moving.

### Non-Goals
- Text recognition and search in the content of old files.
- Sorting or correcting the files. They are scanned as they are.
- Plans larger than A3. They are taken out, labelled with the file number and handed to the town archive, which keeps them on paper. A placeholder sheet is put in their place.

## Architecture

One web application on a server of the IT department, with a PostgreSQL database and a folder for the images. The two scanner computers and four other desks in the project room use it in the browser. A small service on each scanner computer passes the images on. People sign in with their town account.

Every box has a barcode. It is stuck on in the depot and entered together with the list of the file numbers in the box.

### Steps of a box

| Step | Who | Usual time | Next step |
|---|---|---|---|
| `prepare` | one person | 2 hours | `scan` |
| `scan` | one person at a scanner | 1 hour | `check` |
| `check` | one person who did not scan the files | 3 hours | `import`, or `rescan` |
| `rescan` | one person at a scanner | some minutes | `check`, for the files scanned again |
| `import` | nightly job | one night | `waiting` |
| `waiting` | nobody | 60 days | `released` |
| `released` | shredding company | monthly pickup | `shredded` |

The program changes the step, never a person directly. A box can only be opened for the step it is in.

A person opens a box by scanning its barcode. The box then belongs to that person until the step is finished. Anyone else in the team can take it over with one button, for example after a shift or when a colleague is ill. The first person's screen then becomes read-only, so two people never work on the same box.

### Prepare

The person removes staples and clips from one file, runs the sheets through a sheet counter and enters the number. The program saves it and prints a cover sheet with the file number as a barcode, which is laid on top of the file. The box is finished when every file number on its list has a sheet count. A file that is on the list but not in the box, or the other way round, is reported to the project lead, who corrects the list.

### Scan

The person scans file after file, both sides of every sheet. The cover sheet tells the program which file it is, and is not counted.

At the end of a file the program compares the images with the sheet count. There must be exactly two images for each sheet. Only then is the file stored, as a PDF with a checksum. If the numbers differ, nothing is stored, and the person counts and scans the file again. The scanners also stop when they draw in two sheets at once.

### Check

The sheet count shows that no page is missing. It does not show whether a page can be read, so a person looks at every image. Typical faults are a folded corner, a page that went in at an angle, and pencil notes that are too pale.

The program shows the files of the box in order, one page at a time on the full screen. After the last page of a file the person ticks the file as viewed. Each tick is saved at once, and the box opens at the first file without a tick.

When all files are ticked, the program shows the closing page with the list of the files in the box. Here the person marks the files that have to be scanned again and chooses a reason for each: not readable, cut off, or wrong order. Then the person closes the check.

- No file marked: the box goes to `import`.
- One or more files marked: the box goes to `rescan`. The program prints a slip with the file numbers and reasons, which is put into the box.

The program refuses a person who scanned one of the files that are waiting for the check.

### Rescan

The program shows the marked files with their reasons. The person scans them again, with other settings if needed. The same comparison with the sheet count applies. A new PDF replaces the old one, removes the mark, and also removes the tick and the import mark if the file had one. When no mark is left, the box goes back to `check`, which shows only the files without a tick.

When a page is so pale on paper that no setting helps, the project lead decides. The file is then taken out of the box and goes to the town archive on paper, like the large plans, and is removed from the list of the box. The search page shows officers that the archive has it.

### Import

A job starts at 22:00 and takes all boxes in `import`. For each file it sends the PDF to the document system, reads it back and compares the checksum. If they are equal, the file is marked as imported. When all files of a box are imported, the box goes to `waiting` with the date.

A file that fails is tried again the next night, and the box stays in `import`. The project lead sees the reason in the morning overview.

### Waiting and shredding

Boxes in `waiting` stand in the cellar of the town hall, which has room for 500. In these 60 days the building officers already use the images. If one of them reports a fault, the project lead marks the file, the box goes to `rescan`, and the 60 days start again after the next import.

After 60 days the box is `released`. Once a month the shredding company comes. A team member scans the barcode of each box when it is handed over. The program accepts only boxes that are `released` and sets them to `shredded`. A box that is refused stays in the cellar. The driver signs the printed list of the boxes that were accepted.

### Requests from building officers

The search page shows for every file number the box and its step. From `waiting` on, the officer opens the image in the document system. Before that, the officer sends a request. Paper is never lent out: a team member copies the file, in the depot or in the project room, sends the copy, and puts the file back in its place. The project lead assigns the requests twice a day, and someone goes to the depot every working day.

### Morning overview

The first page for the project lead shows the number of boxes in each step, the finished boxes per week against the plan, failed imports, open requests, and all boxes in `prepare`, `scan`, `check` or `rescan` that nobody has worked on for three working days.

## NFR & Data Scale

- Expected Data Scale: 1,400 boxes, 35,000 files, 2.8 million images, about 300 GB. The server has 1 TB.
- Work: about 6 hours for a box, and 5 percent more for rescans, which makes 8,800 hours. Six people with 30 productive hours a week need 49 weeks. From January 2027 to May 2028 there are about 64 weeks without holidays.
- Performance Budget: the next page in the check appears in under 300 ms. The program loads the following ten pages ahead.
- Verification Layer: unit tests for the step changes, integration tests with a test instance of the document system, then a pilot with 20 boxes. No box of the pilot is shredded before the head of department has approved the result.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - Preparing stops in the middle of a box: the sheet counts are saved for each file. The next person goes on with the files that have no cover sheet. If the printer failed, the cover sheet can be printed again.
  - Scanning stops in the middle of a file: nothing of this file is stored, and it is scanned again from the first sheet. Files that were finished before stay stored.
  - Rescanning stops: files that are not done yet keep their mark and their reason, so the next person sees what is left.
  - The import job stops: the next run continues with the files that are not marked as imported. A file that was sent but not marked is sent again and replaces itself.
  - The pickup is broken off: boxes that were handed over are `shredded`, all others stay `released` until the next pickup.
  - The sheet counter was wrong: the comparison fails, the person counts again and corrects the number. The program keeps the old number and the name.
- **Data Scale / NFR:** the number of boxes is fixed. The slowest part is the work of people, not the program.
- **Architecture:** the document system can be down for some days without stopping the team, because only the nightly job needs it.
- **Security:** files contain names, addresses and floor plans. Only the team and the IT department can reach the images on the server. In the document system the existing rights of the building department apply. Every step change is logged with person and time. The images on the server are deleted 90 days after the box is shredded.
- **UI / UX:** the check can be done with the keyboard alone. Each screen shows the box number in large type, so that it can be compared with the box on the desk.
- **Verification Layer:** the tests cover every allowed and refused step change, taking over a box, a sheet count that is too high and too low, a stop in the middle of a file and of an import, a different checksum, and the handover of a box that is not released.

The IT department backs up the database and the images every night and keeps the backups for 30 days. After a loss, at most one day of work is repeated from the paper. Boxes that were handed over on that day are entered again from the signed list.

## ADRs

### ADR-01 — View every page instead of a sample
- **Context:** A sample of 10 percent would save about 3,800 hours. Shredding cannot be undone.
- **Decision:** A second person looks at every image.
- **Trade-off:** The check is half of all the work. The plan still leaves 15 weeks in reserve, and the archive agreed only on this condition.

### ADR-02 — The box is the unit of work, the file is the unit of storage
- **Context:** Boxes are carried around as a whole. A box takes hours, and a file takes minutes.
- **Decision:** Steps belong to the box. Counts, images, ticks and imports are stored for each file.
- **Trade-off:** One bad file holds back the other 24 in its box. That costs a day at most, and the files of a box stay together.

### ADR-03 — Mark files for rescanning at the end of the check
- **Context:** The box needs one slip for the scanner, and going back and forth between desk and scanner for single files takes time.
- **Decision:** The marks are set together on the closing page, and the box goes to the scanner once.
- **Trade-off:** A fault in the first file is repaired some hours later than it could be. The team accepts that.

### ADR-04 — Wait 60 days before shredding
- **Context:** The building officers know the files best and notice faults when they use them.
- **Decision:** Keep the paper for 60 days after the import.
- **Trade-off:** Up to 400 boxes stand in the cellar at the same time. The last boxes are shredded after the end of the lease, which is possible because they are in the town hall and not in the depot.

### ADR-05 — A nightly job instead of an import after each check
- **Context:** The document system is slow during office hours, and nobody needs the images on the same day.
- **Decision:** Import once a night. Six boxes a day are about 150 files, which take under an hour.
- **Trade-off:** A failed import is seen the next morning. The paper is still there, so nothing is lost.

## Out of Scope

- Scanning files of other departments.
- Moving the plans that the town archive keeps.
- Using the program after the last box is shredded.
