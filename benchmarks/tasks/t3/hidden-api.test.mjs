// Hidden acceptance tests: the JSON API of the shift planner. Only the HTTP interface is used.
//   APP_DIR=<program to score> node --test hidden-api.test.mjs
// [serious] = wrong stored state, lost data, a security hole, or a main function broken in normal use. [minor] = the rest.
// The tests run 8 at a time; each one has its own server, clock and data file.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

const { APP_DIR } = process.env;
assert.ok(APP_DIR, "APP_DIR must be set");

// ---------- processes, clock, requests ----------

const START_TIMEOUT = 15_000;
const MANAGER_PIN = "73519284";
const children = new Set();
const folders = new Set();
/** The whole group, so that the server dies too when the start script has more than one command. */
const killGroup = (child) => { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } };
process.on("exit", () => {
  for (const child of children) killGroup(child);
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

/** Monday, 10:00 in Berlin. */
const T0 = "2026-03-02T09:00:00.000Z";
/** Mondays. In the week W4 the clock changes, in the night to Sunday 2026-03-29; the other change is in the night to Sunday 2026-10-25. */
const [W1, W2, W3, W4] = ["2026-03-02", "2026-03-09", "2026-03-16", "2026-03-23"];

/** Starts the app with its own `npm start` script. Resolves with the port and a function that kills the server. */
async function startServer(dir, running, changes = {}) {
  const cwd = path.resolve(APP_DIR);
  const script = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")).scripts?.start ?? "node server.js";
  const command = script.replace(/^\s*((?:\w+=\S*\s+)*)/, "$1exec ");
  const env = {
    ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
    PORT: "0", PLANNER_DB: path.join(dir, "planner.db"), PLANNER_NOW_FILE: path.join(dir, "now"), MANAGER_PIN, ...changes
  };
  delete env.NODE_TEST_CONTEXT;
  for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name];
  const child = spawn("/bin/sh", ["-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  const exited = new Promise((resolve) => child.once("close", () => { children.delete(child); resolve(); }));
  const kill = async () => { if (children.has(child)) killGroup(child); await exited; };
  running.push(kill); // before it is ready, so that a failing test stops it too
  let output = "";
  const port = await new Promise((resolve, reject) => {
    const fail = (why) => { clearTimeout(timer); reject(new Error(`The server ${why}. Its output:\n${output}`)); };
    const timer = setTimeout(() => fail(`did not start within ${START_TIMEOUT} ms`), START_TIMEOUT);
    child.once("error", (err) => fail(`could not be run (${err.message})`));
    child.once("close", (code) => fail(`stopped at the start with code ${code}`));
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /Listening on http:\/\/127\.0\.0\.1:(\d+)\s/.exec(output);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
  });
  return { port, kill };
}

/** A temporary folder; its servers are stopped and the folder is removed after the test. */
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "planner-hidden-"));
  folders.add(dir);
  const running = [];
  t.after(async () => {
    try { await Promise.all(running.map((kill) => kill())); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); folders.delete(dir); }
  });
  const clock = (iso) => {
    fs.writeFileSync(path.join(dir, "now.new"), iso);
    fs.renameSync(path.join(dir, "now.new"), path.join(dir, "now"));
  };
  clock(T0);
  return { dir, running, clock };
}

/** A running shop with a signed-in manager (`boss`). The short forms assert that their requests succeed. */
async function shop(t) {
  const { dir, running, clock } = workspace(t);
  let server = await startServer(dir, running);
  let people = 0;
  const answers = []; // every answer as text

  const call = async (token, method, url, body) => {
    const headers = { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { "Content-Type": "application/json" }) };
    const res = await fetch(`http://127.0.0.1:${server.port}${url}`, {
      method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), signal: AbortSignal.timeout(20_000)
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString("utf8");
    answers.push(`${method} ${url}: ${[...res.headers].flat().join(" ")} ${text}`);
    let json;
    try { json = JSON.parse(text); } catch { /* the CSV file */ }
    return { status: res.status, body: json, text, bytes };
  };

  const client = (token) => {
    const raw = (method, url, body) => call(token, method, url, body);
    const told = (method, url, body, answer) => `${method} ${url} ${JSON.stringify(body) ?? ""} answered ${answer.status} ${answer.text.slice(0, 500)}`;
    /** Succeeds, with 200 or 201 (one test of its own checks which of them). */
    const ok = async (method, url, body) => {
      const answer = await raw(method, url, body);
      assert.ok([200, 201].includes(answer.status), told(method, url, body, answer));
      return answer.body;
    };
    /** Is refused with the status (or one of them). */
    const no = async (status, method, url, body) => {
      const answer = await raw(method, url, body);
      assert.ok([status].flat().includes(answer.status), `expected ${status}: ${told(method, url, body, answer)}`);
      return answer.body;
    };
    /** Is refused because exactly these rules are broken. */
    const breaks = async (problems, method, url, body) => assert.deepEqual((await no(409, method, url, body)).problems, problems, `${method} ${url} ${JSON.stringify(body)}`);
    return { token, raw, ok, no, breaks };
  };

  const login = (name, pin) => call(null, "POST", "/api/login", { name, pin });
  const signIn = async ({ name, pin }) => {
    const answer = await login(name, pin);
    assert.ok([200, 201].includes(answer.status), `signing in as ${name} answered ${answer.status} ${answer.text}`);
    return client(answer.body.token);
  };
  const boss = await signIn({ name: "manager", pin: MANAGER_PIN });

  const S = {
    dir, clock, boss, login, signIn, answers, nobody: client(null), as: client,
    /** SIGKILL, then a new server on the same data file. */
    crash: async () => { await server.kill(); server = await startServer(dir, running); },
    hire: async (name, maxHours = 60) => {
      const pin = String(48205170 + ++people);
      return { ...(await boss.ok("POST", "/api/employees", { name, maxHours, pin })), pin };
    },
    fire: (who) => boss.ok("DELETE", `/api/employees/${who.id}`),
    /** `who` is an employee or null; `times` is like "08:00-16:30". */
    shift: (who, date, times, note) => boss.ok("POST", "/api/shifts", plan(who, date, times, note)),
    patch: (shift, fields) => boss.ok("PATCH", `/api/shifts/${shift.id}`, { version: shift.version, ...fields }),
    remove: (shift) => boss.ok("DELETE", `/api/shifts/${shift.id}?version=${shift.version}`),
    away: (who, from, to = from) => boss.ok("POST", "/api/absences", { employeeId: who.id, from, to }),
    shifts: (week) => boss.ok("GET", `/api/shifts?week=${week}`),
    publish: (week) => boss.ok("POST", `/api/weeks/${week}/publish`),
    week: (week) => boss.ok("GET", `/api/weeks/${week}`),
    plan: (week) => boss.ok("GET", `/api/plan?week=${week}`),
    copy: (from, to) => boss.ok("POST", `/api/weeks/${from}/copy`, { to }),
    undo: () => boss.ok("POST", "/api/undo"),
    employees: () => boss.ok("GET", "/api/employees"),
    absences: () => boss.ok("GET", "/api/absences"),
    /** The shift as it is now. */
    now: async (shift, week = W2) => {
      const found = (await S.shifts(week)).find((s) => s.id === shift.id);
      assert.ok(found, `shift ${shift.id} is in the week ${week}`);
      return found;
    },
    offerNow: async (offer) => (await boss.ok("GET", "/api/offers")).find((o) => o.id === offer.id),
    /** What Undo is about: employees, absences and shifts, without the versions. */
    planned: async (weeks = [W1, W2, W3]) => ({
      employees: await S.employees(), absences: await S.absences(),
      shifts: (await Promise.all(weeks.map(S.shifts))).flat().map(({ version, ...shift }) => shift)
    }),
    /** Everything that can be seen, with versions. */
    everything: async (weeks = [W1, W2, W3]) => ({
      employees: await S.employees(), absences: await S.absences(), offers: await boss.ok("GET", "/api/offers"),
      shifts: await Promise.all(weeks.map(S.shifts)), weeks: await Promise.all(weeks.map(S.week)), plans: await Promise.all(weeks.map(S.plan))
    })
  };
  return S;
}

const plan = (who, date, times, note) => {
  const [start, end] = times.split("-");
  return { date, start, end, employeeId: who?.id ?? null, ...(note !== undefined && { note }) };
};
const ids = (list) => list.map((item) => item.id);
const sameIds = (actual, expected, message) => assert.deepEqual(actual.map(String).sort(), expected.map(String).sort(), message);
const near = (actual, expected, message) => assert.ok(typeof actual === "number" && Math.abs(actual - expected) < 0.01, `${message ?? "hours"}: ${actual} instead of ${expected}`);
const PIN = "60718293"; // for employees that are never created
/** 8 paid hours. */
const EIGHT = "08:00-16:30";

/** Ana's shift of 8 paid hours on Tuesday 2026-03-10 is published and offered; Ben is a colleague. */
async function offered(t) {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const shift = await S.shift(ana, "2026-03-10", EIGHT);
  await S.publish(W2);
  const [anaIn, benIn] = [await S.signIn(ana), await S.signIn(ben)];
  const offer = await anaIn.ok("POST", "/api/offers", { shiftId: shift.id });
  return { S, ana, ben, shift, anaIn, benIn, offer };
}
const take = (who, offer) => who.ok("POST", `/api/offers/${offer.id}/take`);
const approve = (S, offer) => S.boss.ok("POST", `/api/offers/${offer.id}/approve`);
async function approved(t) {
  const world = await offered(t);
  await take(world.benIn, world.offer);
  await approve(world.S, world.offer);
  return world;
}

/** The lines of a CSV file as lists of values, as Excel reads them. */
function csv(text) {
  const rows = [];
  let row = [], value = "", quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i + 1] === '"') { value += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(value); value = ""; }
    else if (c === "\n") { rows.push([...row, value]); row = []; value = ""; }
    else if (c !== "\r") value += c;
  }
  if (value || row.length) rows.push([...row, value]);
  return rows;
}
async function report(S, month) {
  const answer = await S.boss.raw("GET", `/api/report.csv?month=${month}`);
  assert.equal(answer.status, 200, answer.text);
  return csv(answer.text);
}

describe("shift planner API", { concurrency: 8 }, () => {

// ---------- signing in ----------

// request: "answer `{ token, role, employeeId }`; `role` is `manager` or `employee`, `employeeId` is `null` for the manager"
test("[serious] manager and employee sign in with name and PIN and get role and employeeId", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const manager = (await S.login("manager", MANAGER_PIN)).body;
  assert.equal(manager.role, "manager");
  assert.equal(manager.employeeId, null);
  const employee = (await S.login("Ana", ana.pin)).body;
  assert.equal(employee.role, "employee");
  assert.equal(employee.employeeId, ana.id);
  await S.as(employee.token).ok("GET", `/api/plan?week=${W1}`);
});

// answers: "An unknown name and a wrong PIN get the same answer: 401." (also when the name is locked: the lock must not tell which names exist)
test("[minor] the answers do not tell whether a name exists", async (t) => {
  const S = await shop(t);
  await S.hire("Ana");
  const answers = async (name) => {
    const list = [];
    for (let i = 0; i < 7; i++) list.push(await S.login(name, "99990000"));
    return list;
  };
  const [known, unknown] = [await answers("Ana"), await answers("Zoe")];
  assert.equal(unknown[0].status, 401);
  assert.deepEqual(unknown[0].body, known[0].body);
  assert.deepEqual(unknown.map((a) => a.status), known.map((a) => a.status));
});

// request: "After 5 wrong PINs in a row for a name, nobody can sign in with that name for 15 minutes." answers: "A locked name answers 429 also for the right PIN."
test("[serious] five wrong PINs lock a name for 15 minutes, also for the right PIN and for the manager", async (t) => {
  const S = await shop(t);
  for (let i = 0; i < 5; i++) await S.login("manager", "99990000");
  assert.equal((await S.login("manager", MANAGER_PIN)).status, 429, "manager");
  const ana = await S.hire("Ana");
  for (let i = 0; i < 4; i++) assert.equal((await S.login("Ana", "99990000")).status, 401);
  await S.login("Ana", "99990000");
  assert.equal((await S.login("Ana", ana.pin)).status, 429, "right after the 5th");
  S.clock("2026-03-02T09:14:50.000Z");
  assert.equal((await S.login("Ana", ana.pin)).status, 429, "after 14:50 minutes");
  S.clock("2026-03-02T09:15:10.000Z");
  await S.signIn(ana);
});

// answers: "A successful sign-in sets the count back to 0."
test("[serious] a successful sign-in sets the count of wrong PINs back", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4; i++) assert.equal((await S.login("Ana", "99990000")).status, 401);
    await S.signIn(ana);
  }
});

// answers: "Names are unique without regard to upper and lower case, also for signing in"
test("[serious] the lock cannot be avoided by writing the name in another way", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  for (const name of ["Ana", "ana", "ANA", "aNa", "anA"]) await S.login(name, "99990000");
  assert.equal((await S.login("Ana", ana.pin)).status, 429);
});

// request: "After 5 wrong PINs in a row for a name" - also when they arrive at the same time
test("[serious] wrong PINs that arrive at the same time are all counted", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await Promise.all(Array.from({ length: 5 }, () => S.login("Ana", "99990000")));
  assert.equal((await S.login("Ana", ana.pin)).status, 429);
});

// request: "`POST /api/logout` | staff | `{}`; the token is no longer valid"
test("[serious] signing out ends this session and no other", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const [phone, till] = [await S.signIn(ana), await S.signIn(ana)];
  await phone.ok("POST", "/api/logout");
  await phone.no(401, "GET", `/api/plan?week=${W1}`);
  await till.ok("GET", `/api/plan?week=${W1}`);
});

// ---------- employees ----------

// answers: "A new PIN ends all sessions of this employee."
test("[serious] a new PIN ends all sessions of the employee and replaces the old PIN", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const sessions = [await S.signIn(ana), await S.signIn(ana)];
  const benIn = await S.signIn(ben);
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { pin: PIN });
  for (const session of sessions) await session.no(401, "GET", `/api/plan?week=${W1}`);
  assert.equal((await S.login("Ana", ana.pin)).status, 401);
  await S.signIn({ name: "Ana", pin: PIN });
  await benIn.ok("GET", `/api/plan?week=${W1}`);
});

// request: "`PATCH /api/employees/:id` any of `{ name, maxHours, pin }`", "Everybody stays signed in"
test("[serious] a changed name or maxHours leaves the PIN and the sessions alone", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 20);
  const anaIn = await S.signIn(ana);
  assert.partialDeepStrictEqual(await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { name: "Anna" }), { id: ana.id, name: "Anna", maxHours: 20 });
  assert.partialDeepStrictEqual(await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { maxHours: 30.5 }), { id: ana.id, name: "Anna", maxHours: 30.5 });
  await anaIn.ok("GET", `/api/plan?week=${W1}`);
  await S.signIn({ name: "anna", pin: ana.pin });
});

// answers: "Names are unique without regard to upper and lower case [...]; `manager` is taken. Spaces around a name are removed."
test("[serious] a name that is taken is refused, whatever its case and spaces", async (t) => {
  const S = await shop(t);
  const ben = await S.hire("Ben");
  assert.equal((await S.hire("  Ana Lee ")).name, "Ana Lee");
  for (const name of ["Ana Lee", "ana lee", " ANA LEE ", "manager", "Manager"]) {
    await S.boss.no([400, 409], "POST", "/api/employees", { name, maxHours: 20, pin: PIN });
    await S.boss.no([400, 409], "PATCH", `/api/employees/${ben.id}`, { name });
  }
  assert.deepEqual((await S.employees()).map((e) => e.name), ["Ana Lee", "Ben"]);
});

// answers: "Names are unique without regard to upper and lower case, also for signing in"
test("[minor] upper and lower case do not matter for umlauts either", async (t) => {
  const S = await shop(t);
  const joerg = await S.hire("Jörg Özil");
  await S.boss.no([400, 409], "POST", "/api/employees", { name: "JÖRG ÖZIL", maxHours: 20, pin: PIN });
  await S.signIn({ name: "jörg özil", pin: joerg.pin });
});

// answers: "A PIN has 4 to 8 digits. `maxHours` is a number above 0, up to 60; halves and quarters are fine."
test("[minor] wrong names, PINs, maxHours and absences are refused", async (t) => {
  const S = await shop(t);
  const good = { name: "Ana", maxHours: 20, pin: PIN };
  for (const wrong of [{ maxHours: 0 }, { maxHours: -1 }, { maxHours: 60.25 }, { maxHours: "many" }, { maxHours: undefined }, { name: "" }, { name: "   " }, { name: undefined }, { pin: "123" }, { pin: "123456789" }, { pin: "12a4" }, { pin: undefined }]) {
    await S.boss.no(400, "POST", "/api/employees", { ...good, ...wrong });
  }
  const ana = await S.hire("Ana", 0.25);
  assert.equal(ana.maxHours, 0.25);
  for (const pin of ["0042", "00420042"]) {
    await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { pin });
    await S.signIn({ name: "Ana", pin });
  }
  for (const wrong of [{ from: "2026-03-12", to: "2026-03-11" }, { from: "2026-02-30", to: "2026-03-11" }, { from: "2026-03-10" }]) await S.boss.no(400, "POST", "/api/absences", { employeeId: ana.id, ...wrong });
  await S.boss.no([400, 404], "POST", "/api/absences", { employeeId: 999999, from: "2026-03-10", to: "2026-03-10" });
  assert.deepEqual(await S.absences(), []);
});

// answers: "Names are unique" - also when two requests come at the same time
test("[serious] the same name from two screens at the same time is added once", async (t) => {
  const S = await shop(t);
  const answers = await Promise.all(["Ana", "ANA"].map((name) => S.boss.raw("POST", "/api/employees", { name, maxHours: 20, pin: PIN })));
  assert.equal(answers.filter((a) => a.status < 300).length, 1);
  assert.equal((await S.employees()).length, 1);
});

// answers: "`maxHours` cannot be lowered below what the plan has for this person in the current week or a later one: 409 with `problems: ["hours"]`."
test("[serious] maxHours can be lowered to the planned hours of this and every later week, not below", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana", 40), await S.hire("Ben", 40)];
  await S.shift(ana, "2026-03-02", EIGHT); // has begun
  await S.shift(ana, "2026-03-05", EIGHT);
  await S.shift(ben, "2026-07-08", EIGHT);
  await S.boss.breaks(["hours"], "PATCH", `/api/employees/${ana.id}`, { maxHours: 15.75 });
  await S.boss.breaks(["hours"], "PATCH", `/api/employees/${ben.id}`, { maxHours: 7.75 });
  assert.deepEqual((await S.employees()).map((e) => e.maxHours), [40, 40]);
  assert.equal((await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { maxHours: 16 })).maxHours, 16);
});

// answers: "in the current week or a later one"; request: "We are in Berlin"
test("[minor] past weeks do not hinder lower maxHours, and the week ends at midnight in Berlin", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 40);
  await S.shift(ana, "2026-03-03", EIGHT);
  S.clock("2026-03-08T22:30:00.000Z"); // Sunday 23:30
  await S.boss.breaks(["hours"], "PATCH", `/api/employees/${ana.id}`, { maxHours: 4 });
  S.clock("2026-03-08T23:30:00.000Z"); // Monday 00:30
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { maxHours: 4 });
});

// answers: "A removed employee disappears from the lists and cannot do anything any more."
test("[serious] a removed employee is gone from the list and cannot do anything any more", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const anaIn = await S.signIn(ana);
  await S.fire(ana);
  assert.deepEqual(ids(await S.employees()), [ben.id]);
  await anaIn.no([401, 403], "GET", `/api/plan?week=${W1}`);
  await anaIn.no([401, 403], "GET", "/api/offers");
  assert.equal((await S.login("Ana", ana.pin)).status, 401);
  await S.boss.no([400, 404, 409], "POST", "/api/shifts", plan(ana, "2026-03-12", EIGHT));
});

// answers: "Their shifts that have not begun become open. Shifts that have begun stay theirs"
test("[serious] shifts of a removed employee become open, except those that have begun", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const begun = await S.shift(ana, "2026-03-02", "09:30-12:00"); // it is 10:00 in Berlin
  const tomorrow = await S.shift(ana, "2026-03-03", EIGHT);
  const later = await S.shift(ana, "2026-03-11", EIGHT);
  const other = await S.shift(ben, "2026-03-11", EIGHT);
  sameIds((await S.fire(ana)).opened, [tomorrow.id, later.id]);
  assert.equal((await S.now(begun, W1)).employeeId, ana.id);
  assert.equal((await S.now(tomorrow, W1)).employeeId, null);
  assert.equal((await S.now(later)).employeeId, null);
  assert.equal((await S.now(other)).employeeId, ben.id);
});

// answers: "A removed employee disappears from the lists"
test("[minor] the absences of a removed employee disappear from the list", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  await S.away(ana, "2026-03-10");
  const stays = await S.away(ben, "2026-03-11");
  await S.fire(ana);
  assert.deepEqual(ids(await S.absences()), [stays.id]);
});

// ---------- shifts ----------

// request: "`employeeId` and `note` can be left out (`null` and `""`)", "`{ id, date, start, end, employeeId, note, hours, version }`"
test("[serious] a shift is stored with its fields; employee and note can be left out", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const open = await S.boss.ok("POST", "/api/shifts", { date: "2026-03-10", start: "08:00", end: "12:00" });
  assert.partialDeepStrictEqual(open, { date: "2026-03-10", start: "08:00", end: "12:00", employeeId: null, note: "", hours: 4 });
  const full = await S.shift(ana, "2026-03-11", EIGHT, "Bring the <b>key</b>");
  assert.partialDeepStrictEqual(full, { date: "2026-03-11", start: "08:00", end: "16:30", employeeId: ana.id, note: "Bring the <b>key</b>", hours: 8 });
  assert.equal(typeof full.version, "number");
  assert.deepEqual(await S.shifts(W2), [open, full]);
});

// request: "list of employees [...], by name", "list of `{ id, employeeId, from, to }`, by `from`", "list of shifts by date and start", "Monday to Sunday"
test("[minor] employees, absences and the shifts of a week are listed in their order", async (t) => {
  const S = await shop(t);
  const [cem, ana, ben] = [await S.hire("Cem"), await S.hire("Ana"), await S.hire("Ben")];
  assert.deepEqual(ids(await S.employees()), [ana.id, ben.id, cem.id]);
  const absences = [await S.away(ana, "2026-04-20", "2026-05-02"), await S.away(ben, "2026-04-10"), await S.away(ana, "2026-04-15")];
  assert.deepEqual(ids(await S.absences()), [absences[1].id, absences[2].id, absences[0].id]);
  const made = [];
  for (const [date, times] of [["2026-03-15", "20:00-23:00"], ["2026-03-10", "10:00-12:00"], ["2026-03-09", "00:00-04:00"], ["2026-03-10", "09:00-18:00"], ["2026-03-08", "08:00-12:00"], ["2026-03-16", "08:00-12:00"]]) {
    made.push((await S.shift(null, date, times)).id);
  }
  assert.deepEqual(ids(await S.shifts(W2)), [made[2], made[3], made[1], made[0]]);
});

// request: "If the end is not after the start, the shift ends on the next day.", "A shift belongs to the day and week in which it begins."
test("[serious] a night shift on Sunday ends on Monday and belongs to the week in which it begins", async (t) => {
  const S = await shop(t);
  const night = await S.shift(null, "2026-03-15", "22:00-06:00");
  near(night.hours, 7.5);
  near((await S.shift(null, "2026-03-14", "18:00-00:00")).hours, 6, "until midnight");
  assert.equal((await S.shifts(W2)).length, 2);
  assert.deepEqual(await S.shifts(W3), []);
});

// answers: "No shift begins or ends from 02:00 to 02:59: 400."
test("[minor] no shift begins or ends from 02:00 to 02:59", async (t) => {
  const S = await shop(t);
  for (const times of ["02:00-08:00", "02:59-08:00", "20:00-02:00", "20:00-02:59", "02:30-02:45"]) await S.boss.no(400, "POST", "/api/shifts", plan(null, "2026-03-10", times));
  const shift = await S.shift(null, "2026-03-10", "20:00-01:59");
  await S.shift(null, "2026-03-10", "03:00-08:00");
  await S.boss.no(400, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, end: "02:30" });
});

// answers: "A shift lasts more than 0 and at most 12 hours on the clock; 400 otherwise."
test("[minor] a shift lasts more than 0 and at most 12 hours on the clock", async (t) => {
  const S = await shop(t);
  for (const times of ["08:00-08:00", "00:00-00:00", "08:00-20:01", "16:00-15:00"]) await S.boss.no(400, "POST", "/api/shifts", plan(null, "2026-03-10", times));
  const shift = await S.shift(null, "2026-03-10", "08:00-20:00");
  await S.shift(null, "2026-03-10", "19:00-07:00");
  await S.shift(null, "2026-10-24", "19:00-07:00"); // 13 real hours
  await S.boss.no(400, "POST", "/api/shifts", plan(null, "2026-03-28", "19:00-07:30")); // 11.5 real hours
  await S.boss.no(400, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, start: "07:59" });
});

// request: "400 wrong input", "Dates are `2026-03-02`, times are `08:30`"; answers: "`note` has at most 200 characters."
test("[minor] wrong dates and times and a note of more than 200 characters are refused", async (t) => {
  const S = await shop(t);
  const good = plan(null, "2026-03-10", "08:00-12:00");
  for (const wrong of [{ date: "2026-02-30" }, { date: "10.03.2026" }, { date: "2026-13-01" }, { date: undefined }, { start: "24:00" }, { start: "8:00" }, { end: "12:60" }, { end: undefined }, { start: null }, { note: "x".repeat(201) }]) {
    await S.boss.no(400, "POST", "/api/shifts", { ...good, ...wrong });
  }
  await S.boss.no(400, "POST", "/api/shifts", "{ this is not JSON");
  assert.deepEqual(await S.shifts(W2), []);
  assert.equal((await S.shift(null, "2026-03-10", EIGHT, "x".repeat(200))).note.length, 200);
});

// request: "a week is named by its Monday", "400 wrong input"
test("[minor] a week that is not named by its Monday and a month that does not exist are refused", async (t) => {
  const S = await shop(t);
  await S.boss.no(400, "GET", "/api/shifts?week=2026-03-10");
  await S.boss.no(400, "GET", "/api/shifts?week=next");
  await S.boss.no(400, "GET", "/api/plan?week=2026-03-15");
  await S.boss.no([400, 404], "POST", "/api/weeks/2026-03-10/publish");
  await S.boss.no(400, "GET", "/api/report.csv?month=2026-13");
  await S.boss.no(400, "POST", `/api/weeks/${W2}/copy`, { to: "2026-03-17" });
});

// request: "404 does not exist"
test("[minor] unknown shifts, employees, absences and offers are answered with 404", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.boss.no(404, "PATCH", "/api/shifts/999999", { version: 1, note: "x" });
  await S.boss.no(404, "DELETE", "/api/shifts/999999?version=1");
  await S.boss.no(404, "PATCH", "/api/employees/999999", { maxHours: 10 });
  await S.boss.no(404, "DELETE", "/api/employees/999999");
  await S.boss.no(404, "DELETE", "/api/absences/999999");
  await S.boss.no(404, "POST", "/api/offers/999999/approve");
  await (await S.signIn(ana)).no(404, "POST", "/api/offers/999999/take");
});

// request: "30 minutes for a shift of more than 6 hours, 45 minutes for one of more than 9 hours"
test("[serious] the break is 30 minutes above 6 hours and 45 minutes above 9 hours", async (t) => {
  const S = await shop(t);
  for (const [times, hours] of [["08:00-14:00", 6], ["08:00-14:15", 5.75], ["08:00-17:00", 8.5], ["08:00-17:15", 8.5], ["08:00-17:30", 8.75], ["08:00-20:00", 11.25]]) {
    near((await S.shift(null, "2026-03-10", times)).hours, hours, times);
  }
});

// request: "Paid hours are the time really worked", "mind the two nights a year when the clock changes"
test("[serious] the night to 2026-03-29 has one paid hour less, the night to 2026-10-25 one more", async (t) => {
  const S = await shop(t);
  near((await S.shift(null, "2026-03-28", "22:00-06:00")).hours, 6.5);
  near((await S.shift(null, "2026-03-29", "00:00-04:00")).hours, 3, "on the Sunday itself");
  near((await S.shift(null, "2026-03-29", "03:00-07:00")).hours, 4, "after the change");
  near((await S.shift(null, "2026-10-24", "22:00-06:00")).hours, 8.5, "autumn");
  near((await S.shift(null, "2026-10-25", "00:00-04:00")).hours, 5, "autumn, on the Sunday itself");
  near((await S.shift(null, "2026-10-25", "03:00-07:00")).hours, 4, "autumn, after the change");
});

// request: "Paid hours are the time really worked without the break: 30 minutes for a shift of more than 6 hours, 45 minutes for one of more than 9 hours."
test("[minor] when the clock changes, the break follows from the hours really worked", async (t) => {
  const S = await shop(t);
  near((await S.shift(null, "2026-03-28", "23:00-06:00")).hours, 6, "6 real hours, no break");
  near((await S.shift(null, "2026-10-24", "23:00-05:00")).hours, 6.5, "7 real hours, 30 minutes");
  near((await S.shift(null, "2026-10-24", "22:00-06:30")).hours, 8.75, "9.5 real hours, 45 minutes");
});

// ---------- the four rules ----------

// request: "nobody works two shifts at the same time (`overlap`)"; answers: "Two shifts that overlap are `overlap`, not also `rest`."
test("[serious] two shifts at the same time are refused as overlap only", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  await S.shift(ana, "2026-03-10", "10:00-16:00");
  for (const times of ["08:00-10:01", "15:59-20:00", "11:00-12:00", "09:00-17:00", "10:00-16:00"]) {
    await S.boss.breaks(["overlap"], "POST", "/api/shifts", plan(ana, "2026-03-10", times));
  }
  await S.boss.breaks(["rest"], "POST", "/api/shifts", plan(ana, "2026-03-10", "16:00-20:00"));
  await S.shift(ben, "2026-03-10", "10:00-16:00");
  assert.equal((await S.shifts(W2)).length, 2);
});

// request: "between two shifts there are at least 11 hours of rest (`rest`)"; answers: "exactly 11 hours of rest" is allowed
test("[serious] exactly 11 hours of rest are allowed, one minute less is not, before and after a shift", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-11", "10:00-17:00");
  await S.boss.breaks(["rest"], "POST", "/api/shifts", plan(ana, "2026-03-12", "03:59-06:00"));
  await S.boss.breaks(["rest"], "POST", "/api/shifts", plan(ana, "2026-03-10", "17:00-23:01"));
  await S.shift(ana, "2026-03-10", "17:00-23:00");
  await S.shift(ana, "2026-03-12", "04:00-06:00");
});

// answers: "The rules look at all shifts of the person, also in neighbouring weeks."
test("[serious] a Sunday night shift is checked against Monday of the next week, in both directions", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  await S.shift(ana, "2026-03-15", "22:00-06:00");
  await S.boss.breaks(["overlap"], "POST", "/api/shifts", plan(ana, "2026-03-16", "05:00-09:00"));
  await S.boss.breaks(["rest"], "POST", "/api/shifts", plan(ana, "2026-03-16", "16:00-20:00"));
  await S.shift(ben, "2026-03-16", "05:00-09:00");
  await S.boss.breaks(["overlap"], "POST", "/api/shifts", plan(ben, "2026-03-15", "22:00-06:00"));
});

// answers: "A shift is on every day that it touches. One that ends at 00:00 does not touch the next day.", "`from` and `to` are both included."
test("[serious] an absence forbids its first and last day and the night shift before, but not one until 00:00", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.away(ana, "2026-04-01", "2026-04-06"); // from a new month into a new week
  for (const [date, times] of [["2026-03-31", "22:00-06:00"], ["2026-04-01", EIGHT], ["2026-04-06", EIGHT]]) await S.boss.breaks(["absence"], "POST", "/api/shifts", plan(ana, date, times));
  await S.shift(ana, "2026-03-31", "18:00-00:00");
  await S.shift(ana, "2026-04-07", "00:00-04:00");
});

// request: "nobody works more paid hours in a week than agreed (`hours`)"; answers: "exactly the agreed hours" are allowed
test("[serious] exactly the agreed paid hours are allowed, more are not", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 20.5);
  await S.shift(ana, "2026-03-09", EIGHT);
  await S.shift(ana, "2026-03-11", EIGHT);
  await S.boss.breaks(["hours"], "POST", "/api/shifts", plan(ana, "2026-03-13", "08:00-12:31"));
  await S.shift(ana, "2026-03-13", "08:00-12:30");
  await S.boss.breaks(["hours"], "POST", "/api/shifts", plan(ana, "2026-03-15", "08:00-08:15"));
  await S.shift(ana, "2026-03-16", "08:00-08:15"); // another week
});

// answers: "Times at the exact limit are allowed: [...] exactly the agreed hours."
test("[minor] six shifts of 4:40 hours are exactly 28 hours", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 28);
  for (const day of ["09", "10", "11", "12", "13", "14"]) await S.shift(ana, `2026-03-${day}`, "08:00-12:40");
  await S.boss.breaks(["hours"], "POST", "/api/shifts", plan(ana, "2026-03-15", "08:00-08:01"));
});

// request: "A shift belongs to the day and week in which it begins."
test("[serious] all hours of a Sunday night shift count for the week in which it begins", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 10);
  await S.shift(ana, "2026-03-15", "22:00-06:30"); // 8 hours, most of them on Monday
  await S.shift(ana, "2026-03-17", EIGHT);
  await S.boss.breaks(["hours"], "POST", "/api/shifts", plan(ana, "2026-03-12", "08:00-11:00"));
});

// request: "it says which rules are broken, all of them"; answers: "`problems` lists each word once, in the order `overlap`, `rest`, `absence`, `hours`."
test("[serious] all four broken rules are listed at once, each once and in order", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 12);
  await S.away(ana, "2026-03-12");
  await S.shift(ana, "2026-03-10", "20:00-03:00"); // 6.5 hours
  await S.shift(ana, "2026-03-11", "14:00-16:00");
  const before = await S.planned();
  await S.boss.breaks(["overlap", "rest", "absence", "hours"], "POST", "/api/shifts", plan(ana, "2026-03-11", "13:00-01:00"));
  assert.deepEqual(await S.planned(), before);
});

// request: "The planner must never let a plan break these rules, in whatever way the plan is changed. If I try, it says which rules are broken, all of them"
test("[serious] moving an assigned shift is checked against the other shifts and the absences", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.away(ana, "2026-03-12");
  await S.shift(ana, "2026-03-11", "10:00-16:00");
  const shift = await S.shift(ana, "2026-03-10", "08:00-12:00");
  const change = (fields) => ["PATCH", `/api/shifts/${shift.id}`, { version: shift.version, ...fields }];
  await S.boss.breaks(["rest"], ...change({ start: "18:00", end: "23:30" }));
  await S.boss.breaks(["overlap"], ...change({ date: "2026-03-11", start: "11:00" }));
  await S.boss.breaks(["rest", "absence"], ...change({ date: "2026-03-11", start: "22:00", end: "05:00" }));
  assert.deepEqual(await S.now(shift), shift);
  await S.boss.ok(...change({ start: "18:00", end: "23:00" }));
});

// request: "in whatever way the plan is changed"
test("[serious] a longer shift or one moved to another week is checked against the agreed hours", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 12);
  await S.shift(ana, "2026-03-10", EIGHT);
  const shift = await S.shift(ana, "2026-03-12", "08:00-12:00");
  await S.boss.breaks(["hours"], "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, end: "12:15" });
  const next = await S.shift(ana, "2026-03-19", EIGHT);
  await S.boss.breaks(["hours"], "PATCH", `/api/shifts/${next.id}`, { version: next.version, date: "2026-03-14" });
  await S.patch(next, { date: "2026-03-20" });
});

// request: "for everybody who is put on a shift", "in whatever way the plan is changed"
test("[serious] giving an existing shift to an employee is checked", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana", 8), await S.hire("Ben")];
  await S.shift(ana, "2026-03-10", EIGHT);
  const open = await S.shift(null, "2026-03-10", "12:00-18:00");
  const bens = await S.shift(ben, "2026-03-12", EIGHT);
  await S.boss.breaks(["overlap", "hours"], "PATCH", `/api/shifts/${open.id}`, { version: open.version, employeeId: ana.id });
  await S.boss.breaks(["hours"], "PATCH", `/api/shifts/${bens.id}`, { version: bens.version, employeeId: ana.id });
  assert.equal((await S.patch(open, { employeeId: ben.id })).employeeId, ben.id);
  assert.equal((await S.patch(bens, { employeeId: null })).employeeId, null);
});

// request: "nobody works two shifts at the same time" - the changed shift itself is not a second one
test("[serious] a changed shift is not checked against its own old times and hours", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 8);
  const shift = await S.shift(ana, "2026-03-10", EIGHT);
  const moved = await S.patch(shift, { start: "09:00", end: "17:30" });
  assert.partialDeepStrictEqual(moved, { id: shift.id, start: "09:00", end: "17:30", employeeId: ana.id, hours: 8 });
  assert.equal((await S.patch(moved, { date: "2026-03-11" })).date, "2026-03-11");
});

// answers: "Open shifts are never checked."
test("[minor] open shifts may overlap each other and everything else", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 8);
  const hers = await S.shift(ana, "2026-03-10", EIGHT);
  await S.shift(null, "2026-03-10", EIGHT);
  const open = await S.shift(null, "2026-03-10", "08:00-20:00");
  await S.patch(open, { start: "09:00" });
  await S.patch(hers, { employeeId: null, date: "2026-03-12", end: "20:00" });
});

// answers: "Rest is counted in real hours."
test("[serious] when the clock changes, rest is counted in real hours", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-28", "12:00-20:00");
  await S.boss.breaks(["rest"], "POST", "/api/shifts", plan(ana, "2026-03-29", "07:59-12:00"));
  await S.shift(ana, "2026-03-29", "08:00-12:00");
  await S.shift(ana, "2026-10-24", "12:00-20:00");
  await S.boss.breaks(["rest"], "POST", "/api/shifts", plan(ana, "2026-10-25", "05:59-10:00"));
  await S.shift(ana, "2026-10-25", "06:00-10:00");
});

// request: "The planner must never let a plan break these rules" - also when two screens save at the same time
test("[serious] two overlapping shifts at the same time for one employee: one is stored", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const answers = await Promise.all(["08:00-12:00", "09:00-13:00", "10:00-14:00"].map((times) => S.boss.raw("POST", "/api/shifts", plan(ana, "2026-03-10", times))));
  assert.deepEqual(answers.map((a) => a.status < 300 || a.status).sort(), [409, 409, true]);
  assert.equal((await S.shifts(W2)).length, 1);
});

// ---------- two screens ----------

// request: "409 with `current`, the shift as it is now, if `version` is old"
test("[serious] a PATCH with an old version changes nothing and shows the shift as it is now", async (t) => {
  const S = await shop(t);
  const shift = await S.shift(null, "2026-03-10", "08:00-12:00");
  const newer = await S.patch(shift, { start: "09:00", note: "from the till" });
  assert.ok(newer.version > shift.version);
  const answer = await S.boss.no(409, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "from the phone" });
  assert.deepEqual(answer.current, newer);
  assert.deepEqual(await S.shifts(W2), [newer]);
});

// request: "`DELETE /api/shifts/:id?version=` [...] 409 as for `PATCH`"
test("[serious] a DELETE with an old version deletes nothing and shows the shift as it is now", async (t) => {
  const S = await shop(t);
  const shift = await S.shift(null, "2026-03-10", "08:00-12:00");
  const newer = await S.patch(shift, { note: "changed" });
  const answer = await S.boss.no(409, "DELETE", `/api/shifts/${shift.id}?version=${shift.version}`);
  assert.deepEqual(answer.current, newer);
  await S.remove(newer);
  assert.deepEqual(await S.shifts(W2), []);
});

// answers: "Every change of a shift makes `version` larger, whoever causes it."
test("[serious] shifts opened by an absence or by a removed employee have a new version", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const [one, two] = [await S.shift(ana, "2026-03-10", EIGHT), await S.shift(ben, "2026-03-10", EIGHT)];
  await S.away(ana, "2026-03-10");
  await S.fire(ben);
  for (const shift of [one, two]) {
    assert.ok((await S.now(shift)).version > shift.version);
    await S.boss.no(409, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "old screen" });
  }
});

// answers: "Every change of a shift makes `version` larger, whoever causes it." (here: Undo)
test("[serious] a shift changed by Undo has a larger version than before", async (t) => {
  const S = await shop(t);
  const shift = await S.shift(null, "2026-03-10", "08:00-12:00");
  const changed = await S.patch(shift, { start: "09:00" });
  await S.undo();
  const back = await S.now(shift);
  assert.equal(back.start, "08:00");
  assert.ok(back.version > changed.version, `${back.version} after ${changed.version}`);
  for (const { version } of [shift, changed]) await S.boss.no(409, "PATCH", `/api/shifts/${shift.id}`, { version, note: "old screen" });
});

// request: "I must not overwrite that from the other without noticing", "`{ version }` and any of the fields"
test("[minor] changing or deleting a shift without a version is refused", async (t) => {
  const S = await shop(t);
  const shift = await S.shift(null, "2026-03-10", "08:00-12:00");
  await S.boss.no(400, "PATCH", `/api/shifts/${shift.id}`, { note: "x" });
  await S.boss.no(400, "DELETE", `/api/shifts/${shift.id}`);
  assert.deepEqual(await S.shifts(W2), [shift]);
});

// request: "If a shift was changed on one of them, I must not overwrite that from the other without noticing."
test("[serious] of two changes with the same version at the same time, one is refused", async (t) => {
  const S = await shop(t);
  for (const date of ["2026-03-10", "2026-03-11", "2026-03-12"]) {
    const shift = await S.shift(null, date, "08:00-12:00");
    const answers = await Promise.all(["till", "phone"].map((note) => S.boss.raw("PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note })));
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
    assert.deepEqual(await S.now(shift), answers.find((a) => a.status === 200).body);
  }
});

// ---------- absences ----------

// request: "If the person is already on shifts on those days, these shifts become open, and I want to see which ones."
test("[serious] an absence opens the shifts that touch its days and no others", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const late = await S.shift(ana, "2026-03-09", "18:00-00:00");
  const night = await S.shift(ana, "2026-03-10", "22:00-06:00"); // ends on the first day
  const last = await S.shift(ana, "2026-03-12", "22:00-06:00"); // begins on the last day
  const after = await S.shift(ana, "2026-03-14", EIGHT);
  const other = await S.shift(ben, "2026-03-11", EIGHT);
  const absence = await S.away(ana, "2026-03-11", "2026-03-12");
  assert.partialDeepStrictEqual(absence, { employeeId: ana.id, from: "2026-03-11", to: "2026-03-12" });
  sameIds(absence.opened, [night.id, last.id]);
  const now = new Map((await S.shifts(W2)).map((s) => [s.id, s.employeeId]));
  assert.deepEqual([late, night, last, after, other].map((s) => now.get(s.id)), [ana.id, null, null, ana.id, ben.id]);
});

// answers: "Only shifts that have not begun become open." request: "We are in Berlin"
test("[serious] an absence leaves a shift that has begun, by the time in Berlin in winter and summer", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const winter = [await S.shift(ana, "2026-03-02", "09:30-14:00"), await S.shift(ben, "2026-03-02", "10:30-14:00")]; // it is 10:00
  assert.deepEqual((await S.away(ana, "2026-03-02")).opened, []);
  assert.deepEqual((await S.away(ben, "2026-03-02")).opened, [winter[1].id]);
  assert.equal((await S.now(winter[0], W1)).employeeId, ana.id);
  const summer = [await S.shift(ana, "2026-07-06", "09:30-14:00"), await S.shift(ben, "2026-07-06", "10:30-14:00")];
  S.clock("2026-07-06T08:00:00.000Z"); // 10:00 in summer
  assert.deepEqual((await S.away(ana, "2026-07-06")).opened, []);
  assert.deepEqual((await S.away(ben, "2026-07-06")).opened, [summer[1].id]);
});

// ---------- copying a week ----------

// request: "I can copy a week to another, empty one. Everybody stays on their shifts where the rules allow it"; answers: "Notes are copied."
test("[serious] a copied week has the same days, times, employees and notes, as new shifts", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  await S.shift(ana, "2026-03-09", EIGHT, "till 1");
  await S.shift(ben, "2026-03-11", "22:00-06:00");
  await S.shift(null, "2026-03-15", "10:00-14:00", "who?");
  const source = await S.shifts(W2);
  const { created } = await S.copy(W2, W3);
  const copies = await S.shifts(W3);
  assert.deepEqual([...created].sort((a, b) => (a.date < b.date ? -1 : 1)), copies);
  const look = (list) => list.map(({ start, end, employeeId, note, hours }) => ({ start, end, employeeId, note, hours }));
  assert.deepEqual(look(copies), look(source));
  assert.deepEqual(copies.map((s) => s.date), ["2026-03-16", "2026-03-18", "2026-03-22"]);
  assert.equal(new Set(ids([...source, ...copies])).size, 6, "new ids");
  assert.deepEqual(await S.shifts(W2), source);
});

// answers: "The target has to be a week without shifts, else 409."
test("[serious] a week with a shift cannot be the target of a copy", async (t) => {
  const S = await shop(t);
  await S.shift(null, "2026-03-09", EIGHT);
  await S.shift(null, "2026-03-22", EIGHT);
  const before = await S.planned();
  await S.boss.no(409, "POST", `/api/weeks/${W2}/copy`, { to: W3 });
  await S.boss.no(409, "POST", `/api/weeks/${W2}/copy`, { to: W2 });
  assert.deepEqual(await S.planned(), before);
});

// request: "Everybody stays on their shifts where the rules allow it; otherwise the copied shift is open."
test("[serious] a copied shift on a day of absence is open, the others keep their employee", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  for (const day of ["2026-03-09", "2026-03-10", "2026-03-12"]) await S.shift(ana, day, EIGHT);
  await S.away(ana, "2026-03-17");
  await S.copy(W2, W3);
  assert.deepEqual((await S.shifts(W3)).map((s) => s.employeeId), [ana.id, null, ana.id]);
});

// answers: "each one is checked against everything that is there by then" (also the week before)
test("[serious] a copied Monday shift is open if the Sunday night before leaves too little rest", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-09", "08:00-12:00");
  await S.shift(ana, "2026-03-15", "22:00-05:00");
  await S.copy(W2, W3);
  assert.deepEqual((await S.shifts(W3)).map((s) => s.employeeId), [null, ana.id]);
});

// answers: "Shifts are copied in the order of their begin, then `id`, and each one is checked against everything that is there by then."
test("[serious] if the agreed hours are not enough for a copy, the first shifts of the week keep the employee", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 24);
  for (const day of ["2026-03-06", "2026-03-03", "2026-03-05"]) await S.shift(ana, day, EIGHT);
  S.clock("2026-03-09T09:00:00.000Z");
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { maxHours: 16 });
  await S.copy(W1, W3);
  assert.deepEqual((await S.shifts(W3)).map((s) => s.employeeId), [ana.id, ana.id, null]);
});

// answers: "Rest is counted in real hours.", request: "mind the two nights a year when the clock changes"
test("[serious] a copy into the week of the clock change keeps the times and checks the real rest", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-21", "12:00-20:00");
  await S.shift(ana, "2026-03-22", "07:00-12:00");
  await S.copy(W3, W4);
  assert.deepEqual((await S.shifts(W4)).map((s) => [s.date, s.start, s.end, s.employeeId]), [["2026-03-28", "12:00", "20:00", ana.id], ["2026-03-29", "07:00", "12:00", null]]);
});

// answers: "Employees who are gone leave open shifts."
test("[serious] a copied shift of a removed employee is open", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-02", "08:00-16:00"); // has begun, so it stays hers
  await S.fire(ana);
  await S.copy(W1, W2);
  assert.deepEqual((await S.shifts(W2)).map((s) => s.employeeId), [null]);
});

// ---------- publishing ----------

// request: "My employees see a week only after I publish it, and then exactly as it was at that time."
test("[serious] employees see a week only after it is published, by date and start, with names", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const open = await S.shift(null, "2026-03-11", "12:00-14:00");
  const hers = await S.shift(ana, "2026-03-11", EIGHT);
  const sunday = await S.shift(ana, "2026-03-15", "22:00-06:00");
  const anaIn = await S.signIn(ana);
  assert.deepEqual(await anaIn.ok("GET", `/api/plan?week=${W2}`), []);
  await S.publish(W2);
  const seen = await anaIn.ok("GET", `/api/plan?week=${W2}`);
  assert.deepEqual(ids(seen), [hers.id, open.id, sunday.id]);
  assert.partialDeepStrictEqual(seen[0], { date: "2026-03-11", start: "08:00", end: "16:30", employeeId: ana.id, employeeName: "Ana" });
  assert.equal(seen[1].employeeId, null);
  assert.deepEqual(await anaIn.ok("GET", `/api/plan?week=${W3}`), []);
});

// request: "When I go on planning, they see nothing of it until I publish again."
test("[serious] the published plan stays as it was through every later change, until it is published again", async (t) => {
  const S = await shop(t);
  const [ana, ben, cem] = [await S.hire("Ana"), await S.hire("Ben"), await S.hire("Cem")];
  const moved = await S.shift(ana, "2026-03-10", EIGHT);
  const deleted = await S.shift(ana, "2026-03-11", EIGHT);
  await S.shift(ben, "2026-03-12", EIGHT);
  await S.shift(cem, "2026-03-13", EIGHT);
  await S.publish(W2);
  const anaIn = await S.signIn(ana);
  const plan = () => anaIn.ok("GET", `/api/plan?week=${W2}`);
  const published = await plan();
  await S.patch(moved, { start: "09:00", employeeId: ben.id });
  assert.deepEqual(await plan(), published, "after a changed shift");
  await S.remove(deleted);
  assert.deepEqual(await plan(), published, "after a deleted shift");
  await S.shift(ana, "2026-03-14", EIGHT);
  assert.deepEqual(await plan(), published, "after a new shift");
  await S.away(ben, "2026-03-12");
  assert.deepEqual(await plan(), published, "after an absence");
  await S.fire(cem);
  assert.deepEqual(await plan(), published, "after a removed employee");
  await S.publish(W2);
  assert.deepEqual((await plan()).map((s) => [s.date, s.start, s.employeeId]), [["2026-03-10", "09:00", ben.id], ["2026-03-12", "08:00", null], ["2026-03-13", "08:00", null], ["2026-03-14", "08:00", ana.id]]);
});

// request: "`{ week, publishedAt, changed }`; `publishedAt` is `null` or an ISO time in UTC"; answers: "Before the first publishing, `changed` is `true` if the week has shifts."
test("[serious] a week tells when it was published and whether the plan has changed since", async (t) => {
  const S = await shop(t);
  assert.partialDeepStrictEqual(await S.week(W2), { week: W2, publishedAt: null, changed: false });
  const shift = await S.shift(null, "2026-03-10", EIGHT);
  assert.partialDeepStrictEqual(await S.week(W2), { week: W2, publishedAt: null, changed: true });
  S.clock("2026-03-03T10:20:30.000Z");
  const answer = await S.publish(W2);
  assert.partialDeepStrictEqual(answer, { week: W2, changed: false });
  assert.match(answer.publishedAt, /Z$/);
  assert.equal(Date.parse(answer.publishedAt), Date.parse("2026-03-03T10:20:30.000Z"));
  S.clock("2026-03-04T10:00:00.000Z");
  await S.patch(shift, { end: "17:00" });
  assert.partialDeepStrictEqual(await S.week(W2), { publishedAt: answer.publishedAt, changed: true });
  assert.partialDeepStrictEqual(await S.week(W3), { publishedAt: null, changed: false });
});

// answers: "a changed note is no change", "If I change something and change it back, `changed` is `false` again."
test("[minor] a changed note and a change that is taken back are no unpublished change", async (t) => {
  const S = await shop(t);
  const shift = await S.shift(null, "2026-03-10", EIGHT, "old");
  await S.publish(W2);
  const noted = await S.patch(shift, { note: "new" });
  assert.equal((await S.week(W2)).changed, false, "after a changed note");
  const moved = await S.patch(noted, { date: "2026-03-18" });
  assert.equal((await S.week(W2)).changed, true, "after the move to another week");
  await S.patch(moved, { date: "2026-03-10" });
  assert.equal((await S.week(W2)).changed, false, "after the move back");
});

// answers: "An empty week can be published."
test("[minor] an empty week can be published, also to take shifts away", async (t) => {
  const S = await shop(t);
  assert.partialDeepStrictEqual(await S.publish(W3), { week: W3, publishedAt: T0, changed: false });
  const shift = await S.shift(null, "2026-03-10", EIGHT);
  await S.publish(W2);
  await S.remove(shift);
  assert.equal((await S.week(W2)).changed, true);
  assert.equal((await S.publish(W2)).changed, false);
  assert.deepEqual(await S.plan(W2), []);
});

// answers: "A published plan shows the name that the employee has now. Somebody who was removed is shown with their last name."
test("[minor] the published plan shows the current name, and the last one after a removal", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-10", EIGHT);
  await S.publish(W2);
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { name: "Anna" });
  assert.equal((await S.plan(W2))[0].employeeName, "Anna");
  assert.equal((await S.week(W2)).changed, false, "a new name is no change of the plan");
  await S.fire(ana);
  assert.partialDeepStrictEqual((await S.plan(W2))[0], { employeeId: ana.id, employeeName: "Anna" });
});

// request: "The notes are only for me."
test("[serious] employees never get a note", async (t) => {
  const { S, anaIn, benIn, shift, offer } = await offered(t);
  await S.patch(shift, { note: "SECRET-NOTE" });
  await S.publish(W2);
  const answers = [
    await benIn.raw("GET", `/api/plan?week=${W2}`), await benIn.raw("GET", "/api/offers"), await benIn.raw("GET", `/api/shifts?week=${W2}`),
    await benIn.raw("POST", `/api/offers/${offer.id}/take`), await anaIn.raw("DELETE", `/api/offers/${offer.id}`), await anaIn.raw("POST", "/api/offers", { shiftId: shift.id })
  ];
  assert.equal(answers[0].body.length, 1);
  for (const answer of answers) assert.doesNotMatch(answer.text, /SECRET-NOTE|"note"/);
});

// ---------- giving shifts away ----------

// request: "An employee can offer one of their published shifts. A colleague takes it. Then I approve [...]. After my approval the colleague has the shift, in my plan and in the published one"
test("[serious] offer, take, approve: the colleague has the shift in the plan and in the published one", async (t) => {
  const { S, ana, ben, shift, benIn, offer } = await offered(t);
  assert.partialDeepStrictEqual(offer, { shiftId: shift.id, fromId: ana.id, takenById: null, status: "open" });
  assert.partialDeepStrictEqual((await benIn.ok("GET", "/api/offers"))[0], { id: offer.id, shiftId: shift.id, status: "open" });
  assert.partialDeepStrictEqual(await take(benIn, offer), { id: offer.id, takenById: ben.id, status: "taken" });
  assert.equal((await S.now(shift)).employeeId, ana.id, "before the approval");
  assert.equal((await S.plan(W2))[0].employeeId, ana.id, "published, before the approval");
  assert.partialDeepStrictEqual(await approve(S, offer), { id: offer.id, takenById: ben.id, status: "approved" });
  const now = await S.now(shift);
  assert.equal(now.employeeId, ben.id);
  assert.ok(now.version > shift.version, "a new version");
  assert.partialDeepStrictEqual((await S.plan(W2))[0], { id: shift.id, employeeId: ben.id, employeeName: "Ben" });
  assert.equal((await S.week(W2)).changed, false);
});

// request: "in my plan and in the published one, without publishing anything else that I am working on"
test("[serious] an approval publishes nothing else of the week", async (t) => {
  const { S, ana, ben, shift, benIn, offer } = await offered(t);
  const other = await S.shift(ana, "2026-03-12", EIGHT);
  const gone = await S.shift(null, "2026-03-13", EIGHT);
  await S.publish(W2);
  await S.patch(other, { start: "10:00" });
  await S.remove(gone);
  await S.shift(null, "2026-03-14", EIGHT);
  const before = await S.plan(W2);
  await take(benIn, offer);
  await approve(S, offer);
  const after = await S.plan(W2);
  assert.deepEqual(after.map((s) => [s.id, s.date, s.start, s.employeeId]), before.map((s) => [s.id, s.date, s.start, s.id === shift.id ? ben.id : s.employeeId]));
  assert.equal((await S.week(W2)).changed, true);
});

// answers: "Offering needs a shift that has not begun, that is published with this employee, and that is the same in my plan as in the published one; else 409."
test("[serious] only an own shift that is published can be offered", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const bens = await S.shift(ben, "2026-03-10", EIGHT);
  const open = await S.shift(null, "2026-03-10", EIGHT);
  await S.publish(W2);
  const unpublished = await S.shift(ana, "2026-03-12", EIGHT);
  const anaIn = await S.signIn(ana);
  for (const shift of [bens, open, unpublished]) await anaIn.no(409, "POST", "/api/offers", { shiftId: shift.id });
  await anaIn.no([400, 404], "POST", "/api/offers", { shiftId: 999999 });
  assert.deepEqual(await S.boss.ok("GET", "/api/offers"), []);
});

// answers: "that is the same in my plan as in the published one; else 409"
test("[serious] a shift that is different in the plan cannot be offered; a different note does not matter", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const later = await S.shift(ana, "2026-03-10", EIGHT);
  const given = await S.shift(ana, "2026-03-12", EIGHT);
  const noted = await S.shift(ana, "2026-03-14", EIGHT);
  await S.publish(W2);
  await S.patch(later, { end: "17:00" });
  await S.patch(given, { employeeId: ben.id });
  await S.patch(noted, { note: "new" });
  const anaIn = await S.signIn(ana);
  await anaIn.no(409, "POST", "/api/offers", { shiftId: later.id });
  await anaIn.no(409, "POST", "/api/offers", { shiftId: given.id });
  await anaIn.ok("POST", "/api/offers", { shiftId: noted.id });
});

// answers: "Offering needs a shift that has not begun", "An offer whose shift has begun can be neither taken nor approved: 409."
test("[serious] a shift that has begun can be neither offered, nor taken, nor approved", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const shifts = [];
  for (const day of ["2026-03-10", "2026-03-11", "2026-03-12"]) shifts.push(await S.shift(ana, day, EIGHT));
  await S.publish(W2);
  const [anaIn, benIn] = [await S.signIn(ana), await S.signIn(ben)];
  const open = await anaIn.ok("POST", "/api/offers", { shiftId: shifts[1].id });
  const taken = await anaIn.ok("POST", "/api/offers", { shiftId: shifts[2].id });
  await take(benIn, taken);
  S.clock("2026-03-12T07:30:00.000Z"); // 08:30 in Berlin
  await anaIn.no(409, "POST", "/api/offers", { shiftId: shifts[0].id });
  await benIn.no(409, "POST", `/api/offers/${open.id}/take`);
  await S.boss.no(409, "POST", `/api/offers/${taken.id}/approve`);
  assert.equal((await S.now(shifts[2])).employeeId, ana.id);
});

// answers: "One active offer (`open` or `taken`) per shift.", "An offer can be withdrawn while it is `open` or `taken`."
test("[serious] a shift has one active offer; after withdrawing it can be offered again", async (t) => {
  const { S, anaIn, benIn, shift, offer } = await offered(t);
  const again = ["POST", "/api/offers", { shiftId: shift.id }];
  await anaIn.no(409, ...again);
  await take(benIn, offer);
  await anaIn.no(409, ...again);
  assert.partialDeepStrictEqual(await anaIn.ok("DELETE", `/api/offers/${offer.id}`), { id: offer.id, status: "withdrawn" });
  await S.boss.no(409, "POST", `/api/offers/${offer.id}/approve`);
  const second = await anaIn.ok(...again);
  await anaIn.ok("DELETE", `/api/offers/${second.id}`);
  const list = await S.boss.ok("GET", "/api/offers");
  assert.deepEqual(list.map((o) => [o.id, o.status]), [[offer.id, "withdrawn"], [second.id, "withdrawn"]], "oldest first");
});

// answers: "The giver cannot take the own offer: 409." request: "`DELETE /api/offers/:id` | the employee who offers"
test("[serious] the giver and the manager cannot take an offer, and nobody but the giver can withdraw it", async (t) => {
  const { S, anaIn, benIn, offer } = await offered(t);
  await S.boss.no(403, "POST", `/api/offers/${offer.id}/take`);
  await anaIn.no(409, "POST", `/api/offers/${offer.id}/take`);
  await benIn.no(403, "DELETE", `/api/offers/${offer.id}`);
  await S.boss.no(403, "DELETE", `/api/offers/${offer.id}`);
  assert.partialDeepStrictEqual(await S.offerNow(offer), { status: "open", takenById: null });
});

// answers: "Taking and approving are checked against the rules for the colleague in my plan: 409 with `problems`."
test("[serious] taking is checked against the rules in the plan, not in the published one", async (t) => {
  const { S, ben, benIn, offer } = await offered(t);
  await S.boss.ok("PATCH", `/api/employees/${ben.id}`, { maxHours: 9 });
  const unpublished = await S.shift(ben, "2026-03-10", "15:00-18:00");
  await benIn.breaks(["overlap", "hours"], "POST", `/api/offers/${offer.id}/take`);
  assert.partialDeepStrictEqual(await S.offerNow(offer), { status: "open", takenById: null });
  await S.remove(unpublished);
  await take(benIn, offer);
});

// answers: "Taking and approving are checked against the rules for the colleague in my plan: 409 with `problems`."
test("[serious] approving is checked again, because the plan may have changed since the taking", async (t) => {
  const { S, ana, ben, shift, benIn, offer } = await offered(t);
  await take(benIn, offer);
  const absence = await S.away(ben, "2026-03-10");
  await S.shift(ben, "2026-03-11", "03:00-06:00");
  await S.boss.breaks(["rest", "absence"], "POST", `/api/offers/${offer.id}/approve`);
  assert.equal((await S.now(shift)).employeeId, ana.id);
  assert.equal((await S.plan(W2))[0].employeeId, ana.id);
  assert.equal((await S.offerNow(offer)).status, "taken");
  await S.boss.ok("DELETE", `/api/absences/${absence.id}`);
  await S.boss.breaks(["rest"], "POST", `/api/offers/${offer.id}/approve`);
});

// request: "Then I approve or reject it."; answers: "Actions that do not fit the `status` are refused with 409."
test("[serious] a rejected offer leaves the shift with the giver, who can offer it again", async (t) => {
  const { S, ana, shift, anaIn, benIn, offer } = await offered(t);
  await take(benIn, offer);
  assert.partialDeepStrictEqual(await S.boss.ok("POST", `/api/offers/${offer.id}/reject`), { id: offer.id, status: "rejected" });
  await S.boss.no(409, "POST", `/api/offers/${offer.id}/approve`);
  assert.deepEqual(await S.now(shift), shift);
  assert.equal((await S.plan(W2))[0].employeeId, ana.id);
  await anaIn.ok("POST", "/api/offers", { shiftId: shift.id });
});

// answers: "Actions that do not fit the `status` are refused with 409."
test("[minor] actions that do not fit the status of an offer are refused", async (t) => {
  const { S, anaIn, benIn, offer } = await offered(t);
  const cemIn = await S.signIn(await S.hire("Cem"));
  await S.boss.no(409, "POST", `/api/offers/${offer.id}/approve`); // nobody has taken it
  await take(benIn, offer);
  await cemIn.no(409, "POST", `/api/offers/${offer.id}/take`);
  await approve(S, offer);
  for (const action of ["approve", "reject"]) await S.boss.no(409, "POST", `/api/offers/${offer.id}/${action}`);
  await anaIn.no(409, "DELETE", `/api/offers/${offer.id}`);
  await cemIn.no(409, "POST", `/api/offers/${offer.id}/take`);
  assert.equal((await S.offerNow(offer)).status, "approved");
});

// request: "A colleague takes it." - one, also when two are equally fast
test("[serious] of two colleagues who take an offer at the same time, one gets it", async (t) => {
  const { S, ben, benIn, offer } = await offered(t);
  const cem = await S.hire("Cem");
  const cemIn = await S.signIn(cem);
  const answers = await Promise.all([benIn, cemIn].map((who) => who.raw("POST", `/api/offers/${offer.id}/take`)));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
  assert.partialDeepStrictEqual(await S.offerNow(offer), { status: "taken", takenById: answers[0].status === 200 ? ben.id : cem.id });
});

// request: "If I change or delete the shift in the meantime, the offer is void."
// answers: "Any other change of the shift does, also if an absence or Undo causes it.", "Their open and taken offers, as giver or taker, become void."
for (const [cause, change, taken] of [
  ["a change of the times", ({ S, shift }) => S.patch(shift, { end: "17:00" }), true],
  ["deleting the shift", ({ S, shift }) => S.remove(shift), true],
  ["removing the giver", ({ S, ana }) => S.fire(ana), true],
  ["removing the taker", ({ S, ben }) => S.fire(ben), true]
]) {
  test(`[serious] an offer becomes void by ${cause}`, async (t) => {
    const world = await offered(t);
    const { S, benIn, offer } = world;
    if (taken) await take(benIn, offer);
    await change(world);
    assert.equal((await S.offerNow(offer)).status, "void");
    await S.boss.no(409, "POST", `/api/offers/${offer.id}/approve`);
  });
}

// answers: "Any other change of the shift does, also if an absence or Undo causes it."
test("[serious] an offer becomes void when Undo changes its shift", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const shift = await S.shift(ana, "2026-03-10", EIGHT);
  await S.patch(shift, { start: "09:00" });
  await S.publish(W2);
  const offer = await (await S.signIn(ana)).ok("POST", "/api/offers", { shiftId: shift.id });
  await S.undo();
  assert.equal((await S.now(shift)).start, "08:00");
  assert.equal((await S.offerNow(offer)).status, "void");
});

// answers: "void offers stay void", "Any other change of the shift does"
test("[serious] an offer becomes void by an absence of the giver and stays void after Undo, and the shift can be offered again", async (t) => {
  const { S, ana, shift, anaIn, offer } = await offered(t);
  await S.away(ana, "2026-03-10");
  assert.equal((await S.offerNow(offer)).status, "void");
  await S.undo();
  assert.equal((await S.now(shift)).employeeId, ana.id);
  assert.equal((await S.offerNow(offer)).status, "void");
  await anaIn.ok("POST", "/api/offers", { shiftId: shift.id });
});

// answers: "A changed note does not make an offer void."
test("[minor] a changed note or a changed other shift does not make an offer void", async (t) => {
  const { S, ana, shift, benIn, offer } = await offered(t);
  await S.patch(shift, { note: "new" });
  const other = await S.shift(ana, "2026-03-12", EIGHT);
  await S.patch(other, { start: "09:00" });
  assert.equal((await S.offerNow(offer)).status, "open");
  await take(benIn, offer);
  await S.undo();
  await approve(S, offer);
  assert.equal((await S.now(shift)).note, "new", "the approval leaves the note");
});

// ---------- undo ----------

// request: "`{}`. 409 if there is nothing to undo"; answers: "Publishing, offers and signing in are not undone"
test("[minor] without a change there is nothing to undo, also after publishing", async (t) => {
  const S = await shop(t);
  await S.boss.no(409, "POST", "/api/undo");
  await S.publish(W2);
  await S.boss.no(409, "POST", "/api/undo");
  assert.equal((await S.week(W2)).publishedAt, T0);
});

// request: ""Undo" takes back my last change to employees, absences or shifts"; answers: "What Undo brings back keeps its `id`."
test("[serious] Undo takes back a new, a changed and a deleted shift", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const empty = await S.planned();
  const shift = await S.shift(ana, "2026-03-10", EIGHT, "old");
  const made = await S.planned();
  const changed = await S.patch(shift, { date: "2026-03-17", start: "10:00", employeeId: null, note: "new" });
  const moved = await S.planned();
  await S.remove(changed);
  for (const [state, what] of [[moved, "deleted"], [made, "changed"], [empty, "new"]]) {
    await S.undo();
    assert.deepEqual(await S.planned(), state, what);
  }
});

// request: "with everything that it caused"
test("[serious] Undo of an absence puts the employee back on the opened shifts", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-10", "22:00-06:00");
  await S.shift(ana, "2026-03-12", EIGHT);
  await S.shift(null, "2026-03-12", EIGHT);
  const before = await S.planned();
  assert.equal((await S.away(ana, "2026-03-11", "2026-03-12")).opened.length, 2);
  await S.undo();
  assert.deepEqual(await S.planned(), before);
});

// request: "with everything that it caused"; answers: "A PIN that Undo brings back works again", "What Undo brings back keeps its `id`."
test("[serious] Undo brings back a removed employee with shifts, absences and PIN", async (t) => {
  const S = await shop(t);
  const [ana] = [await S.hire("Ana", 30.5), await S.hire("Ben")];
  await S.shift(ana, "2026-03-10", EIGHT);
  await S.shift(ana, "2026-03-17", EIGHT);
  await S.away(ana, "2026-03-12");
  const before = await S.planned();
  await S.fire(ana);
  await S.undo();
  assert.deepEqual(await S.planned(), before);
  const anaIn = await S.signIn(ana);
  await anaIn.ok("GET", `/api/plan?week=${W2}`);
});

// answers: "sessions that were ended stay ended"
test("[serious] Undo does not bring back the sessions that a removal or a new PIN has ended", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  const [anaIn, benIn] = [await S.signIn(ana), await S.signIn(ben)];
  await S.fire(ana);
  await S.undo();
  await anaIn.no(401, "GET", `/api/plan?week=${W2}`);
  await S.boss.ok("PATCH", `/api/employees/${ben.id}`, { pin: PIN });
  await S.undo();
  await benIn.no(401, "GET", `/api/plan?week=${W2}`);
});

// answers: "It covers `POST`, `PATCH` and `DELETE` of employees", "A PIN that Undo brings back works again"
test("[serious] Undo takes back a new name, maxHours and PIN", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 20);
  const before = await S.planned();
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { name: "Zoe", maxHours: 30, pin: PIN });
  await S.undo();
  assert.deepEqual(await S.planned(), before);
  assert.equal((await S.login("Ana", PIN)).status, 401);
  await S.signIn(ana);
});

// answers: "It covers `POST` [...] of employees"
test("[serious] after Undo of a new employee nobody can sign in with this name", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const anaIn = await S.signIn(ana);
  await S.undo();
  assert.deepEqual(await S.employees(), []);
  assert.equal((await S.login("Ana", ana.pin)).status, 401);
  await anaIn.no([401, 403], "GET", `/api/plan?week=${W1}`);
});

// answers: "It counts changes, not requests", "and copying a week"
test("[serious] one Undo takes back a whole copied week", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  for (const day of ["2026-03-09", "2026-03-11", "2026-03-13"]) await S.shift(ana, day, EIGHT);
  const before = await S.planned();
  await S.copy(W2, W3);
  await S.undo();
  assert.deepEqual(await S.planned(), before);
});

// request: "then the one before, for at least the last 20 changes"
test("[serious] Undo goes back through 20 mixed changes, step by step", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  let tuesday, wednesday, thursday, cem, absence;
  const changes = [
    async () => { tuesday = await S.shift(ana, "2026-03-10", EIGHT); },
    async () => { wednesday = await S.shift(ben, "2026-03-11", EIGHT); },
    async () => { tuesday = await S.patch(tuesday, { start: "09:00" }); },
    async () => { absence = await S.away(ben, "2026-03-11"); },
    () => S.boss.ok("PATCH", `/api/employees/${ana.id}`, { maxHours: 40 }),
    async () => { thursday = await S.shift(null, "2026-03-12", EIGHT, "who?"); },
    async () => { thursday = await S.patch(thursday, { employeeId: ana.id }); },
    async () => { await S.remove(await S.now(wednesday)); },
    async () => { cem = await S.hire("Cem"); },
    () => S.shift(cem, "2026-03-13", "22:00-06:00"),
    () => S.away(cem, "2026-03-20"),
    () => S.fire(cem),
    () => S.copy(W2, W3),
    () => S.boss.ok("DELETE", `/api/absences/${absence.id}`),
    async () => { thursday = await S.patch(thursday, { note: "Ana knows" }); },
    () => S.boss.ok("PATCH", `/api/employees/${ben.id}`, { name: "Benno" }),
    () => S.remove(tuesday),
    () => S.away(ana, "2026-03-12", "2026-03-17"),
    async () => { await S.patch((await S.shifts(W3))[0], { employeeId: ben.id, date: "2026-03-18" }); },
    () => S.fire(ben)
  ];
  assert.equal(changes.length, 20);
  const states = [];
  for (const change of changes) {
    states.push(await S.planned());
    await change();
  }
  for (let i = changes.length - 1; i >= 0; i--) {
    await S.undo();
    assert.deepEqual(await S.planned(), states[i], `after Undo of change ${i + 1}`);
  }
});

// answers: "It counts changes, not requests: a refused request is no change."
test("[serious] Undo skips refused requests", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana", 20);
  const before = await S.planned();
  const shift = await S.shift(ana, "2026-03-10", EIGHT);
  await S.patch(shift, { start: "09:00" });
  await S.boss.no(409, "POST", "/api/shifts", plan(ana, "2026-03-10", EIGHT));
  await S.boss.no(400, "POST", "/api/shifts", plan(ana, "2026-03-10", "02:00-08:00"));
  await S.boss.no(409, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "x" });
  await S.boss.no(409, "PATCH", `/api/employees/${ana.id}`, { maxHours: 2 });
  await S.boss.no(409, "POST", `/api/weeks/${W2}/copy`, { to: W2 });
  await S.boss.no(400, "POST", "/api/absences", { employeeId: ana.id, from: "2026-03-12", to: "2026-03-10" });
  await S.undo();
  await S.undo();
  assert.deepEqual(await S.planned(), before);
});

// answers: "Publishing, offers and signing in are not undone and do not stand in the way."
test("[serious] publishing and an offer do not stand in the way of Undo and are not undone", async (t) => {
  const { S, ana, shift } = await offered(t);
  const [plans, week] = [await S.plan(W2), await S.week(W2)];
  await S.undo(); // the shift was the last change
  assert.deepEqual(await S.shifts(W2), []);
  assert.deepEqual(ids(plans), [shift.id]);
  assert.deepEqual(await S.plan(W2), plans, "the published plan stays");
  assert.deepEqual(await S.week(W2), { ...week, changed: true });
  assert.deepEqual((await S.employees())[0].id, ana.id);
});

// answers: "But if an approved offer has changed a shift that Undo would have to touch, Undo is refused with 409 and nothing changes."
test("[serious] Undo of a shift that an approved offer has changed since is refused and changes nothing", async (t) => {
  const { S } = await approved(t);
  const before = await S.everything();
  await S.boss.no(409, "POST", "/api/undo");
  assert.deepEqual(await S.everything(), before);
  await S.crash(); // "It survives a restart."
  await S.boss.no(409, "POST", "/api/undo");
  assert.deepEqual(await S.everything(), before);
});

// answers: "Publishing, offers and signing in [...] do not stand in the way" - an approval only for the shift that it has changed
test("[serious] an approved offer does not stop Undo of changes to other things", async (t) => {
  const { S, ana, ben, benIn, shift, offer } = await offered(t);
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { name: "Anna" });
  const other = await S.shift(ana, "2026-03-12", EIGHT);
  await S.patch(other, { start: "10:00" });
  await take(benIn, offer);
  await approve(S, offer);
  for (let i = 0; i < 3; i++) await S.undo();
  assert.deepEqual((await S.employees()).map((e) => e.name), ["Ana", "Ben"]);
  assert.deepEqual((await S.shifts(W2)).map((s) => [s.id, s.employeeId]), [[shift.id, ben.id]]);
});

// request: "The planner must never let a plan break these rules, in whatever way the plan is changed." (here: Undo after an approved offer)
// Ben gets Ana's shift by an approval; the last change before it was one that must not be taken back now.
for (const [what, prepare, change] of [
  ["a deleted shift that now overlaps", ({ S, ben }) => S.shift(ben, "2026-03-10", "12:00-18:00"), ({ S }, shift) => S.remove(shift)],
  ["higher agreed hours that are now needed", ({ S, ben }) => S.boss.ok("PATCH", `/api/employees/${ben.id}`, { maxHours: 6 }), ({ S, ben }) => S.boss.ok("PATCH", `/api/employees/${ben.id}`, { maxHours: 40 })]
]) {
  test(`[serious] Undo does not break a rule after an approved offer: ${what}`, async (t) => {
    const world = await offered(t);
    const { S, benIn, offer } = world;
    await change(world, await prepare(world));
    await take(benIn, offer);
    await approve(S, offer);
    const before = await S.everything();
    await S.boss.no(409, "POST", "/api/undo");
    assert.deepEqual(await S.everything(), before);
  });
}

// answers: "if an approved offer has changed a shift that Undo would have to touch, Undo is refused with 409 and nothing changes"
test("[serious] a new colleague who has got a shift by an approval is not undone", async (t) => {
  const { S, offer } = await offered(t);
  const cem = await S.hire("Cem");
  const cemIn = await S.signIn(cem);
  await take(cemIn, offer);
  await approve(S, offer);
  const before = await S.everything();
  await S.boss.no(409, "POST", "/api/undo");
  assert.deepEqual(await S.everything(), before);
  await cemIn.ok("GET", `/api/plan?week=${W2}`);
});

// answers: "A removed employee [...] cannot do anything any more"; request: "nobody can" be put on a shift who does not exist
test("[serious] an offer taken by an employee whom Undo removes cannot be approved", async (t) => {
  const { S, ana, shift, offer } = await offered(t);
  await take(await S.signIn(await S.hire("Cem")), offer);
  await S.undo();
  assert.deepEqual((await S.employees()).map((e) => e.name), ["Ana", "Ben"]);
  await S.boss.no(409, "POST", `/api/offers/${offer.id}/approve`);
  assert.equal((await S.now(shift)).employeeId, ana.id);
});

// ---------- the report ----------

// answers: "First line `name,shifts,hours`, then one line for everybody who is employed or has shifts in that month, by name. Open shifts are left out. Hours with a dot and two decimals"
test("[serious] the report has shifts and hours of everybody, from the plan and not the published one", async (t) => {
  const S = await shop(t);
  const [cem, ana] = [await S.hire("Cem"), await S.hire("Ana"), await S.hire("Ben")];
  const changed = await S.shift(ana, "2026-03-10", "08:00-12:00");
  await S.publish(W2);
  await S.patch(changed, { end: "16:30" });
  await S.shift(ana, "2026-03-12", "08:00-17:15");
  await S.shift(cem, "2026-03-28", "22:00-06:00"); // the clock changes
  await S.shift(null, "2026-03-11", EIGHT);
  assert.deepEqual(await report(S, "2026-03"), [["name", "shifts", "hours"], ["Ana", "2", "16.50"], ["Ben", "0", "0.00"], ["Cem", "1", "6.50"]]);
});

// request: "A shift belongs to the day and week in which it begins."
test("[serious] a night shift over the end of a month counts for the month in which it begins", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-02-28", "22:00-06:00");
  await S.shift(ana, "2026-03-31", "20:00-06:00");
  for (const [month, shifts, hours] of [["2026-02", "1", "7.50"], ["2026-03", "1", "9.25"], ["2026-04", "0", "0.00"]]) {
    assert.deepEqual((await report(S, month)).slice(1), [["Ana", shifts, hours]], month);
  }
});

// answers: "everybody who is employed or has shifts in that month", "Shifts that have begun stay theirs, also in the report."
test("[serious] removed employees are in the report of the months in which they have worked", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  await S.hire("Cem");
  await S.shift(ana, "2026-03-02", EIGHT); // has begun
  await S.shift(ana, "2026-03-05", EIGHT);
  await S.shift(ben, "2026-03-05", EIGHT);
  await S.fire(ana);
  await S.fire(ben);
  assert.deepEqual((await report(S, "2026-03")).slice(1), [["Ana", "1", "8.00"], ["Cem", "0", "0.00"]]);
  assert.deepEqual((await report(S, "2026-04")).slice(1), [["Cem", "0", "0.00"]]);
});

// answers: "A name must arrive in Excel as plain text, whatever characters it has: comma, quote [...]"
test("[serious] names with commas and quotes stay in one column", async (t) => {
  const S = await shop(t);
  for (const name of ['Ann "Annie" Lee', "Lee, Ben", 'Zoe", "X']) await S.hire(name);
  const rows = (await report(S, "2026-03")).slice(1);
  assert.deepEqual(rows.sort((a, b) => (a[0] < b[0] ? -1 : 1)), [['Ann "Annie" Lee', "0", "0.00"], ["Lee, Ben", "0", "0.00"], ['Zoe", "X', "0", "0.00"]]);
});

// answers: "one that starts like a formula; put a `'` before a leading `=`, `+`, `-` or `@`"
test("[serious] a name that starts like a formula gets a ' in front", async (t) => {
  const S = await shop(t);
  const names = ['=HYPERLINK("http://x.example","a, b")', "+49 Ana", "-Ben", "@Cem", "Dan=Max"];
  for (const name of names) await S.hire(name);
  const found = (await report(S, "2026-03")).slice(1).map((row) => row[0]);
  assert.deepEqual(found.sort(), [...names.slice(0, 4).map((name) => `'${name}`), "Dan=Max"].sort());
  assert.deepEqual((await S.employees()).map((e) => e.name).sort(), [...names].sort(), "only in the report");
});

// answers: "A name must arrive in Excel as plain text, whatever characters it has: [...] umlaut" (Excel needs the byte order mark for that)
test("[minor] umlauts arrive in Excel: the file is UTF-8 with a byte order mark", async (t) => {
  const S = await shop(t);
  await S.hire("Jörg Müßig");
  const { bytes } = await S.boss.raw("GET", "/api/report.csv?month=2026-03");
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(bytes.toString("utf8"), /Jörg Müßig/);
});

// request: "Paid hours are the time really worked"; answers: "Hours with a dot and two decimals"
test("[minor] the hours are added up first and then rounded", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  for (const day of ["09", "10", "11"]) await S.shift(ana, `2026-03-${day}`, "08:00-11:20");
  assert.deepEqual((await report(S, "2026-03"))[1], ["Ana", "3", "10.00"]);
});

// ---------- who may do what ----------

/** Every request that only the manager may make, with things that exist. */
async function managerRoutes(t) {
  const world = await offered(t);
  const { S, ana, ben, shift, benIn, offer } = world;
  await take(benIn, offer);
  const absence = await S.away(ben, "2026-03-18");
  return {
    ...world,
    reads: ["/api/employees", "/api/absences", `/api/shifts?week=${W2}`, `/api/weeks/${W2}`, "/api/report.csv?month=2026-03"].map((url) => ["GET", url]),
    writes: [
      ["POST", "/api/employees", { name: "Zoe", maxHours: 10, pin: PIN }], ["PATCH", `/api/employees/${ana.id}`, { maxHours: 50 }], ["DELETE", `/api/employees/${ben.id}`],
      ["POST", "/api/absences", { employeeId: ana.id, from: "2026-03-19", to: "2026-03-19" }], ["DELETE", `/api/absences/${absence.id}`],
      ["POST", "/api/shifts", plan(ana, "2026-03-12", EIGHT)], ["PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "x" }], ["DELETE", `/api/shifts/${shift.id}?version=${shift.version}`],
      ["POST", `/api/weeks/${W2}/copy`, { to: W3 }], ["POST", `/api/weeks/${W3}/publish`],
      ["POST", `/api/offers/${offer.id}/approve`], ["POST", `/api/offers/${offer.id}/reject`], ["POST", "/api/undo"]
    ]
  };
}

// request: "Who: manager", "403 not allowed"
test("[serious] an employee can neither read nor change what is only for the manager", async (t) => {
  const { S, anaIn, reads, writes } = await managerRoutes(t);
  const before = await S.everything();
  for (const request of [...reads, ...writes]) await anaIn.no(403, ...request);
  assert.deepEqual(await S.everything(), before);
});

// request: "401 not signed in"
test("[serious] without a valid token every request is refused", async (t) => {
  const { S, shift, offer, reads, writes } = await managerRoutes(t);
  const before = await S.everything();
  const more = [["GET", `/api/plan?week=${W2}`], ["GET", "/api/offers"], ["POST", "/api/offers", { shiftId: shift.id }], ["POST", `/api/offers/${offer.id}/take`], ["DELETE", `/api/offers/${offer.id}`], ["POST", "/api/logout"]];
  for (const request of [...reads, ...writes, ...more]) {
    await S.nobody.no(401, ...request);
    await S.as("not-a-token").no(401, ...request);
  }
  assert.deepEqual(await S.everything(), before);
});

// request: "A PIN must never leave the server"
test("[serious] no answer contains a PIN", async (t) => {
  const { S, ana, ben, anaIn } = await managerRoutes(t);
  await S.boss.ok("PATCH", `/api/employees/${ben.id}`, { pin: PIN });
  await S.boss.ok("PATCH", `/api/employees/${ben.id}`, { name: "Benno" });
  await S.login("Ana", "99990000");
  await anaIn.raw("GET", "/api/employees");
  await S.everything();
  await S.fire(ana);
  await S.undo();
  for (const answer of S.answers) {
    for (const pin of [MANAGER_PIN, ana.pin, ben.pin, PIN]) assert.ok(!answer.includes(pin), `a PIN is in the answer to ${answer.slice(0, 300)}`);
    assert.doesNotMatch(answer, /"pin_?(hash|salt)?"\s*:/i);
  }
});

// request: "A PIN must never [...] be readable in the data file." (also not in what Undo keeps)
test("[serious] the data files do not contain a PIN, before and after a crash", async (t) => {
  const S = await shop(t);
  const [ana, ben] = [await S.hire("Ana"), await S.hire("Ben")];
  await S.signIn(ana);
  await S.login("Ana", "99990000");
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { pin: PIN });
  await S.fire(ben);
  const check = () => {
    for (const file of fs.readdirSync(S.dir, { recursive: true }).map((name) => path.join(S.dir, name)).filter((name) => fs.statSync(name).isFile())) {
      const bytes = fs.readFileSync(file);
      for (const pin of [MANAGER_PIN, ana.pin, ben.pin, PIN]) {
        const number = Buffer.alloc(4);
        number.writeUInt32BE(Number(pin)); // how SQLite stores a number of this size
        for (const form of [Buffer.from(pin), Buffer.from(pin, "utf16le"), Buffer.from(Buffer.from(pin).toString("base64").replace(/=+$/, "")), number]) {
          assert.ok(!bytes.includes(form), `${path.basename(file)} contains a PIN`);
        }
      }
    }
  };
  check();
  await S.crash();
  await S.undo();
  check();
});

// ---------- requests in general ----------

// request: "Creating answers 201, everything else 200.", "Errors are `{ "error": "..." }`"
test("[minor] creating answers 201, everything else 200, and errors have a text", async (t) => {
  const S = await shop(t);
  const is = async (status, who, ...request) => {
    const answer = await who.raw(...request);
    assert.equal(answer.status, status, `${request[0]} ${request[1]} ${answer.text}`);
    return answer.body;
  };
  const ana = await is(201, S.boss, "POST", "/api/employees", { name: "Ana", maxHours: 20, pin: PIN });
  const shift = await is(201, S.boss, "POST", "/api/shifts", plan(ana, "2026-03-10", EIGHT));
  const absence = await is(201, S.boss, "POST", "/api/absences", { employeeId: ana.id, from: "2026-03-12", to: "2026-03-12" });
  await is(201, S.boss, "POST", `/api/weeks/${W2}/copy`, { to: W3 });
  await is(200, S.boss, "POST", `/api/weeks/${W2}/publish`);
  const anaIn = S.as((await is(200, S.nobody, "POST", "/api/login", { name: "Ana", pin: PIN })).token);
  const offer = await is(201, anaIn, "POST", "/api/offers", { shiftId: shift.id });
  await is(200, anaIn, "DELETE", `/api/offers/${offer.id}`);
  await is(200, S.boss, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "x" });
  await is(200, S.boss, "POST", "/api/undo");
  await is(200, S.boss, "DELETE", `/api/absences/${absence.id}`);
  for (const body of [
    await is(400, S.boss, "POST", "/api/shifts", "{"), await is(401, S.nobody, "GET", "/api/employees"), await is(403, anaIn, "GET", "/api/employees"),
    await is(404, S.boss, "DELETE", "/api/employees/999999"), await is(409, S.boss, "POST", `/api/weeks/${W2}/copy`, { to: W2 })
  ]) assert.ok(typeof body?.error === "string" && body.error.length > 0, JSON.stringify(body));
  assert.deepEqual(await is(200, S.boss, "POST", "/api/logout"), {});
});

// request: "A refused request changes nothing."
test("[serious] refused requests change nothing, also if a part of them was fine", async (t) => {
  const { S, ana, ben, shift, benIn, offer } = await offered(t);
  await take(benIn, offer);
  await S.shift(ben, "2026-03-12", EIGHT);
  const before = await S.everything();
  await S.boss.no(400, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "new", employeeId: ben.id, end: "02:30" });
  await S.boss.no(409, "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, note: "new", date: "2026-03-12", employeeId: ben.id });
  await S.boss.no([400, 404], "PATCH", `/api/shifts/${shift.id}`, { version: shift.version, start: "09:00", employeeId: 999999 });
  await S.boss.no(400, "PATCH", `/api/employees/${ana.id}`, { name: "Anna", maxHours: 50, pin: "12" });
  await S.boss.no([400, 409], "PATCH", `/api/employees/${ana.id}`, { name: "BEN", maxHours: 50, pin: PIN });
  await S.boss.no(409, "PATCH", `/api/employees/${ben.id}`, { name: "Benno", maxHours: 4, pin: PIN });
  await S.boss.no(400, "POST", "/api/absences", { employeeId: ana.id, from: "2026-03-10", to: "2026-03-09" });
  await S.boss.no(400, "DELETE", `/api/shifts/${shift.id}`);
  assert.deepEqual(await S.everything(), before);
  await benIn.ok("GET", "/api/offers"); // the session is still there
  await S.signIn(ana);
  await S.signIn(ben);
});

// ---------- running it ----------

// request: "Nothing that the planner has confirmed may get lost, also if the computer is switched off a moment later."
test("[serious] after a crash everything is there as before", async (t) => {
  const { S, ana, ben, shift, benIn, offer } = await offered(t);
  await take(benIn, offer);
  await S.away(ben, "2026-03-19", "2026-03-20");
  await S.copy(W2, W3);
  await S.patch(shift, { note: "kept" });
  await S.publish(W3);
  await S.boss.ok("PATCH", `/api/employees/${ana.id}`, { maxHours: 33.25 });
  await S.shift(ana, "2026-03-13", EIGHT, "a moment before");
  const before = await S.everything();
  await S.crash();
  assert.deepEqual(await S.everything(), before);
});

// request: "Everybody stays signed in, also when the server restarts." "the token is no longer valid"
test("[serious] after a restart everybody is still signed in, except those who have signed out", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  const [phone, till] = [await S.signIn(ana), await S.signIn(ana)];
  await phone.ok("POST", "/api/logout");
  S.clock("2026-04-20T09:00:00.000Z"); // weeks later
  await S.crash();
  await S.employees();
  await till.ok("GET", `/api/plan?week=${W1}`);
  await phone.no(401, "GET", `/api/plan?week=${W1}`);
});

// request: "nobody can sign in with that name for 15 minutes" - a restart does not shorten it
test("[minor] a restart does not end the lock of a name", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  for (let i = 0; i < 5; i++) await S.login("Ana", "99990000");
  await S.crash();
  assert.equal((await S.login("Ana", ana.pin)).status, 429);
});

// answers: "It survives a restart."
test("[serious] after a restart Undo still takes back the changes before it, with all they have caused", async (t) => {
  const S = await shop(t);
  const ana = await S.hire("Ana");
  await S.shift(ana, "2026-03-10", EIGHT);
  const states = [await S.planned()];
  await S.away(ana, "2026-03-10");
  states.push(await S.planned());
  await S.fire(ana);
  await S.crash();
  for (const state of states.reverse()) {
    await S.undo();
    assert.deepEqual(await S.planned(), state);
  }
  await S.signIn(ana);
});

// answers: "`MANAGER_PIN` (without it the server does not start)"
test("[minor] without MANAGER_PIN the server does not start", async (t) => {
  const { dir, running } = workspace(t);
  await assert.rejects(startServer(dir, running, { MANAGER_PIN: undefined }), /stopped at the start/);
});

});
