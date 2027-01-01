import { need } from "./errors.mjs";
import { begin, addDays, finish, lastDay, mondayOf, now, paidMinutes, today } from "./time.mjs";

const REST = 11 * 3_600_000;
const COLUMNS = {
  employees: ["name", "max_hours", "pin", "removed"],
  absences: ["employee_id", "first", "last"],
  shifts: ["date", "start", "end", "employee_id", "note", "swaps", "version"]
};
const KEEP = 100;

const read = (db, table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) ?? null;
const row = (db, table, id, name) => {
  const found = read(db, table, id);
  need(found && !found.removed, `There is no ${name} ${id}.`, 404);
  return found;
};
export const getEmployee = (db, id) => row(db, "employees", id, "employee");
export const getAbsence = (db, id) => row(db, "absences", id, "absence");
export const getShift = (db, id) => row(db, "shifts", id, "shift");
export const hasBegun = (shift) => begin(shift) <= now();

const samePlace = (a, b) => ["date", "start", "end", "employee_id"].every((c) => a[c] === b[c]);

/** Writes, creates (`before` null) or deletes (`after` null) a row, and does what every change of this kind causes. */
function write(db, table, id, after) {
  const before = id && read(db, table, id);
  if (!after) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  else {
    const columns = COLUMNS[table];
    const values = columns.map((c) => after[c]);
    if (before) db.prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`)} WHERE id = ?`).run(...values, id);
    else id = Number(db.prepare(`INSERT INTO ${table} (id, ${columns}) VALUES (?, ${columns.map(() => "?")})`).run(id ?? null, ...values).lastInsertRowid);
  }
  if (table === "shifts" && before && !(after && samePlace(before, after))) {
    db.prepare("UPDATE offers SET status = 'void' WHERE shift_id = ? AND status IN ('open', 'taken')").run(id);
  }
  if (table === "employees" && before && (after.removed || after.pin !== before.pin)) db.prepare("DELETE FROM sessions WHERE employee_id = ?").run(id);
  if (table === "employees" && after.removed) db.prepare("UPDATE offers SET status = 'void' WHERE ? IN (from_id, taken_by_id) AND status IN ('open', 'taken')").run(id);
  return { table, id, before: before || null, after: read(db, table, id) };
}

const approvals = (db) => db.prepare("SELECT count(*) AS n FROM offers WHERE status = 'approved'").get().n;

/** Runs a change of the manager. `work` gets put(table, id or null, row or null), and everything that it puts is undone together. */
export function change(db, work) {
  const rows = [];
  const result = work((table, id, after) => {
    if (table === "shifts" && id && after) after = { ...after, version: after.version + 1 };
    const done = write(db, table, id, after);
    rows.push(done);
    return done.after ?? done.before;
  });
  if (rows.length) {
    const { lastInsertRowid } = db.prepare("INSERT INTO changes (rows, approvals) VALUES (?, ?)").run(JSON.stringify(rows), approvals(db));
    db.prepare("DELETE FROM changes WHERE id <= ?").run(Number(lastInsertRowid) - KEEP);
  }
  return result;
}

/** An approval is not a change of the manager: it cannot be undone, and `swaps` tells Undo that it happened. */
export const swap = (db, shift, employeeId) => write(db, "shifts", shift.id, { ...shift, employee_id: employeeId, swaps: shift.swaps + 1, version: shift.version + 1 });

const content = (r) => r && JSON.stringify({ ...r, version: 0 });

export function undo(db) {
  const last = db.prepare("SELECT * FROM changes ORDER BY id DESC LIMIT 1").get();
  need(last, "There is nothing to undo.", 409);
  const rows = JSON.parse(last.rows).reverse();
  for (const { table, id, before, after } of rows) {
    const current = read(db, table, id);
    need(content(current) === content(after), "An approved offer has changed a shift that this would touch.", 409);
    if (table === "employees") write(db, table, id, before ?? { ...current, removed: 1 });
    else write(db, table, id, before && { ...before, version: (current ?? before).version + 1 });
  }
  // Without approvals in between, this is exactly the plan from before. Otherwise it may break a rule.
  if (approvals(db) !== last.approvals) for (const { table, id, before } of rows) checkRestored(db, table, id, before);
  db.prepare("DELETE FROM changes WHERE id = ?").run(last.id);
}

function checkRestored(db, table, id, before) {
  let problems = [];
  if (table === "shifts" && before?.employee_id) problems = findProblems(db, before);
  if (table === "absences" && before && inAbsence(db, before).length) problems = ["absence"];
  if (table === "employees" && !before) need(!db.prepare("SELECT 1 FROM shifts WHERE employee_id = ?").get(id), "This employee got a shift through an offer.", 409);
  if (table === "employees" && before && overHours(db, id, before.max_hours)) problems = ["hours"];
  refuse(problems);
}

// ---- rules ----

const shiftsOf = (db, employeeId, from, to) => db.prepare("SELECT * FROM shifts WHERE employee_id = ? AND date BETWEEN ? AND ?").all(employeeId, from, to);

/** The rules that `shift` breaks for its employee, next to all other shifts of this person. */
export function findProblems(db, shift) {
  const monday = mondayOf(shift.date);
  const others = shiftsOf(db, shift.employee_id, addDays(monday, -2), addDays(monday, 8)).filter((s) => s.id !== shift.id);
  const gaps = others.map((s) => Math.max(begin(s) - finish(shift), begin(shift) - finish(s)));
  const absent = db.prepare("SELECT 1 FROM absences WHERE employee_id = ? AND first <= ? AND last >= ?").get(shift.employee_id, lastDay(shift), shift.date);
  const week = others.filter((s) => mondayOf(s.date) === monday);
  const limit = read(db, "employees", shift.employee_id).max_hours * 60;
  return [
    gaps.some((gap) => gap < 0) && "overlap",
    gaps.some((gap) => gap >= 0 && gap < REST) && "rest",
    absent && "absence",
    [shift, ...week].reduce((sum, s) => sum + paidMinutes(s), 0) > limit && "hours"
  ].filter(Boolean);
}

export const refuse = (problems) => need(problems.length === 0, `This breaks the rules: ${problems.join(", ")}.`, 409, { problems });

/** The shifts of an absence that have not begun. */
export const inAbsence = (db, { employee_id: employeeId, first, last }) =>
  shiftsOf(db, employeeId, addDays(first, -1), last).filter((s) => lastDay(s) >= first && !hasBegun(s));

/** Whether the plan from the current week on has a week with more hours than `maxHours`. */
export function overHours(db, employeeId, maxHours, from = mondayOf(today())) {
  const sums = Map.groupBy(shiftsOf(db, employeeId, from, "9999"), (s) => mondayOf(s.date));
  return [...sums.values()].some((week) => week.reduce((sum, s) => sum + paidMinutes(s), 0) > maxHours * 60);
}
