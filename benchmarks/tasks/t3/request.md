Build a shift planner for our shop, from this empty folder. Today we plan with a paper sheet and a chat group, and things go wrong every week.

It is one Node server (`npm start`, Node 24, no packages from npm) that serves the page at `/` and a JSON API under `/api`, with its data in one SQLite file. Our till system and a few scripts use the API, so paths and fields have to be exactly as below. The page has to do everything the API can do.

## What it has to do

**People.** I am the manager. I add my employees, each with a name, the most hours they may work per week, and a PIN. They sign in with name and PIN; I sign in as `manager` with the PIN from the environment variable `MANAGER_PIN`. Everybody stays signed in, also when the server restarts. After 5 wrong PINs in a row for a name, nobody can sign in with that name for 15 minutes. A PIN must never leave the server or be readable in the data file.

**Planning.** I plan shifts in a week view, Monday to Sunday. A shift has a date, a start, an end, a note and an employee, or nobody: then it is open. If the end is not after the start, the shift ends on the next day. We do have night shifts.

The law and our contracts say, for everybody who is put on a shift:
- nobody works two shifts at the same time (`overlap`);
- between two shifts there are at least 11 hours of rest (`rest`);
- nobody works on a day of their absence (`absence`);
- nobody works more paid hours in a week than agreed (`hours`).

The planner must never let a plan break these rules, in whatever way the plan is changed. If I try, it says which rules are broken, all of them, and changes nothing.

Paid hours are the time really worked without the break: 30 minutes for a shift of more than 6 hours, 45 minutes for one of more than 9 hours. A shift belongs to the day and week in which it begins. We are in Berlin, so mind the two nights a year when the clock changes.

**Absences.** I enter holidays and sick days from one date to another. If the person is already on shifts on those days, these shifts become open, and I want to see which ones.

**Copying a week.** Most weeks look alike. I can copy a week to another, empty one. Everybody stays on their shifts where the rules allow it; otherwise the copied shift is open.

**Publishing.** My employees see a week only after I publish it, and then exactly as it was at that time. When I go on planning, they see nothing of it until I publish again. I want to see which weeks have changes that are not published. The notes are only for me.

**Giving shifts away.** An employee can offer one of their published shifts. A colleague takes it. Then I approve or reject it. After my approval the colleague has the shift, in my plan and in the published one, without publishing anything else that I am working on. If I change or delete the shift in the meantime, the offer is void.

**Undo.** I make mistakes. "Undo" takes back my last change to employees, absences or shifts, with everything that it caused, then the one before, for at least the last 20 changes.

**Two screens.** I often have the planner open at the till and on my phone. If a shift was changed on one of them, I must not overwrite that from the other without noticing.

**Pay.** For each month I get a CSV file for our accountant, who opens it in Excel.

Nothing that the planner has confirmed may get lost, also if the computer is switched off a moment later.

## API

Signed-in requests carry `Authorization: Bearer <token>`. Errors are `{ "error": "..." }`: 400 wrong input, 401 not signed in, 403 not allowed, 404 does not exist, 409 not possible now, 429 locked. A refused request changes nothing. Dates are `2026-03-02`, times are `08:30`, a week is named by its Monday. Creating answers 201, everything else 200. "Staff" means employees and the manager.

| Request | Who | Answer |
|---|---|---|
| `POST /api/login` `{ name, pin }` | anyone | `{ token, role, employeeId }`; `role` is `manager` or `employee`, `employeeId` is `null` for the manager |
| `POST /api/logout` | staff | `{}`; the token is no longer valid |
| `GET /api/employees` | manager | list of employees: `{ id, name, maxHours }`, by name |
| `POST /api/employees` `{ name, maxHours, pin }` | manager | the employee |
| `PATCH /api/employees/:id` any of `{ name, maxHours, pin }` | manager | the employee |
| `DELETE /api/employees/:id` | manager | `{ opened: [shift ids] }` |
| `GET /api/absences` | manager | list of `{ id, employeeId, from, to }`, by `from` |
| `POST /api/absences` `{ employeeId, from, to }` | manager | the absence, plus `opened: [shift ids]` |
| `DELETE /api/absences/:id` | manager | `{}` |
| `GET /api/shifts?week=` | manager | list of shifts by date and start: `{ id, date, start, end, employeeId, note, hours, version }`; `hours` are the paid hours as a number |
| `POST /api/shifts` `{ date, start, end, employeeId, note }` | manager | the shift; `employeeId` and `note` can be left out (`null` and `""`) |
| `PATCH /api/shifts/:id` `{ version }` and any of the fields of a shift | manager | the shift. 409 with `current`, the shift as it is now, if `version` is old |
| `DELETE /api/shifts/:id?version=` | manager | `{}`. 409 as for `PATCH` |
| `GET /api/weeks/:monday` | manager | `{ week, publishedAt, changed }`; `publishedAt` is `null` or an ISO time in UTC; `changed` says whether the plan differs from what the employees see |
| `POST /api/weeks/:monday/copy` `{ to }` | manager | 201, `{ created: [shifts] }` |
| `POST /api/weeks/:monday/publish` | manager | the week, as above |
| `GET /api/plan?week=` | staff | the published shifts by date and start: `{ id, date, start, end, employeeId, employeeName }`; empty if not published |
| `GET /api/offers` | staff | list of `{ id, shiftId, fromId, takenById, status }`, oldest first; `status` is `open`, `taken`, `approved`, `rejected`, `withdrawn` or `void` |
| `POST /api/offers` `{ shiftId }` | employee | the offer |
| `DELETE /api/offers/:id` | the employee who offers | the offer, withdrawn |
| `POST /api/offers/:id/take` | another employee | the offer |
| `POST /api/offers/:id/approve`, `.../reject` | manager | the offer |
| `POST /api/undo` | manager | `{}`. 409 if there is nothing to undo |
| `GET /api/report.csv?month=2026-03` | manager | the CSV file |

When a rule is broken, the answer is 409 with `problems`, a list of the words above, for example `["rest", "hours"]`.

## The page

It has to work on a phone (375 pixels wide, without scrolling sideways) and with the keyboard alone. It is in English, with these texts, because our training sheet uses them:

- Signing in: fields `Name` and `PIN`, button `Sign in`. Later a button `Sign out`.
- Week view of the manager: buttons `Previous week`, `Next week`, `Add shift`, `Copy to next week`, `Publish`, `Undo`. Each shift is a button that contains the employee's name or `Open`, and its times like `08:00–16:00`. It opens the form.
- Shift form: fields `Date`, `Start`, `End`, `Employee` (a choice with `Open` as first entry), `Note`; buttons `Save`, `Cancel`, and `Delete` for an existing shift.
- A link or button `Employees` leads to the list, with `Add employee`: fields `Name`, `Hours per week`, `PIN`, button `Save`.
- A link or button `Absences` leads to the list, with `Add absence`: fields `Employee`, `From`, `To`, button `Save`.
- A link or button `Offers` leads to the offers, with `Approve` and `Reject` for me, `Take` and `Withdraw` for employees. An employee offers a shift with the button `Offer` at their own shift in the week view.
- After a reload the page shows the same week as before. A link to a week can be saved as a bookmark.
- If something is refused, the form stays open with everything that was typed, and the message is visible and announced to screen readers.

Write a README for me and for whoever looks after the computer. Work on your own until it is finished; the result has to be ready to use.
