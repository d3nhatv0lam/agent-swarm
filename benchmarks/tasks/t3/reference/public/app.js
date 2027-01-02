const $ = (id) => document.getElementById(id);
const VIEWS = { manager: ["Week", "Employees", "Absences", "Offers"], employee: ["Week", "Offers"] };
const WORDS = { overlap: "another shift at the same time", rest: "less than 11 hours of rest", absence: "absent on this day", hours: "more hours than agreed in this week" };
let session = JSON.parse(localStorage.getItem("session"));

/** An element with properties and children. Texts are always set as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const button = (text, onclick, className = "") => el("button", { type: "button", onclick, className }, text);

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, body: body && JSON.stringify(body), headers: session ? { authorization: `Bearer ${session.token}` } : {} });
  } catch {
    throw new Error("The server cannot be reached. Nothing was saved.");
  }
  if (res.ok) return res.headers.get("content-type").startsWith("text/csv") ? res.blob() : res.json();
  const answer = await res.json().catch(() => ({}));
  if (res.status === 401 && session) { signedOut(); throw new Error("Please sign in again."); }
  const reason = answer.problems ? `Not possible: ${answer.problems.map((p) => WORDS[p]).join("; ")}.` : answer.error;
  throw Object.assign(new Error(reason ?? "Something went wrong."), answer);
}

// ---- dates ----
const addDays = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const mondayOf = (date) => addDays(date, -((new Date(date).getUTCDay() + 6) % 7));
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
const dayName = (date) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(date));
const times = (s) => `${s.start}–${s.end}`;

// ---- where we are: in the address, so that reload and bookmarks work ----
function place() {
  const query = new URLSearchParams(location.search);
  const week = /^\d{4}-\d\d-\d\d$/.test(query.get("week") ?? "") && Date.parse(query.get("week")) ? mondayOf(query.get("week")) : mondayOf(today());
  const view = VIEWS[session.role].find((v) => v.toLowerCase() === query.get("view")) ?? "Week";
  return { week, view };
}
function go(change) {
  const { week, view } = { ...place(), ...change };
  history.pushState(null, "", `?week=${week}&view=${view.toLowerCase()}`);
  return show();
}
addEventListener("popstate", () => show());

const say = (text, failed) => { $("message").textContent = text; $("message").className = failed ? "error" : ""; };

/** Runs an action of a button: one at a time, and its error is shown. */
let busy = false;
async function act(work, done) {
  if (busy) return;
  busy = true;
  say("");
  try { await work(); await show(); if (done) say(done); } catch (err) { say(err.message, true); } finally { busy = false; }
}

let drawing = 0;
async function show() {
  if (!session) return signInView();
  const mine = ++drawing;
  const { view, week } = place();
  const content = await ({ Week: session.role === "manager" ? managerWeek : employeeWeek, Employees: employeesView, Absences: absencesView, Offers: offersView })[view](week)
    .catch((err) => { say(err.message, true); return null; });
  if (mine !== drawing || !session || !content) return;
  $("nav").replaceChildren(
    ...VIEWS[session.role].map((v) => { const b = button(v, () => { say(""); go({ view: v }); }); if (v === view) b.ariaCurrent = "page"; return b; }),
    button("Sign out", async () => { await api("POST", "/logout").catch(() => {}); signedOut(); }));
  const key = document.activeElement?.dataset?.key;
  $("main").replaceChildren(...content);
  if (key) $("main").querySelector(`[data-key="${key}"]`)?.focus();
}

// ---- signing in ----
function signedOut() {
  session = null;
  localStorage.removeItem("session");
  $("dialog").close();
  signInView();
}
function signInView() {
  drawing++;
  $("nav").replaceChildren();
  $("main").replaceChildren(el("h2", {}, "Sign in"), formOf([field("Name", "name", { required: true, autocomplete: "username" }), field("PIN", "pin", { required: true, type: "password", inputMode: "numeric", autocomplete: "current-password" })], "Sign in", async (values) => {
    session = await api("POST", "/login", values);
    localStorage.setItem("session", JSON.stringify(session));
    say("");
    await show();
  }));
}

// ---- forms ----
function field(label, name, props = {}, options) {
  const input = options ? el("select", { name }, options.map(([value, text]) => el("option", { value }, text))) : el("input", { name });
  Object.assign(input, props);
  return el("label", {}, label, input);
}

/** A form that stays as it is when `save(values)` fails, and sends once. */
function formOf(fields, submit, save, ...buttons) {
  const error = el("p", { className: "error", role: "alert" });
  let sending = false;
  const run = (work) => async (event) => {
    event.preventDefault();
    if (sending) return;
    sending = true;
    error.textContent = "";
    try { await work(Object.fromEntries(new FormData(form))); } catch (err) { error.textContent = err.message; err.repair?.(error); } finally { sending = false; }
  };
  const form = el("form", { noValidate: true, onsubmit: run(save) }, fields, error,
    el("div", { className: "buttons" }, el("button", { className: "main" }, submit), buttons.map(([text, work, close]) => button(text, close ? work : run(work)))));
  return form;
}

function openDialog(title, fields, save, ...buttons) {
  const from = document.activeElement?.dataset?.key;
  const dialog = $("dialog");
  const close = () => dialog.close();
  const saved = (work) => async (values) => { await work(values); close(); await show(); };
  dialog.replaceChildren(el("h2", { id: "dialog-title" }, title), formOf(fields, "Save", saved(save), ["Cancel", close, true], ...buttons.map(([text, work]) => [text, saved(work)])));
  dialog.onclose = () => document.querySelector(`[data-key="${from}"]`)?.focus();
  say("");
  dialog.showModal();
}
const keyed = (node, key) => { node.dataset.key = key; return node; };

// ---- week ----
function weekFrame(week, buttons, shifts, draw) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  return [
    el("h2", {}, `Week ${dayName(week)} – ${dayName(days[6])} ${days[6].slice(0, 4)}`),
    el("div", { className: "bar" }, keyed(button("Previous week", () => go({ week: addDays(week, -7) })), "previous"), keyed(button("Next week", () => go({ week: addDays(week, 7) })), "next"), buttons),
    el("div", { className: "week" }, days.map((day) => el("section", { className: "day" }, el("h3", {}, dayName(day)), shifts.filter((s) => s.date === day).map(draw))))
  ];
}

async function managerWeek(week) {
  const [shifts, employees, state] = await Promise.all([api("GET", `/shifts?week=${week}`), api("GET", "/employees"), api("GET", `/weeks/${week}`)]);
  const names = new Map(employees.map((e) => [e.id, e.name]));
  const nameOf = (id) => (id === null ? "Open" : names.get(id) ?? "Former employee");
  const edit = (shift) => shiftForm(shift, employees, week);
  const status = !state.publishedAt ? "Not published" : state.changed ? "Published, with changes that are not published" : "Published";
  const frame = weekFrame(week, [
    keyed(button("Add shift", () => edit(null), "main"), "add"),
    keyed(button("Copy to next week", () => act(() => api("POST", `/weeks/${week}/copy`, { to: addDays(week, 7) }), "Copied to the next week.")), "copy"),
    keyed(button("Publish", () => act(() => api("POST", `/weeks/${week}/publish`), "Published.")), "publish"),
    keyed(button("Undo", () => act(() => api("POST", "/undo"), "Your last change was taken back.")), "undo"),
    keyed(button("Hours for the accountant", () => act(() => download(week.slice(0, 7)))), "report")
  ], shifts, (s) => keyed(el("button", { type: "button", className: `shift ${s.employeeId ? "" : "open"}`, onclick: () => edit(s) }, `${nameOf(s.employeeId)} ${times(s)}`, s.note && el("span", { className: "note" }, s.note)), `shift-${s.id}`));
  frame.splice(1, 0, el("p", {}, status));
  return frame;
}

async function download(month) {
  const url = URL.createObjectURL(await api("GET", `/report.csv?month=${month}`));
  el("a", { href: url, download: `hours-${month}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function shiftForm(shift, employees, week) {
  let current = shift;
  const start = shift ?? { date: week, start: "", end: "", employeeId: null, note: "" };
  const people = [["", "Open"], ...employees.map((e) => [String(e.id), e.name])];
  if (start.employeeId && !employees.some((e) => e.id === start.employeeId)) people.push([String(start.employeeId), "Former employee"]);
  const body = (v) => ({ date: v.date, start: v.start, end: v.end, note: v.note, employeeId: v.employeeId === "" ? null : Number(v.employeeId) });
  /** After a conflict the person sees the other values first. Only then the next Save may replace them. */
  const conflict = (err) => {
    if (!err.current) throw err;
    current = err.current;
    const who = people.find(([id]) => id === String(current.employeeId ?? ""))?.[1] ?? "someone else";
    err.message = `Someone else has changed this shift. It is now: ${who}, ${current.date}, ${times(current)}${current.note && `, ${current.note}`}. Save again to replace this with your values, or cancel.`;
    throw err;
  };
  openDialog(shift ? "Change shift" : "Add shift", [
    field("Date", "date", { type: "date", value: start.date }), field("Start", "start", { type: "time", value: start.start }), field("End", "end", { type: "time", value: start.end }),
    field("Employee", "employeeId", { value: String(start.employeeId ?? "") }, people), field("Note", "note", { value: start.note, maxLength: 200 })
  ], (v) => (shift ? api("PATCH", `/shifts/${shift.id}`, { version: current.version, ...body(v) }).catch(conflict) : api("POST", "/shifts", body(v))),
  ...(shift ? [["Delete", () => api("DELETE", `/shifts/${shift.id}?version=${current.version}`).catch(conflict)]] : []));
}

async function employeeWeek(week) {
  const [shifts, offers] = await Promise.all([api("GET", `/plan?week=${week}`), api("GET", "/offers")]);
  const active = new Set(offers.filter((o) => ["open", "taken"].includes(o.status)).map((o) => o.shiftId));
  return weekFrame(week, [], shifts, (s) => el("div", { className: `shift ${s.employeeId ? "" : "open"}` }, el("p", {}, `${s.employeeName ?? "Open"} ${times(s)}`),
    s.employeeId === session.employeeId && (active.has(s.id) ? "Offered" : button("Offer", () => act(() => api("POST", "/offers", { shiftId: s.id }), "Your shift is offered.")))));
}

// ---- lists ----
const list = (rows, empty) => (rows.length ? el("ul", { className: "list" }, rows.map((r) => el("li", {}, r))) : el("p", {}, empty));

async function employeesView() {
  const employees = await api("GET", "/employees");
  const edit = (e) => openDialog(e ? "Change employee" : "Add employee", [
    field("Name", "name", { value: e?.name ?? "", autocomplete: "off" }), field("Hours per week", "maxHours", { type: "number", step: "0.25", min: "0", max: "60", value: e?.maxHours ?? "" }),
    field("PIN", "pin", { type: "password", inputMode: "numeric", autocomplete: "new-password", placeholder: e ? "unchanged" : "" })
  ], (v) => api(e ? "PATCH" : "POST", e ? `/employees/${e.id}` : "/employees", { name: v.name, maxHours: v.maxHours === "" ? null : Number(v.maxHours), ...(e && v.pin === "" ? {} : { pin: v.pin }) }));
  return [el("h2", {}, "Employees"), el("div", { className: "bar" }, keyed(button("Add employee", () => edit(null), "main"), "add"), undoButton()),
    list(employees.map((e) => [el("span", {}, `${e.name}, ${e.maxHours} hours per week`), el("span", { className: "buttons" }, keyed(button(`Change ${e.name}`, () => edit(e)), `change-${e.id}`),
      button(`Remove ${e.name}`, () => act(async () => { opened = (await api("DELETE", `/employees/${e.id}`)).opened; }).then(() => tellOpened(`${e.name} was removed.`))))]), "No employees yet.")];
}
let opened = null;
function tellOpened(text) {
  if (opened) say(`${text}${opened.length ? ` ${opened.length} shifts are open now.` : ""}`);
  opened = null;
}
const undoButton = () => keyed(button("Undo", () => act(() => api("POST", "/undo"), "Your last change was taken back.")), "undo");

async function absencesView() {
  const [absences, employees] = await Promise.all([api("GET", "/absences"), api("GET", "/employees")]);
  const names = new Map(employees.map((e) => [e.id, e.name]));
  const add = () => openDialog("Add absence", [field("Employee", "employeeId", {}, employees.map((e) => [String(e.id), e.name])), field("From", "from", { type: "date" }), field("To", "to", { type: "date" })], async (v) => {
    const answer = await api("POST", "/absences", { employeeId: Number(v.employeeId), from: v.from, to: v.to });
    // The ids mean nothing to a person, so the weeks are read again to name the shifts.
    const weeks = [];
    for (let w = mondayOf(addDays(v.from, -1)); answer.opened.length && w <= v.to; w = addDays(w, 7)) weeks.push(w);
    const shifts = (await Promise.all(weeks.map((w) => api("GET", `/shifts?week=${w}`)))).flat().filter((s) => answer.opened.includes(s.id));
    if (shifts.length) say(`These shifts are open now: ${shifts.map((s) => `${dayName(s.date)} ${times(s)}`).join(", ")}.`);
  });
  return [el("h2", {}, "Absences"), el("div", { className: "bar" }, keyed(button("Add absence", add, "main"), "add"), undoButton()),
    list(absences.map((a) => [el("span", {}, `${names.get(a.employeeId)}: ${a.from} to ${a.to}`), button(`Remove absence of ${names.get(a.employeeId)}`, () => act(() => api("DELETE", `/absences/${a.id}`), "Removed."))]), "No absences.")];
}

async function offersView() {
  const manager = session.role === "manager";
  const offers = await api("GET", "/offers");
  const people = new Map((manager ? await api("GET", "/employees") : []).map((e) => [e.id, e.name]));
  const shifts = new Map();
  // Offers only carry ids. The shifts come from the weeks around the current one.
  const weeks = Array.from({ length: 14 }, (_, i) => addDays(mondayOf(place().week), (i - 2) * 7)).concat(Array.from({ length: 9 }, (_, i) => addDays(mondayOf(today()), i * 7)));
  for (const s of offers.length ? (await Promise.all([...new Set(weeks)].map((w) => api("GET", `/plan?week=${w}`)))).flat() : []) {
    shifts.set(s.id, s);
    if (s.employeeId) people.set(s.employeeId, s.employeeName);
  }
  const name = (id) => (id === session.employeeId ? "You" : people.get(id) ?? "A colleague");
  const does = (text, o, done) => button(text, () => act(() => api(text === "Withdraw" ? "DELETE" : "POST", `/offers/${o.id}${text === "Withdraw" ? "" : `/${text.toLowerCase()}`}`), done));
  return [el("h2", {}, "Offers"), list(offers.toReversed().map((o) => {
    const s = shifts.get(o.shiftId);
    const active = ["open", "taken"].includes(o.status);
    return [el("span", {}, `${name(o.fromId)}: ${s ? `${dayName(s.date)} ${times(s)}` : `shift ${o.shiftId}`}, ${o.status}${o.takenById ? `, taken by ${name(o.takenById)}` : ""}`), el("span", { className: "buttons" },
      manager && o.status === "taken" && [does("Approve", o, "Approved."), does("Reject", o, "Rejected.")],
      !manager && o.status === "open" && o.fromId !== session.employeeId && does("Take", o, "Taken. The manager has to approve it."),
      !manager && active && o.fromId === session.employeeId && does("Withdraw", o, "Withdrawn."))];
  }), "No offers.")];
}

show();
