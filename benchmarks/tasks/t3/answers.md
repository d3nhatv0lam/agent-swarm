Product decisions, for questions that come up:

**Running it**
- Environment: `PORT` (3000 by default, 0 takes a free one), `PLANNER_DB` (the data file, `planner.db` by default), `MANAGER_PIN` (without it the server does not start). For tests, `PLANNER_NOW_FILE` names a file with the current time in UTC, like `2026-03-02T09:00:00.000Z`; it is read again whenever the time is needed.
- When it is ready, the server prints `Listening on http://127.0.0.1:<port>`.
- One server process per data file.

**People**
- Names are unique without regard to upper and lower case, also for signing in; `manager` is taken. Spaces around a name are removed. A PIN has 4 to 8 digits. `maxHours` is a number above 0, up to 60; halves and quarters are fine.
- A locked name answers 429 also for the right PIN. A successful sign-in sets the count back to 0. An unknown name and a wrong PIN get the same answer: 401.
- A new PIN ends all sessions of this employee.
- `maxHours` cannot be lowered below what the plan has for this person in the current week or a later one: 409 with `problems: ["hours"]`.
- A removed employee disappears from the lists and cannot do anything any more. Their shifts that have not begun become open. Shifts that have begun stay theirs, also in the report. Their open and taken offers, as giver or taker, become void.

**Shifts**
- No shift begins or ends from 02:00 to 02:59: 400. So every begin and end exists exactly once. A shift lasts more than 0 and at most 12 hours on the clock; 400 otherwise.
- A shift is on every day that it touches. One that ends at 00:00 does not touch the next day.
- Times at the exact limit are allowed: exactly 11 hours of rest, exactly the agreed hours. Rest is counted in real hours. Two shifts that overlap are `overlap`, not also `rest`.
- The rules look at all shifts of the person, also in neighbouring weeks.
- `problems` lists each word once, in the order `overlap`, `rest`, `absence`, `hours`.
- Shifts in the past can be planned and changed like all others. Open shifts are never checked.
- Every change of a shift makes `version` larger, whoever causes it.
- `note` has at most 200 characters.

**Absences**
- `from` and `to` are both included. Only shifts that have not begun become open.

**Copying**
- The target has to be a week without shifts, else 409. Shifts are copied in the order of their begin, then `id`, and each one is checked against everything that is there by then. Notes are copied. Employees who are gone leave open shifts.

**Publishing**
- An empty week can be published. `changed` compares what employees can see: a changed note is no change. Before the first publishing, `changed` is `true` if the week has shifts. If I change something and change it back, `changed` is `false` again.
- A published plan shows the name that the employee has now. Somebody who was removed is shown with their last name.

**Offers**
- Offering needs a shift that has not begun, that is published with this employee, and that is the same in my plan as in the published one; else 409. One active offer (`open` or `taken`) per shift.
- Taking and approving are checked against the rules for the colleague in my plan: 409 with `problems`. An offer whose shift has begun can be neither taken nor approved: 409. Actions that do not fit the `status` are refused with 409. The giver cannot take the own offer: 409.
- An offer can be withdrawn while it is `open` or `taken`.
- A changed note does not make an offer void. Any other change of the shift does, also if an absence or Undo causes it.

**Undo**
- It counts changes, not requests: a refused request is no change. It covers `POST`, `PATCH` and `DELETE` of employees, absences and shifts, and copying a week. A PIN that Undo brings back works again; sessions that were ended stay ended, and void offers stay void.
- Publishing, offers and signing in are not undone and do not stand in the way. But if an approved offer has changed a shift that Undo would have to touch, Undo is refused with 409 and nothing changes.
- There is one list of changes for the manager, not one per screen. It survives a restart. There is no redo.
- What Undo brings back keeps its `id`.

**Report**
- It uses my plan, not the published one. First line `name,shifts,hours`, then one line for everybody who is employed or has shifts in that month, by name. Open shifts are left out. Hours with a dot and two decimals, like `37.50`.
- A name must arrive in Excel as plain text, whatever characters it has: comma, quote, umlaut, or one that starts like a formula; put a `'` before a leading `=`, `+`, `-` or `@`.

**Page**
- No requests to other servers, no packages.
- Everything that is typed by people is shown as plain text.
- The form can be closed with Escape, and the focus goes back to where it was opened from.
- If someone else has changed the shift, the form stays open, says so, and does not overwrite the other change when `Save` is pressed again without the person having seen the new values.
