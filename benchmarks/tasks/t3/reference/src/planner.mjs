import { findByName, hashPin } from "./auth.mjs";
import { need } from "./errors.mjs";
import { needDate, needHours, needId, needMonday, needName, needPin, needShift } from "./input.mjs";
import { change, findProblems, getAbsence, getEmployee, getShift, hasBegun, inAbsence, overHours, refuse, swap } from "./store.mjs";
import { addDays, now, paidMinutes } from "./time.mjs";

const byName = (a, b) => a.name.localeCompare(b.name, "de");
const showEmployee = ({ id, name, max_hours: maxHours }) => ({ id, name, maxHours });
const showAbsence = ({ id, employee_id: employeeId, first, last }) => ({ id, employeeId, from: first, to: last });
const showShift = (s) => ({ id: s.id, date: s.date, start: s.start, end: s.end, employeeId: s.employee_id, note: s.note, hours: paidMinutes(s) / 60, version: s.version });
const showOffer = (o) => ({ id: o.id, shiftId: o.shift_id, fromId: o.from_id, takenById: o.taken_by_id, status: o.status });
const open = (put, shifts) => shifts.map((s) => put("shifts", s.id, { ...s, employee_id: null }).id);

// ---- employees and absences ----

export const listEmployees = (db) => db.prepare("SELECT * FROM employees WHERE NOT removed").all().sort(byName).map(showEmployee);

function freeName(db, value, id) {
  const name = needName(value);
  const taken = findByName(db, name);
  need(name.toLowerCase() !== "manager" && (!taken || taken.id === id), `The name ${name} is taken.`, 409);
  return name;
}

export const addEmployee = (db, { name, maxHours, pin }) => change(db, (put) => {
  needHours(maxHours);
  needPin(pin);
  return showEmployee(put("employees", null, { name: freeName(db, name), max_hours: maxHours, pin: hashPin(pin), removed: 0 }));
});

export const changeEmployee = (db, id, { name, maxHours, pin }) => change(db, (put) => {
  const employee = { ...getEmployee(db, id) };
  if (pin !== undefined) employee.pin = hashPin(needPin(pin));
  if (maxHours !== undefined) {
    if (needHours(maxHours) < employee.max_hours && overHours(db, id, maxHours)) refuse(["hours"]);
    employee.max_hours = maxHours;
  }
  if (name !== undefined) employee.name = freeName(db, name, id);
  return showEmployee(put("employees", id, employee));
});

export const removeEmployee = (db, id) => change(db, (put) => {
  const employee = getEmployee(db, id);
  const shifts = db.prepare("SELECT * FROM shifts WHERE employee_id = ? ORDER BY date, start, id").all(id).filter((s) => !hasBegun(s));
  const opened = open(put, shifts);
  put("employees", id, { ...employee, removed: 1 });
  return { opened };
});

export const listAbsences = (db) => db.prepare("SELECT a.* FROM absences a JOIN employees e ON e.id = a.employee_id WHERE NOT e.removed ORDER BY first, a.id").all().map(showAbsence);

export const addAbsence = (db, { employeeId, from, to }) => change(db, (put) => {
  needDate(from, "from");
  need(needDate(to, "to") >= from, "An absence cannot end before it begins.");
  getEmployee(db, needId(employeeId, "employeeId"));
  const absence = put("absences", null, { employee_id: employeeId, first: from, last: to });
  return { ...showAbsence(absence), opened: open(put, inAbsence(db, absence)) };
});

export const removeAbsence = (db, id) => change(db, (put) => { getAbsence(db, id); put("absences", id, null); return {}; });

// ---- shifts ----

const inWeek = (db, monday) => db.prepare("SELECT * FROM shifts WHERE date BETWEEN ? AND ? ORDER BY date, start, id").all(monday, addDays(monday, 6));
export const listShifts = (db, week) => inWeek(db, needMonday(week)).map(showShift);

export const addShift = (db, body) => change(db, (put) => {
  const shift = { ...needShift(body), swaps: 0, version: 1 };
  if (shift.employee_id) {
    getEmployee(db, shift.employee_id);
    refuse(findProblems(db, shift));
  }
  return showShift(put("shifts", null, shift));
});

function needVersion(shift, version) {
  need(Number.isSafeInteger(version), "version is needed.");
  need(version === shift.version, "Someone else has changed this shift.", 409, { current: showShift(shift) });
}

export const changeShift = (db, id, { version, ...body }) => change(db, (put) => {
  const old = getShift(db, id);
  const wanted = { ...old, ...needShift({ ...showShift(old), ...body }) };
  needVersion(old, version);
  if (wanted.employee_id && wanted.employee_id !== old.employee_id) getEmployee(db, wanted.employee_id);
  if (wanted.employee_id && ["date", "start", "end", "employee_id"].some((c) => wanted[c] !== old[c])) refuse(findProblems(db, wanted));
  return showShift(put("shifts", id, wanted));
});

export const removeShift = (db, id, version) => change(db, (put) => {
  needVersion(getShift(db, id), version);
  put("shifts", id, null);
  return {};
});

export const copyWeek = (db, monday, { to }) => change(db, (put) => {
  needMonday(monday);
  need(inWeek(db, needMonday(to, "to")).length === 0, "There are shifts in this week already.", 409);
  const days = (Date.parse(to) - Date.parse(monday)) / 86_400_000;
  return { created: inWeek(db, monday).map(({ id, ...shift }) => {
    const copy = { ...shift, date: addDays(shift.date, days), swaps: 0, version: 1 };
    const gone = copy.employee_id && db.prepare("SELECT removed FROM employees WHERE id = ?").get(copy.employee_id).removed;
    if (copy.employee_id && (gone || findProblems(db, copy).length)) copy.employee_id = null;
    return showShift(put("shifts", null, copy));
  }) };
});

// ---- publishing ----

const publishedIn = (db, monday) => db.prepare("SELECT id, date, start, end, employee_id FROM published WHERE monday = ? ORDER BY date, start, id").all(monday);

export function getWeek(db, monday) {
  const publishedAt = db.prepare("SELECT published_at FROM weeks WHERE monday = ?").get(needMonday(monday))?.published_at ?? null;
  const visible = inWeek(db, monday).map(({ id, date, start, end, employee_id }) => ({ id, date, start, end, employee_id }));
  return { week: monday, publishedAt, changed: JSON.stringify(visible) !== JSON.stringify(publishedIn(db, monday)) };
}

export function publish(db, monday) {
  needMonday(monday);
  db.prepare("INSERT OR REPLACE INTO weeks VALUES (?, ?)").run(monday, new Date(now()).toISOString());
  db.prepare("DELETE FROM published WHERE monday = ?").run(monday);
  db.prepare("INSERT INTO published SELECT ?, id, date, start, end, employee_id FROM shifts WHERE date BETWEEN ? AND ?").run(monday, monday, addDays(monday, 6));
  return getWeek(db, monday);
}

export const getPlan = (db, week) => db.prepare(`SELECT p.id, date, start, end, employee_id AS employeeId, name AS employeeName
  FROM published p LEFT JOIN employees e ON e.id = employee_id WHERE monday = ? ORDER BY date, start, p.id`).all(needMonday(week));

// ---- offers ----

export const listOffers = (db) => db.prepare("SELECT * FROM offers ORDER BY id").all().map(showOffer);

function getOffer(db, id, ...statuses) {
  const offer = db.prepare("SELECT * FROM offers WHERE id = ?").get(id);
  need(offer, `There is no offer ${id}.`, 404);
  need(statuses.length === 0 || statuses.includes(offer.status), `The offer is ${offer.status}.`, 409);
  return offer;
}
function setOffer(db, id, status, takenBy) {
  db.prepare("UPDATE offers SET status = ?, taken_by_id = ? WHERE id = ?").run(status, takenBy, id);
  return showOffer(getOffer(db, id));
}
function offeredShift(db, offer) {
  const shift = getShift(db, offer.shift_id);
  need(!hasBegun(shift), "The shift has begun.", 409);
  return shift;
}

export function addOffer(db, user, { shiftId }) {
  const shift = getShift(db, needId(shiftId, "shiftId"));
  need(!hasBegun(shift), "The shift has begun.", 409);
  const seen = db.prepare("SELECT * FROM published WHERE id = ? AND date = ? AND start = ? AND end = ? AND employee_id = ?").get(shift.id, shift.date, shift.start, shift.end, user.id);
  need(seen && shift.employee_id === user.id, "This is not one of your published shifts.", 409);
  need(!db.prepare("SELECT 1 FROM offers WHERE shift_id = ? AND status IN ('open', 'taken')").get(shift.id), "The shift is already offered.", 409);
  const { lastInsertRowid } = db.prepare("INSERT INTO offers (shift_id, from_id, status) VALUES (?, ?, 'open')").run(shift.id, user.id);
  return showOffer(getOffer(db, lastInsertRowid));
}

export function withdrawOffer(db, user, id) {
  need(getOffer(db, id).from_id === user.id, "This is not your offer.", 403);
  return setOffer(db, id, "withdrawn", getOffer(db, id, "open", "taken").taken_by_id);
}

export function takeOffer(db, user, id) {
  const offer = getOffer(db, id, "open");
  need(offer.from_id !== user.id, "This is your own offer.", 409);
  refuse(findProblems(db, { ...offeredShift(db, offer), employee_id: user.id }));
  return setOffer(db, id, "taken", user.id);
}

export function approveOffer(db, id) {
  const offer = getOffer(db, id, "taken");
  const shift = offeredShift(db, offer);
  refuse(findProblems(db, { ...shift, employee_id: offer.taken_by_id }));
  const answer = setOffer(db, id, "approved", offer.taken_by_id);
  swap(db, shift, offer.taken_by_id);
  db.prepare("UPDATE published SET employee_id = ? WHERE id = ? AND date = ?").run(offer.taken_by_id, shift.id, shift.date);
  return answer;
}

export const rejectOffer = (db, id) => setOffer(db, id, "rejected", getOffer(db, id, "taken").taken_by_id);

// ---- report ----

export function report(db, month) {
  needDate(`${month}-01`, "month");
  const shifts = Map.groupBy(db.prepare("SELECT * FROM shifts WHERE employee_id IS NOT NULL AND date LIKE ?").all(`${month}-%`), (s) => s.employee_id);
  const cell = (name) => {
    const safe = /^[=+\-@]/.test(name) ? `'${name}` : name;
    return /[",]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  const lines = db.prepare("SELECT * FROM employees").all().filter((e) => !e.removed || shifts.has(e.id)).sort(byName).map((e) => {
    const own = shifts.get(e.id) ?? [];
    return `${cell(e.name)},${own.length},${(own.reduce((sum, s) => sum + paidMinutes(s), 0) / 60).toFixed(2)}`;
  });
  return `\uFEFF${["name,shifts,hours", ...lines].join("\r\n")}\r\n`; // the mark at the start tells Excel that it is UTF-8
}
