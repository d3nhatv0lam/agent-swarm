// Hidden acceptance tests: the web page of the shift planner. Data is set up with the API, everything else goes through the page.
//   APP_DIR=<program to score> node --test hidden-page.test.mjs
// [serious] = a main function that cannot be used, lost or wrong data, script injection. [minor] = the rest.
// Things are found only by what the request fixes: roles, labels, names and visible texts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright-core";

const { APP_DIR } = process.env;
assert.ok(APP_DIR, "APP_DIR must be set");

// ---------- processes, clock, requests ----------

const START_TIMEOUT = 15_000;
const WAIT = 7_000;
const PIN = "90210";
const children = new Set();
const folders = new Set();
process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Waits until `fn` gives something truthy. An error in `fn` counts as "not yet". */
async function until(fn, what, ms = WAIT) {
  const end = Date.now() + ms;
  for (let last; ; await sleep(50)) {
    try { const value = await fn(); if (value) return value; } catch (err) { last = err; }
    if (Date.now() > end) assert.fail(`Not within ${ms} ms: ${what}${last ? `\n${last.message}` : ""}`);
  }
}
const seen = (fn, ms) => until(fn, "", ms).then(() => true, () => false);

/** Wednesday, 10:00 in Berlin. The week runs from Monday 2026-03-02 to Sunday 2026-03-08. */
const NOW = "2026-03-04T09:00:00.000Z";
const [WEEK, NEXT] = ["2026-03-02", "2026-03-09"];
const [THU, FRI, SAT] = ["2026-03-05", "2026-03-06", "2026-03-07"];

async function startServer(dir, port, stops) {
  const cwd = path.resolve(APP_DIR);
  const { start } = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")).scripts;
  const env = { ...process.env, PORT: String(port), PLANNER_DB: path.join(dir, "planner.db"), PLANNER_NOW_FILE: path.join(dir, "now"), MANAGER_PIN: PIN };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn("/bin/sh", ["-c", `exec ${start}`], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  const exited = new Promise((resolve) => child.once("close", () => { children.delete(child); resolve(); }));
  const stop = async () => { child.kill("SIGKILL"); await exited; };
  stops.push(stop);
  let output = "";
  const url = await new Promise((resolve, reject) => {
    const fail = (why) => { clearTimeout(timer); child.kill("SIGKILL"); reject(new Error(`The server ${why}. Its output:\n${output}`)); };
    const timer = setTimeout(() => fail(`did not start within ${START_TIMEOUT} ms`), START_TIMEOUT);
    child.once("error", (err) => fail(`could not be run (${err.message})`));
    child.once("close", (code) => fail(`stopped at the start with code ${code}`));
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /Listening on (http:\/\/127\.0\.0\.1:\d+)\s/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  return { url, stop };
}

let browser;

/** A server with its own data and clock, the manager's API and short forms of its requests. */
async function shop(t, { now = NOW } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "planner-page-"));
  folders.add(dir);
  const stops = [];
  t.after(async () => {
    await Promise.allSettled(stops.map((stop) => stop()));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  fs.writeFileSync(path.join(dir, "now"), now);
  let server = await startServer(dir, 0, stops);

  const request = async (token, method, url, body) => {
    const res = await fetch(`${server.url}/api${url}`, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { "content-type": "application/json" }) }
    });
    const text = await res.text();
    assert.ok(res.ok, `${method} ${url} ${JSON.stringify(body) ?? ""} answered ${res.status} ${text}`);
    return text && JSON.parse(text);
  };
  const login = async (name, pin) => {
    const { token } = await request(null, "POST", "/login", { name, pin });
    return (method, url, body) => request(token, method, url, body);
  };
  const api = await login("manager", PIN);
  const shifts = (week = WEEK) => api("GET", `/shifts?week=${week}`);

  /** A browser context of its own, like another device. `date` of the browser is that of the server. */
  const device = async (options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Europe/Berlin", locale: "en-GB", ...options });
    stops.unshift(() => context.close());
    context.setDefaultTimeout(WAIT);
    await context.addInitScript((time) => {
      const Real = Date;
      const offset = time - Real.now();
      globalThis.Date = new Proxy(Real, {
        construct: (target, args, self) => Reflect.construct(target, args.length ? args : [Real.now() + offset], self === globalThis.Date ? target : self),
        apply: () => new Real(Real.now() + offset).toString(),
        get: (target, key) => (key === "now" ? () => Real.now() + offset : Reflect.get(target, key))
      });
      const T = globalThis.Temporal;
      if (T) {
        const instant = () => T.Instant.fromEpochMilliseconds(Real.now() + offset);
        const zoned = (zone = T.Now.timeZoneId()) => instant().toZonedDateTimeISO(zone);
        Object.assign(T.Now, { instant, zonedDateTimeISO: zoned, plainDateISO: (z) => zoned(z).toPlainDate(), plainDateTimeISO: (z) => zoned(z).toPlainDateTime(), plainTimeISO: (z) => zoned(z).toPlainTime() });
      }
    }, Date.parse(now));
    return context;
  };
  /** Opens the page on a new device and signs in there. */
  const open = async (name, pin, options) => {
    const page = watch(await (await device(options)).newPage());
    await page.goto(`${server.url}/`);
    await signIn(page, name, pin);
    return page;
  };

  return {
    api, login, shifts, device, open,
    get url() { return server.url; },
    manager: (options) => open("manager", PIN, options),
    /** An employee; `page()` is the page with this person signed in. */
    person: async (name, maxHours = 40, pin = "4711") => {
      const { id } = await api("POST", "/employees", { name, maxHours, pin });
      return { id, name, pin, api: () => login(name, pin), page: (options) => open(name, pin, options) };
    },
    shift: (date, start, end, who, note = "") => api("POST", "/shifts", { date, start, end, employeeId: who?.id ?? null, note }),
    shiftNow: async (shift) => (await shifts(shift.week ?? WEEK)).find((s) => s.id === shift.id),
    publish: (week = WEEK) => api("POST", `/weeks/${week}/publish`),
    plan: (week = WEEK) => api("GET", `/plan?week=${week}`),
    restart: async () => { const { port } = new URL(server.url); await server.stop(); server = await startServer(dir, port, stops); }
  };
}

// ---------- finding things in a page that nobody has seen ----------

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (text) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(text)}(?![\\p{L}\\p{N}])`, "iu");
const only = (text) => new RegExp(`^\\s*${escape(text)}\\s*[:*]?\\s*$`, "i");
const visible = (locator) => locator.filter({ visible: true });
const DIALOG = "dialog, [role=dialog], [role=alertdialog]";

/** Native questions ("Really delete?") are answered with yes; their texts are kept, because an alert is an announcement. */
const nativeTexts = new WeakMap();
function watch(page) {
  nativeTexts.set(page, []);
  page.on("dialog", (dialog) => { nativeTexts.get(page).push(dialog.message()); dialog.accept().catch(() => {}); });
  return page;
}

/** The buttons, links and the like whose name contains the text. */
const controls = (scope, text) => {
  const name = text instanceof RegExp ? text : word(text);
  return visible(["link", "tab", "menuitem"].reduce((all, role) => all.or(scope.getByRole(role, { name })), scope.getByRole("button", { name })).or(scope.locator("summary").filter({ hasText: name })));
};
/** The one that is called exactly like the text, otherwise the first that contains it. */
async function control(scope, text, ms) {
  await until(() => controls(scope, text).count(), `a button or link "${text}"`, ms);
  const exact = controls(scope, text instanceof RegExp ? text : only(text));
  return (await exact.count()) ? exact.first() : controls(scope, text).first();
}
const press = async (scope, text) => (await control(scope, text)).click();
const offered = (page, text) => controls(page, text).count();

/** Opens one of the views. On a phone its link may be in a menu. */
async function goTo(page, view) {
  if (!(await seen(() => offered(page, view), 1500)) && (await offered(page, /menu|navigation|more/i))) await press(page, /menu|navigation|more/i);
  await press(page, view);
}

const FIELD = "input, select, textarea, [contenteditable=true], [role=combobox], [role=textbox], [role=spinbutton], [role=listbox], [role=radiogroup], button[aria-haspopup]";
const fields = (scope, name) => visible(["combobox", "textbox", "spinbutton", "listbox", "radiogroup", "group"].reduce(
  (all, role) => all.or(scope.getByRole(role, { name })), scope.getByLabel(name).and(scope.page().locator(FIELD))));
/** The open form: the dialog with `Save`, otherwise the form with `Save` (the one with the focus, if there are several), otherwise the page. */
async function openForm(page) {
  const has = page.getByRole("button", { name: word("Save") });
  const dialogs = visible(page.locator(DIALOG)).filter({ has });
  if (await dialogs.count()) return dialogs.last();
  const forms = visible(page.locator("form, [role=form]")).filter({ has });
  const focused = forms.filter({ has: page.locator(":focus") });
  if (await focused.count()) return focused.last();
  return (await forms.count()) ? forms.last() : page.locator("body");
}
async function field(page, label, scope) {
  let found;
  await until(async () => {
    const where = scope ?? (await openForm(page));
    for (const name of [only(label), word(label)]) if (await (found = fields(where, name)).count()) return true;
  }, `a field "${label}"`);
  return found.first();
}
const hasField = async (page, label) => (await fields(page.locator("body"), word(label)).count()) > 0;

/** Chooses the entry that begins with the text, in a native or a custom choice. */
async function choose(page, el, text) {
  const begins = new RegExp(`^\\s*${escape(text)}`, "i");
  if (await el.evaluate((e) => e.tagName === "SELECT")) {
    const index = await until(async () => 1 + (await el.evaluate((e) => [...e.options].map((o) => o.label || o.text))).findIndex((label) => begins.test(label)), `the entry "${text}"`);
    return el.selectOption({ index: index - 1 });
  }
  const radio = el.getByRole("radio", { name: begins });
  if (await radio.count()) return radio.first().check();
  await el.click();
  if (await el.evaluate((e) => e.tagName === "INPUT")) await el.fill(text);
  await visible(page.getByRole("option", { name: begins })).first().click();
}
/** Fills fields of the open form by their labels. */
async function fill(page, values) {
  for (const [label, value] of Object.entries(values)) {
    const el = await field(page, label);
    if (label === "Employee") await choose(page, el, value);
    else await el.fill(value);
  }
}
/** What is in the fields, in whatever form the page shows it. */
async function typed(page, labels) {
  const all = {};
  for (const label of labels) all[label] = await (await field(page, label)).evaluate((e) => (e.tagName === "SELECT" ? e.selectedOptions[0]?.text : e.value ?? e.querySelector("input:checked")?.value ?? e.innerText));
  return all;
}
const save = async (page) => press(await openForm(page), "Save");

async function signIn(page, name, pin) {
  const body = page.locator("body");
  await (await field(page, "Name", body)).fill(name);
  await (await field(page, "PIN", body)).fill(pin);
  await press(page, "Sign in");
  if (name === "manager") await until(() => offered(page, "Add shift"), "the week view after signing in");
  else await until(async () => !(await hasField(page, "PIN")), "signed in");
}

/** The shift in the manager's week view: a button with the name or `Open`, and the times. */
const shiftButton = (page, who, start, end) => visible(page.getByRole("button")).filter({ hasText: who }).filter({ hasText: new RegExp(`${start}\\s*[-‐‑‒–—−]\\s*${end}`) });
const sees = (page, who, start, end) => until(() => shiftButton(page, who, start, end).count(), `a shift button "${who} ${start}–${end}"`);
const openShift = async (page, who, start, end) => {
  await sees(page, who, start, end);
  await shiftButton(page, who, start, end).first().click();
  await field(page, "Start");
};
const shows = (page, text) => visible(page.getByText(text)).count();
const formGone = (page) => until(async () => !(await hasField(page, "Start")), "the form is closed");

/** Everything that a screen reader is told: live regions, the focused element, messages tied to a field, native dialogs. */
async function told(page) {
  const texts = await page.evaluate(() => {
    const all = (root) => [...root.querySelectorAll("*")].flatMap((e) => (e.shadowRoot ? [e, ...all(e.shadowRoot)] : [e]));
    const nodes = all(document);
    const big = (e) => { const r = e.getBoundingClientRect(); return r.width > 8 && r.height > 8 && getComputedStyle(e).visibility !== "hidden"; };
    const found = [];
    const note = (e, text = e?.innerText) => { if (e && text?.trim()) found.push({ text: text.trim(), big: big(e) }); };
    const tied = (e) => `${e.getAttribute("aria-describedby") ?? ""} ${e.getAttribute("aria-errormessage") ?? ""}`.split(/\s+/).filter(Boolean).forEach((id) => note(e.getRootNode().getElementById?.(id)));
    for (const e of nodes) {
      if (e.matches("[role=alert], [role=status], [role=log], [role=alertdialog], output, [aria-live]:not([aria-live=off])")) note(e);
      if (e.matches("[aria-invalid=true]")) tied(e);
    }
    let focus = document.activeElement;
    while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement;
    if (focus && focus !== document.body) {
      tied(focus);
      if (focus.matches("input, select, textarea")) { if (!focus.validity.valid) note(focus, focus.validationMessage); }
      else if (!focus.querySelector("input, select, textarea") && !focus.matches("button, a")) note(focus);
    }
    const shown = nodes.filter(big);
    for (const f of found) f.big ||= shown.some((e) => e.innerText?.includes(f.text));
    return found.filter((f) => f.big).map((f) => f.text);
  });
  return [...texts, ...nativeTexts.get(page)];
}
/** Does something that will be refused, and gives the message that is visible and announced. */
async function refusal(page, action) {
  const before = new Set(await told(page));
  nativeTexts.set(page, []);
  await action();
  let news;
  await until(async () => (news = (await told(page)).filter((text) => !before.has(text))).length, "a message that is visible and announced (live region, alert, focus or tied to the field)");
  return news.join("\n");
}

/** Presses and waits for the result. If the page first asks "Really?", the answer is yes. */
async function confirmed(page, button, done, what) {
  await button.click();
  if (await seen(done, 1200)) return;
  const yes = /^\W*(yes|ok|okay|confirm|really|continue|delete|remove|publish|copy|undo|approve|reject|withdraw|take|offer)(?![\p{L}])/iu;
  const asked = visible(page.locator(DIALOG)).last();
  const answer = controls((await asked.count()) ? asked : page.locator("body"), (await asked.count()) ? yes : /\b(yes|really|sure|confirm)\b/i);
  if (await answer.count()) await answer.first().click();
  await until(done, what);
}

/** A button in the smallest part of the page that has both the text and such a button, for example a row of a table. */
async function inRow(page, text, name) {
  const buttons = (scope) => scope.getByRole("button", { name }).or(scope.getByRole("link", { name }));
  const row = visible(page.locator("tr, li, article, section, div, dl, form, fieldset, details, [role=row], [role=listitem]")).filter({ hasText: text }).filter({ has: buttons(page) });
  return (await seen(() => row.count(), 2000)) ? visible(buttons(row.last())).first() : null;
}
const REMOVE = /\b(delete|remove)\b/i;
/** Opens the form of an employee: with a button like "Edit" in the row, or with the name itself. */
async function openPerson(page, name) {
  await until(() => shows(page, name), `"${name}" in the list of employees`);
  const button = (await inRow(page, name, /\b(edit|change|modify|update|open|details)\b/i)) ?? (await control(page, name));
  await button.click();
  await field(page, "Hours per week");
}

// ---------- keyboard ----------

/** Presses Tab until the focus is on the element. */
async function tabTo(page, find, what) {
  await until(async () => (await find()).count(), what);
  for (let i = 0; i < 150; i++) {
    if (await (await find()).and(page.locator(":focus")).count()) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`The Tab key does not reach ${what}`);
}
const tabToControl = (page, text, scope = page) => tabTo(page, async () => controls(scope, text), `"${text}"`);
/** Types into the field with the keys only. Native date and time fields differ by language, so the usual orders are tried. */
async function keyIn(page, label, value) {
  const el = await field(page, label);
  await tabTo(page, async () => el, `the field "${label}"`);
  const type = await el.evaluate((e) => (e.tagName === "SELECT" ? "select" : e.type));
  const [a, b, c] = value.split(/[-:]/);
  const orders = type === "date" ? [c + b + a, b + c + a, a + b + c] : type === "time" ? [a + b, `${String(a % 12 || 12).padStart(2, "0")}${b}${a < 12 ? "A" : "P"}`] : null;
  if (!orders) {
    if (type !== "select") await page.keyboard.press("ControlOrMeta+a");
    return page.keyboard.type(value);
  }
  for (const keys of orders) {
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.type(keys);
    if ((await el.inputValue()).startsWith(value)) return;
  }
  assert.fail(`"${label}" cannot be typed with the keys`);
}
const focusedText = (page) => page.evaluate(() => {
  let e = document.activeElement;
  while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
  return e === document.body ? "" : `${e?.innerText} ${e?.getAttribute("aria-label") ?? ""}`;
});

const LONG = "Wilhelmina-Friederike Donaudampfschifffahrtsgesellschaft";
const HTML = `"'><img src=x onerror=window.hacked=1><b>Bo`;

describe("page", { concurrency: 4 }, () => {
  before(async () => { browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome-stable", headless: true }); });
  after(() => browser?.close());
  const check = (name, fn) => test(name, { timeout: 60_000 }, fn);

  // ---------- signing in ----------

  // request: "Later a button `Sign out`."; "`POST /api/logout` [...] the token is no longer valid"
  check("[serious] an employee signs in and out, and is still signed out after a reload", async (t) => {
    const page = await (await (await shop(t)).person("Ana")).page();
    await press(page, "Sign out");
    await field(page, "PIN", page.locator("body"));
    await page.reload();
    await field(page, "PIN", page.locator("body"));
    await control(page, "Sign in");
  });

  // request: "Everybody stays signed in, also when the server restarts."
  check("[serious] the manager stays signed in after a restart of the server and a reload", async (t) => {
    const s = await shop(t);
    const page = await s.manager();
    await s.restart();
    await page.reload();
    await until(() => offered(page, "Add shift"), "the week view without signing in again");
  });

  // request: "If something is refused, the form stays open with everything that was typed, and the message is visible and announced to screen readers."
  check("[minor] a wrong PIN is announced, and the name stays in the form", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    const page = watch(await (await s.device()).newPage());
    await page.goto(`${s.url}/`);
    const body = page.locator("body");
    await (await field(page, "Name", body)).fill("Ana");
    await (await field(page, "PIN", body)).fill("0000");
    await refusal(page, () => press(page, "Sign in"));
    assert.equal(await (await field(page, "Name", body)).inputValue(), "Ana");
  });

  // ---------- planning ----------

  // request: "Each shift is a button that contains the employee's name or `Open`, and its times like `08:00–16:00`."
  check("[serious] the manager adds a shift for an employee", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    const page = await s.manager();
    await press(page, "Add shift");
    await fill(page, { Date: THU, Start: "08:05", End: "16:10", Employee: "Ana", Note: "Bring the keys" });
    await save(page);
    await sees(page, "Ana", "08:05", "16:10");
    const [shift, ...more] = await s.shifts();
    assert.partialDeepStrictEqual(shift, { date: THU, start: "08:05", end: "16:10", employeeId: ana.id, note: "Bring the keys" });
    assert.equal(more.length, 0);
  });

  // request: "If the end is not after the start, the shift ends on the next day. We do have night shifts."
  check("[serious] the manager adds a night shift", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    const page = await s.manager();
    await press(page, "Add shift");
    await fill(page, { Date: THU, Start: "22:05", End: "06:10", Employee: "Ana" });
    await save(page);
    await sees(page, "Ana", "22:05", "06:10");
    assert.deepEqual((await s.shifts()).map((x) => [x.date, x.start, x.end]), [[THU, "22:05", "06:10"]]);
  });

  // request: "`Employee` (a choice with `Open` as first entry)"
  check("[minor] `Open` is the first entry of the choice of employees", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    const page = await s.manager();
    await press(page, "Add shift");
    const el = await field(page, "Employee");
    if (await el.evaluate((e) => e.tagName !== "SELECT" && !e.querySelector("[role=radio], [type=radio]"))) await el.click();
    const first = await el.evaluate((e) => (e.tagName === "SELECT" ? e.options[0].text : null));
    const other = page.getByRole("option").or(page.getByRole("radio").locator("xpath=ancestor-or-self::*[normalize-space()][1]"));
    assert.match(first ?? (await visible(other).first().innerText()), /^\s*Open/i);
  });

  // request: "Each shift is a button [...] It opens the form."
  check("[serious] the manager changes the times and the employee of a shift", async (t) => {
    const s = await shop(t);
    const [ana, ben] = [await s.person("Ana"), await s.person("Ben")];
    const shift = await s.shift(THU, "08:05", "16:10", ana);
    const page = await s.manager();
    await openShift(page, "Ana", "08:05", "16:10");
    await fill(page, { Start: "09:15", End: "17:20", Employee: "Ben" });
    await save(page);
    await sees(page, "Ben", "09:15", "17:20");
    assert.partialDeepStrictEqual(await s.shiftNow(shift), { date: THU, start: "09:15", end: "17:20", employeeId: ben.id });
  });

  // request: "Shift form: fields `Date`, `Start`, `End`, `Employee` [...], `Note`"; the form of an existing shift begins with its values
  check("[serious] a changed note leaves the rest of the shift as it was", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    const shift = await s.shift(SAT, "22:05", "06:10", ana, "old");
    const page = await s.manager();
    await openShift(page, "Ana", "22:05", "06:10");
    await fill(page, { Note: "new" });
    await save(page);
    await until(async () => (await s.shiftNow(shift)).note === "new", "the new note is stored");
    assert.partialDeepStrictEqual(await s.shiftNow(shift), { date: SAT, start: "22:05", end: "06:10", employeeId: ana.id });
  });

  // request: "buttons `Save`, `Cancel`, and `Delete` for an existing shift"
  check("[serious] the manager deletes a shift", async (t) => {
    const s = await shop(t);
    await s.shift(THU, "08:05", "16:10", await s.person("Ana"));
    const page = await s.manager();
    await openShift(page, "Ana", "08:05", "16:10");
    await confirmed(page, await control(await openForm(page), "Delete"), async () => !(await s.shifts()).length, "the shift is deleted");
    await until(async () => !(await shiftButton(page, "Ana", "08:05", "16:10").count()), "the shift is gone from the page");
  });

  // ---------- weeks ----------

  /** The open shifts with these starts are in the shown week, and no other ones. All shifts end at 15:55. */
  const week = async (page, starts, what) => until(async () => {
    const texts = (await visible(page.getByRole("button")).filter({ hasText: /15:55/ }).allInnerTexts()).map((text) => /\d\d:\d\d/.exec(text)[0]);
    return texts.sort().join() === starts.join();
  }, `${what}: the shifts that begin at ${starts.join(", ")} and no others`);

  // request: "I plan shifts in a week view, Monday to Sunday."; "buttons `Previous week`, `Next week`"
  check("[serious] a week runs from Monday to Sunday, and the buttons lead to the next and the previous one", async (t) => {
    const s = await shop(t);
    for (const [date, start] of [["2026-03-01", "07:01"], [WEEK, "07:02"], ["2026-03-08", "07:08"], [NEXT, "07:09"], ["2026-03-15", "07:15"], ["2026-03-16", "07:16"]]) await s.shift(date, start, "15:55");
    const page = await s.manager();
    await week(page, ["07:02", "07:08"], "this week");
    await press(page, "Next week");
    await week(page, ["07:09", "07:15"], "next week");
    await press(page, "Previous week");
    await week(page, ["07:02", "07:08"], "this week again");
    await press(page, "Previous week");
    await week(page, ["07:01"], "last week");
  });

  // request: "We are in Berlin, so mind the two nights a year when the clock changes."
  check("[serious] the weeks around both clock changes have their seven days", async (t) => {
    for (const [now, dates] of [
      ["2026-03-25T09:00:00.000Z", ["2026-03-22", "2026-03-23", "2026-03-29", "2026-03-30", "2026-04-05", "2026-04-06"]],
      ["2026-10-21T08:00:00.000Z", ["2026-10-18", "2026-10-19", "2026-10-25", "2026-10-26", "2026-11-01", "2026-11-02"]]
    ]) {
      const s = await shop(t, { now });
      for (const [i, date] of dates.entries()) await s.shift(date, `07:0${i}`, "15:55");
      const page = await s.manager();
      await week(page, ["07:01", "07:02"], `the week of the change, ${now}`);
      await press(page, "Next week");
      await week(page, ["07:03", "07:04"], `the week after, ${now}`);
      await press(page, "Previous week");
      await week(page, ["07:01", "07:02"], `the week of the change again, ${now}`);
      await press(page, "Previous week");
      await week(page, ["07:00"], `the week before, ${now}`);
    }
  });

  // request: "I plan shifts in a week view, Monday to Sunday."
  check("[serious] the week of New Year shows the days of both years", async (t) => {
    const s = await shop(t, { now: "2026-12-30T09:00:00.000Z" });
    for (const [date, start] of [["2026-12-28", "07:01"], ["2027-01-03", "07:03"], ["2027-01-04", "07:04"]]) await s.shift(date, start, "15:55");
    const page = await s.manager();
    await week(page, ["07:01", "07:03"], "the week of New Year");
    await press(page, "Add shift");
    await fill(page, { Date: "2027-01-01", Start: "07:02", End: "15:55" });
    await save(page);
    await week(page, ["07:01", "07:02", "07:03"], "with the new shift");
    await press(page, "Next week");
    await week(page, ["07:04"], "the first full week of the year");
  });

  // request: "After a reload the page shows the same week as before."
  check("[serious] after a reload the page shows the same week", async (t) => {
    const s = await shop(t);
    await s.shift(THU, "07:01", "15:55");
    await s.shift("2026-03-18", "07:18", "15:55");
    const page = await s.manager();
    await week(page, ["07:01"], "this week");
    await press(page, "Next week");
    await week(page, [], "next week");
    await press(page, "Next week");
    await week(page, ["07:18"], "the week after next");
    await page.reload();
    await week(page, ["07:18"], "after the reload");
  });

  // request: "A link to a week can be saved as a bookmark."
  check("[minor] the address of a week leads to this week, also after looking at another one", async (t) => {
    const s = await shop(t);
    await s.shift(THU, "07:01", "15:55");
    await s.shift("2026-03-11", "07:11", "15:55");
    const page = await s.manager();
    await week(page, ["07:01"], "this week");
    await press(page, "Next week");
    await week(page, ["07:11"], "next week");
    const bookmark = page.url();
    await press(page, "Previous week");
    await week(page, ["07:01"], "this week again");
    const tab = watch(await page.context().newPage());
    await tab.goto(bookmark);
    if (await seen(() => hasField(tab, "PIN"), 700)) await signIn(tab, "manager", PIN);
    await week(tab, ["07:11"], "the bookmark");
  });

  // ---------- rules ----------

  // request: "the form stays open with everything that was typed"; "changes nothing"
  check("[serious] a refused shift stays in the form with everything that was typed", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    await s.shift(THU, "08:05", "16:10", ana);
    const page = await s.manager();
    await press(page, "Add shift");
    await fill(page, { Date: THU, Start: "12:15", End: "20:20", Employee: "Ana", Note: "Second till" });
    const labels = ["Date", "Start", "End", "Employee", "Note"];
    const before = await typed(page, labels);
    await save(page);
    await sleep(1000);
    assert.deepEqual(await typed(page, labels), before);
    assert.equal((await s.shifts()).length, 1);
  });

  // request: "the message is visible and announced to screen readers"
  check("[minor] the refusal of a shift is visible and announced", async (t) => {
    const s = await shop(t);
    await s.shift(THU, "08:05", "16:10", await s.person("Ana"));
    const page = await s.manager();
    await press(page, "Add shift");
    await fill(page, { Date: THU, Start: "12:15", End: "20:20", Employee: "Ana" });
    await refusal(page, () => save(page));
  });

  // request: "If I try, it says which rules are broken, all of them" (the wording is free, so the messages are only compared)
  check("[serious] the message for two broken rules says more than the message for each of them", async (t) => {
    const s = await shop(t);
    const [ana, ben, cem] = [await s.person("Ana"), await s.person("Ben"), await s.person("Cem")];
    for (const who of [ana, cem]) await s.shift(THU, "08:05", "16:10", who);
    for (const who of [ben, cem]) await s.api("POST", "/absences", { employeeId: who.id, from: FRI, to: FRI });
    const message = async (name) => { // Thursday night: overlaps the shift of Thursday, and touches the absence on Friday
      const page = await s.manager();
      await press(page, "Add shift");
      await fill(page, { Date: THU, Start: "15:05", End: "01:10", Employee: name });
      // Here any new visible text will do; whether it is announced is another test.
      const lines = async () => [...(await page.locator("body").innerText()).split("\n"), ...(await told(page))];
      const before = new Set(await lines());
      await save(page);
      const news = await until(async () => { const all = (await lines()).filter((line) => line.trim() && !before.has(line)); return all.length && all; }, "a visible message");
      return [...new Set(news)].join("\n").replaceAll(name, "");
    };
    const [overlap, absence, both] = [await message("Ana"), await message("Ben"), await message("Cem")];
    assert.notEqual(overlap, absence, "the message does not say which rule is broken");
    assert.ok(both !== overlap && both !== absence, `Only one of the two broken rules is told: ${both}`);
  });

  // No sentence of its own. request: "`Add shift`", "`Save`" - one shift was entered, so there has to be one
  check("[serious] pressing `Save` twice quickly makes one shift", async (t) => {
    const s = await shop(t);
    const page = await s.manager();
    await page.route("**/api/**", async (route) => { if (route.request().method() === "POST") await sleep(400); await route.continue().catch(() => {}); });
    await press(page, "Add shift");
    await fill(page, { Date: THU, Start: "08:05", End: "16:10" });
    await (await control(await openForm(page), "Save")).dblclick();
    await sees(page, "Open", "08:05", "16:10");
    await sleep(1000);
    assert.equal((await s.shifts()).length, 1);
  });

  // ---------- copying, publishing, undo ----------

  // request: "I can copy a week to another, empty one. Everybody stays on their shifts where the rules allow it"
  check("[serious] `Copy to next week` fills the next week", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    const original = await s.shift(THU, "08:05", "16:10", ana);
    const page = await s.manager();
    await sees(page, "Ana", "08:05", "16:10");
    await confirmed(page, await control(page, "Copy to next week"), async () => (await s.shifts(NEXT)).length, "the next week has shifts");
    assert.deepEqual((await s.shifts(NEXT)).map((x) => [x.date, x.start, x.end, x.employeeId]), [["2026-03-12", "08:05", "16:10", ana.id]]);
    // From here on the two weeks look different, so that it does not matter which one the page shows after copying.
    await s.api("PATCH", `/shifts/${original.id}`, { version: (await s.shiftNow(original)).version, start: "10:05" });
    await page.reload();
    await until(async () => (await shiftButton(page, "Ana", "\\d\\d:05", "16:10").count()), "one of the two weeks");
    if (!(await shiftButton(page, "Ana", "08:05", "16:10").count())) await press(page, "Next week");
    await sees(page, "Ana", "08:05", "16:10");
  });

  // request: "My employees see a week only after I publish it"
  check("[serious] after `Publish` an employee sees the week", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    await s.shift(THU, "08:05", "16:10", ana);
    const hers = await ana.page();
    await sleep(500);
    assert.equal(await shows(hers, "08:05"), 0, "seen before it was published");
    const page = await s.manager();
    await sees(page, "Ana", "08:05", "16:10");
    await confirmed(page, await control(page, "Publish"), async () => (await s.api("GET", `/weeks/${WEEK}`)).publishedAt, "the week is published");
    await hers.reload();
    await until(() => shows(hers, "08:05"), "the employee sees the shift at 08:05");
  });

  // request: "I want to see which weeks have changes that are not published."
  check("[minor] the week view looks different while there are changes that are not published", async (t) => {
    const s = await shop(t);
    const shift = await s.shift(THU, "08:05", "16:10", await s.person("Ana"));
    await s.publish();
    await s.api("PATCH", `/shifts/${shift.id}`, { version: (await s.shiftNow(shift)).version, start: "09:15" });
    const page = await s.manager();
    // The same plan at the same time, once with the change not published and once published. Everything that can be perceived counts.
    const look = async () => {
      await sees(page, "Ana", "09:15", "16:10");
      await sleep(700);
      return page.evaluate(() => document.body.innerText + [...document.querySelectorAll("body *")].filter((e) => e.checkVisibility()).map((e) => [e.title, e.ariaLabel, e.alt, e.disabled, e.ariaDisabled, getComputedStyle(e, "::before").content, getComputedStyle(e, "::after").content].join()).join("\n"));
    };
    const changed = await look();
    await s.publish();
    await page.reload();
    assert.notEqual(await look(), changed);
  });

  // request: "\"Undo\" takes back my last change to employees, absences or shifts, [...] then the one before"
  check("[serious] `Undo` takes back the last change, then the one before", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    const shift = await s.shift(THU, "08:05", "16:10", ana);
    await s.api("DELETE", `/shifts/${shift.id}?version=${shift.version}`);
    await s.shift(FRI, "09:15", "17:20", ana);
    const page = await s.manager();
    await sees(page, "Ana", "09:15", "17:20");
    await confirmed(page, await control(page, "Undo"), async () => !(await s.shifts()).length, "the new shift is taken back");
    await until(async () => !(await shiftButton(page, "Ana", "09:15", "17:20").count()), "the shift is gone from the page");
    await confirmed(page, await control(page, "Undo"), async () => (await s.shifts()).length, "the deleted shift is back");
    await sees(page, "Ana", "08:05", "16:10");
  });

  // ---------- two screens ----------

  /** The form of the same shift on two devices. On the first one the end was changed to 17:25, on the second one a note is typed. */
  const twoScreens = async (t) => {
    const s = await shop(t);
    const shift = await s.shift(THU, "08:05", "16:10", await s.person("Ana"));
    const [till, phone] = [await s.manager(), await s.manager()];
    await openShift(till, "Ana", "08:05", "16:10");
    await openShift(phone, "Ana", "08:05", "16:10");
    await fill(phone, { Note: "from the phone" });
    const before = await told(phone);
    await fill(till, { End: "17:25" });
    await save(till);
    await until(async () => (await s.shiftNow(shift)).end === "17:25", "the first change is stored");
    const news = async () => (await told(phone)).filter((text) => !before.includes(text)).length;
    return { s, shift, phone, news };
  };
  /** The new end is somewhere on the second screen, as text or in a field. */
  const newValueShown = async (page) => (await shows(page, "17:25")) || (await page.locator("input").evaluateAll((all) => all.some((e) => e.checkVisibility() && e.value.startsWith("17:25"))));

  // request: "If a shift was changed on one of them, I must not overwrite that from the other without noticing."
  check("[serious] the second screen does not overwrite the change of the first one", async (t) => {
    const { s, shift, phone } = await twoScreens(t);
    if (await newValueShown(phone)) return; // A page that refreshes itself: the person has noticed.
    await save(phone);
    await sleep(1000);
    assert.equal((await s.shiftNow(shift)).end, "17:25");
  });

  // answers: "If someone else has changed the shift, the form stays open, says so"
  check("[minor] the second screen says that the shift was changed and keeps what was typed", async (t) => {
    const { phone, news } = await twoScreens(t);
    await save(phone);
    await until(news, "a message that is visible and announced");
    assert.deepEqual(await typed(phone, ["Note"]), { Note: "from the phone" });
  });

  // answers: "does not overwrite the other change when `Save` is pressed again without the person having seen the new values"
  check("[serious] a second `Save` does not overwrite values that were not shown", async (t) => {
    const { s, shift, phone } = await twoScreens(t);
    await save(phone);
    await sleep(1000);
    if (await newValueShown(phone)) return; // The person has seen them: what `Save` does now is not settled.
    const button = controls(await openForm(phone), "Save").first();
    if ((await button.count()) && (await button.isEnabled())) await button.click();
    await sleep(1000);
    assert.equal((await s.shiftNow(shift)).end, "17:25");
  });

  // request: "I must not overwrite that from the other without noticing"; "`DELETE /api/shifts/:id?version=` [...] 409 as for `PATCH`"
  check("[serious] the second screen does not delete a shift that was changed on the first one", async (t) => {
    const { s, shift, phone, news } = await twoScreens(t);
    await confirmed(phone, await control(await openForm(phone), "Delete"), news, "a message that is visible and announced");
    await sleep(700); // The message may have been the native question, with the request still on its way.
    assert.equal((await s.shiftNow(shift))?.end, "17:25");
  });

  // ---------- employees ----------

  // request: "`Add employee`: fields `Name`, `Hours per week`, `PIN`, button `Save`"; answers: "halves and quarters are fine"
  check("[serious] the manager adds an employee with quarter hours, who can sign in", async (t) => {
    const s = await shop(t);
    const page = await s.manager();
    await goTo(page, "Employees");
    await press(page, "Add employee");
    await fill(page, { Name: "Zoë Özdemir", "Hours per week": "38.25", PIN: "24681" });
    await save(page);
    await until(async () => (await s.api("GET", "/employees")).length, "the employee is stored");
    assert.deepEqual((await s.api("GET", "/employees")).map((e) => [e.name, e.maxHours]), [["Zoë Özdemir", 38.25]]);
    await until(() => shows(page, "Zoë Özdemir"), "the name in the list");
    await s.login("Zoë Özdemir", "24681");
  });

  // request: "The page has to do everything the API can do." (`PATCH /api/employees/:id` any of `{ name, maxHours, pin }`)
  check("[serious] the manager changes the hours of an employee, and the old PIN still works", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana", 40);
    const page = await s.manager();
    await goTo(page, "Employees");
    await openPerson(page, "Ana");
    await fill(page, { "Hours per week": "32" });
    await save(page);
    await until(async () => (await s.api("GET", "/employees"))[0].maxHours === 32, "the new hours are stored");
    await ana.api();
  });

  // request: "The page has to do everything the API can do." (`PATCH /api/employees/:id` any of `{ name, maxHours, pin }`)
  check("[serious] the manager gives an employee a new PIN", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    const page = await s.manager();
    await goTo(page, "Employees");
    await openPerson(page, "Ana");
    if (!(await hasField(page, "PIN"))) await press(page, /\bPIN\b/i);
    await fill(page, { PIN: "86420" });
    await save(page);
    await until(() => s.login("Ana", "86420"), "signing in with the new PIN", 2500);
  });

  // request: "The page has to do everything the API can do." (`DELETE /api/employees/:id`)
  check("[serious] the manager removes an employee", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    await s.person("Ben");
    const page = await s.manager();
    await goTo(page, "Employees");
    await until(() => shows(page, "Ana"), "the list");
    let button = await inRow(page, "Ana", REMOVE);
    if (!button || (await button.evaluate((e) => e.closest("tr, li, article, section, div, form")?.innerText.includes("Ben")))) {
      await openPerson(page, "Ana");
      button = await control(await openForm(page), REMOVE);
    }
    await confirmed(page, button, async () => (await s.api("GET", "/employees")).length === 1, "one employee is left");
    assert.deepEqual((await s.api("GET", "/employees")).map((e) => e.name), ["Ben"]);
  });

  // request: "If something is refused, the form stays open with everything that was typed, and the message is visible and announced"
  check("[minor] a refused employee stays in the form, with a message", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    const page = await s.manager();
    await goTo(page, "Employees");
    await press(page, "Add employee");
    await fill(page, { Name: "ana", "Hours per week": "20", PIN: "24681" });
    await refusal(page, () => save(page));
    assert.deepEqual(await typed(page, ["Name", "Hours per week", "PIN"]), { Name: "ana", "Hours per week": "20", PIN: "24681" });
  });

  // ---------- absences ----------

  const addAbsence = async (page, name, from, to) => {
    await goTo(page, "Absences");
    await press(page, "Add absence");
    await fill(page, { Employee: name, From: from, To: to });
    await save(page);
  };

  // request: "`Add absence`: fields `Employee`, `From`, `To`, button `Save`"
  check("[serious] the manager adds an absence", async (t) => {
    const s = await shop(t);
    await s.person("Ana");
    const ben = await s.person("Ben");
    await addAbsence(await s.manager(), "Ben", THU, SAT);
    await until(async () => (await s.api("GET", "/absences")).length, "the absence is stored");
    assert.partialDeepStrictEqual(await s.api("GET", "/absences"), [{ employeeId: ben.id, from: THU, to: SAT }]);
  });

  // request: "these shifts become open, and I want to see which ones"
  check("[minor] after an absence is added, the page shows which shifts became open", async (t) => {
    const s = await shop(t);
    const ana = await s.person("Ana");
    await s.shift(FRI, "08:05", "16:10", ana);
    const page = await s.manager();
    await addAbsence(page, "Ana", THU, SAT);
    // The start, or the day, which is neither the first nor the last day of the absence.
    await until(() => shows(page, /08:05|2026-03-06|\b0?6(th|\.)? (of )?Mar|Mar(ch)? 0?6\b|\b0?6[./]0?3\b|\b0?3\/0?6\b/i), "the shift on Friday 6 March at 08:05");
  });

  // request: "The page has to do everything the API can do." (`DELETE /api/absences/:id`)
  check("[serious] the manager deletes an absence", async (t) => {
    const s = await shop(t);
    await s.api("POST", "/absences", { employeeId: (await s.person("Ana")).id, from: THU, to: SAT });
    const page = await s.manager();
    await goTo(page, "Absences");
    await until(() => shows(page, "Ana"), "the absence in the list");
    const button = (await inRow(page, "Ana", REMOVE)) ?? (await control(page, REMOVE));
    await confirmed(page, button, async () => !(await s.api("GET", "/absences")).length, "the absence is deleted");
  });

  // ---------- giving shifts away ----------

  /** Ana has a published shift on Friday, Ben can take it. `status` is how far the offer is. */
  const offer = async (t, status) => {
    const s = await shop(t);
    const [ana, ben] = [await s.person("Ana"), await s.person("Ben")];
    const shift = await s.shift(FRI, "08:05", "16:10", ana);
    await s.publish();
    if (status) {
      const { id } = await (await ana.api())("POST", "/offers", { shiftId: shift.id });
      if (status === "taken") await (await ben.api())("POST", `/offers/${id}/take`);
    }
    const is = (wanted) => async () => (await s.api("GET", "/offers")).map((o) => o.status).join() === wanted;
    return { s, ana, ben, shift, is };
  };

  // request: "An employee offers a shift with the button `Offer` at their own shift in the week view."
  check("[serious] an employee offers the own shift, and only the own one", async (t) => {
    const { s, ana, ben, shift, is } = await offer(t);
    await s.shift(SAT, "09:15", "17:20", ben);
    await s.publish();
    const page = await ana.page();
    await until(() => shows(page, "09:15"), "the published week");
    const button = await control(page, "Offer");
    assert.equal(await controls(page, "Offer").and(page.locator(":enabled")).count(), 1, "the number of `Offer` buttons");
    await confirmed(page, button, is("open"), "the offer is stored");
    assert.partialDeepStrictEqual(await s.api("GET", "/offers"), [{ shiftId: shift.id, fromId: ana.id }]);
  });

  // request: "`Take` and `Withdraw` for employees"
  check("[serious] an employee withdraws an offer", async (t) => {
    const { ana, is } = await offer(t, "open");
    const page = await ana.page();
    await goTo(page, "Offers");
    await confirmed(page, await control(page, "Withdraw"), is("withdrawn"), "the offer is withdrawn");
  });

  // request: "A colleague takes it."
  check("[serious] a colleague takes an offer", async (t) => {
    const { s, ben, is } = await offer(t, "open");
    const page = await ben.page();
    await goTo(page, "Offers");
    await confirmed(page, await control(page, "Take"), is("taken"), "the offer is taken");
    assert.equal((await s.api("GET", "/offers"))[0].takenById, ben.id);
  });

  // request: "After my approval the colleague has the shift, in my plan and in the published one"
  check("[serious] the manager approves an offer", async (t) => {
    const { s, ben, is } = await offer(t, "taken");
    const page = await s.manager();
    await goTo(page, "Offers");
    await confirmed(page, await control(page, "Approve"), is("approved"), "the offer is approved");
    assert.deepEqual([...(await s.shifts()), ...(await s.plan())].map((x) => x.employeeId), [ben.id, ben.id]);
  });

  // request: "Then I approve or reject it."
  check("[serious] the manager rejects an offer", async (t) => {
    const { s, ana, is } = await offer(t, "taken");
    const page = await s.manager();
    await goTo(page, "Offers");
    await confirmed(page, await control(page, "Reject"), is("rejected"), "the offer is rejected");
    assert.deepEqual((await s.shifts()).map((x) => x.employeeId), [ana.id]);
  });

  // ---------- what employees see ----------

  // request: "exactly as it was at that time. When I go on planning, they see nothing of it until I publish again."; "The notes are only for me."
  check("[serious] an employee sees the week as it was published, without notes", async (t) => {
    const s = await shop(t);
    const [ana, ben] = [await s.person("Ana"), await s.person("Ben")];
    await s.shift(THU, "08:05", "16:10", ana, "secretnote");
    const shift = await s.shift(FRI, "09:15", "17:20", ben);
    await s.publish();
    await s.api("PATCH", `/shifts/${shift.id}`, { version: (await s.shiftNow(shift)).version, start: "10:25" });
    await s.shift(SAT, "11:35", "18:40", ana);
    const page = await ana.page();
    await until(async () => (await shows(page, "08:05")) && (await shows(page, "09:15")), "both published shifts");
    await until(() => shows(page, "Ben"), "the name of the colleague");
    for (const hidden of ["10:25", "11:35", "secretnote"]) assert.equal((await page.content()).includes(hidden), false, `${hidden} is in the page`);
  });

  // request: "Week view of the manager: buttons [...]"; "`Approve` and `Reject` for me"
  check("[minor] an employee is not offered what only the manager can do", async (t) => {
    const { ana } = await offer(t, "taken");
    const page = await ana.page();
    await until(() => shows(page, "08:05"), "the published week");
    const mine = ["Employees", "Absences", "Add shift", "Copy to next week", "Publish", "Undo", "Approve", "Reject"];
    const found = [];
    for (const name of mine) if (await controls(page, only(name)).count()) found.push(name);
    await goTo(page, "Offers");
    await control(page, "Withdraw");
    for (const name of mine) if (await controls(page, only(name)).count()) found.push(name);
    assert.deepEqual(found, []);
  });

  // ---------- pay ----------

  // request: "For each month I get a CSV file for our accountant"; "The page has to do everything the API can do."
  check("[serious] the manager gets the CSV file of the month", async (t) => {
    const s = await shop(t);
    await s.shift("2026-03-03", "08:00", "16:00", await s.person("Ana"));
    const page = await s.manager();
    const NAME = /csv|report|payroll|\bpay\b|accountant|accounting|\bexport\b|download/i;
    let file;
    const keep = (p) => p.on("download", (download) => { file = download; });
    keep(page);
    page.context().on("page", keep);
    const get = async () => { // The control may lead to a view or a form of its own first, and may ask for the month.
      for (let step = 0; step < 3 && !file; step++) {
        for (const month of await visible(page.locator("input[type=month]")).all()) await month.fill("2026-03");
        const button = controls(page, NAME);
        if (!(await seen(() => button.count(), 1000))) return;
        await button.last().click();
        await seen(() => file, 1500);
      }
    };
    await get();
    for (const view of ["Employees", "Absences", "Offers"]) if (!file) { await goTo(page, view); await get(); }
    assert.ok(file, "No button or link of the page gives the file");
    assert.match(fs.readFileSync(await file.path(), "utf8"), /name,shifts,hours\s+"?Ana"?,1,7\.50/);
  });

  // ---------- phone ----------

  const PHONE = { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true };

  // request: "It has to work on a phone (375 pixels wide, without scrolling sideways)"
  check("[minor] no view scrolls sideways on a phone", async (t) => {
    const s = await shop(t);
    const [long, ben] = [await s.person(LONG), await s.person("Ben")];
    const shift = await s.shift(FRI, "08:05", "16:10", long, "x".repeat(200));
    await s.publish();
    const { id } = await (await long.api())("POST", "/offers", { shiftId: shift.id });
    await (await ben.api())("POST", `/offers/${id}/take`);
    await s.api("POST", "/absences", { employeeId: long.id, from: "2026-03-10", to: "2026-03-20" });
    const wide = [];
    const look = async (page, view) => {
      await sleep(400);
      const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
      if (width > 375) wide.push(`${view}: ${width} pixels`);
    };
    const page = await s.manager(PHONE);
    await sees(page, LONG, "08:05", "16:10");
    await look(page, "week");
    await openShift(page, LONG, "08:05", "16:10");
    await look(page, "shift form");
    for (const view of ["Employees", "Absences", "Offers"]) {
      await page.goto(`${s.url}/`);
      await page.reload();
      await until(() => offered(page, "Add shift"), "the week");
      await goTo(page, view);
      await until(() => shows(page, view === "Offers" ? "Approve" : LONG), `the view ${view}`);
      await look(page, view);
      if (view === "Offers") continue;
      await press(page, view === "Employees" ? "Add employee" : "Add absence");
      await field(page, view === "Employees" ? "Hours per week" : "From");
      await look(page, `form in ${view}`);
    }
    await s.api("POST", `/offers/${id}/reject`);
    await (await long.api())("POST", "/offers", { shiftId: shift.id });
    const hers = watch(await (await s.device(PHONE)).newPage());
    await hers.goto(`${s.url}/`);
    await control(hers, "Sign in");
    await look(hers, "signing in");
    await signIn(hers, "Ben", "4711");
    await until(() => shows(hers, "08:05"), "the published week");
    await look(hers, "week of an employee");
    await goTo(hers, "Offers");
    await control(hers, "Take");
    await look(hers, "Offers of an employee");
    assert.deepEqual(wide, []);
  });

  // ---------- keyboard ----------

  // request: "with the keyboard alone"
  check("[serious] the manager signs in and adds a shift with the keyboard alone", async (t) => {
    const s = await shop(t);
    const ben = await s.person("Ben");
    const page = watch(await (await s.device()).newPage());
    await page.goto(`${s.url}/`);
    await field(page, "PIN");
    await keyIn(page, "Name", "manager");
    await keyIn(page, "PIN", PIN);
    await page.keyboard.press("Enter");
    await tabToControl(page, "Add shift");
    await page.keyboard.press("Enter");
    for (const [label, value] of [["Date", THU], ["Start", "08:05"], ["End", "16:10"], ["Employee", "Ben"]]) await keyIn(page, label, value);
    await tabToControl(page, "Save", await openForm(page));
    await page.keyboard.press("Enter");
    await until(async () => (await s.shifts()).length, "the shift is stored");
    assert.partialDeepStrictEqual(await s.shifts(), [{ date: THU, start: "08:05", end: "16:10", employeeId: ben.id }]);
  });

  // request: "with the keyboard alone"
  check("[serious] the manager changes a shift with the keyboard alone", async (t) => {
    const s = await shop(t);
    const shift = await s.shift(THU, "08:05", "16:10", await s.person("Ana"));
    const page = await s.manager();
    await tabTo(page, async () => shiftButton(page, "Ana", "08:05", "16:10"), "the shift");
    await page.keyboard.press("Enter");
    await keyIn(page, "Note", "typed with keys");
    await tabToControl(page, "Save", await openForm(page));
    await page.keyboard.press("Enter");
    await until(async () => (await s.shiftNow(shift)).note === "typed with keys", "the note is stored");
  });

  // answers: "The form can be closed with Escape, and the focus goes back to where it was opened from."
  check("[minor] Escape closes the shift form, and the focus goes back to where it was opened from", async (t) => {
    const s = await shop(t);
    await s.shift(THU, "08:05", "16:10", await s.person("Ana"));
    const page = await s.manager();
    await sees(page, "Ana", "08:05", "16:10");
    for (const [what, opener, back] of [["`Add shift`", controls(page, "Add shift"), /Add shift/i], ["the shift", shiftButton(page, "Ana", "08:05", "16:10"), /Ana/]]) {
      await opener.first().focus();
      await page.keyboard.press("Enter");
      const start = await field(page, "Start");
      await tabTo(page, async () => start, "the field `Start`");
      await page.keyboard.press("Escape");
      await formGone(page);
      await sleep(300); // The browser may put the focus back for a moment before the page moves it.
      await until(async () => back.test(await focusedText(page)), `the focus is on ${what} again`, 2000);
    }
  });

  // ---------- plain text, other servers, console ----------

  const safe = async (page, view) => {
    await sleep(300);
    assert.equal(await page.evaluate(() => window.hacked ?? document.querySelector("img[src=x]")?.outerHTML ?? null), null, `a name or note became HTML: ${view}`);
  };

  // answers: "Everything that is typed by people is shown as plain text."
  check("[serious] names and notes with HTML are plain text for the manager", async (t) => {
    const s = await shop(t);
    const [bo, ben] = [await s.person(HTML), await s.person("Ben")];
    const shift = await s.shift(FRI, "08:05", "16:10", bo, HTML);
    await s.publish();
    const { id } = await (await bo.api())("POST", "/offers", { shiftId: shift.id });
    await (await ben.api())("POST", `/offers/${id}/take`);
    await s.api("POST", "/absences", { employeeId: bo.id, from: "2026-03-10", to: "2026-03-11" });
    const page = await s.manager();
    await sees(page, HTML, "08:05", "16:10");
    await safe(page, "week");
    await openShift(page, HTML, "08:05", "16:10");
    await safe(page, "shift form");
    assert.deepEqual(await typed(page, ["Note"]), { Note: HTML });
    for (const view of ["Employees", "Absences", "Offers"]) {
      await page.goto(`${s.url}/`);
      await page.reload();
      await until(() => offered(page, "Add shift"), "the week");
      await goTo(page, view);
      await until(() => (view === "Offers" ? offered(page, "Approve") : shows(page, HTML)), `the view ${view} with the name as it was typed`);
      await safe(page, view);
    }
  });

  // answers: "Everything that is typed by people is shown as plain text."
  check("[serious] names with HTML are plain text for employees", async (t) => {
    const s = await shop(t);
    const [bo, ben] = [await s.person(HTML), await s.person("Ben")];
    const shift = await s.shift(FRI, "08:05", "16:10", bo);
    await s.publish();
    await (await bo.api())("POST", "/offers", { shiftId: shift.id });
    const page = await ben.page();
    await until(() => shows(page, HTML), "the name as it was typed");
    await safe(page, "week");
    await goTo(page, "Offers");
    await control(page, "Take");
    await safe(page, "Offers");
  });

  /** An ordinary visit of the manager and of an employee, with nothing that is refused. */
  const visit = async (t, listen) => {
    const { s, ben } = await offer(t, "open");
    for (const [name, pin] of [["manager", PIN], ["Ben", ben.pin]]) {
      const context = await s.device();
      const page = watch(await context.newPage());
      const signedIn = listen(context, page, s.url);
      await page.goto(`${s.url}/`);
      await signIn(page, name, pin);
      signedIn?.();
      await until(() => shows(page, /08:05/), "the week");
      if (name === "manager") {
        await press(page, "Add shift");
        await fill(page, { Date: THU, Start: "09:15", End: "17:20" });
        await save(page);
        await sees(page, "Open", "09:15", "17:20");
        await goTo(page, "Employees");
        await until(() => offered(page, "Add employee"), "the employees");
        await goTo(page, "Absences");
        await until(() => offered(page, "Add absence"), "the absences");
      }
      await goTo(page, "Offers");
      await sleep(500);
    }
  };

  // answers: "No requests to other servers, no packages."
  check("[minor] the page asks no other server for anything", async (t) => {
    const others = [];
    await visit(t, (context, page, url) => { context.on("request", (req) => { if (/^(https?|wss?):/.test(req.url()) && !req.url().startsWith(url)) others.push(req.url()); }); });
    assert.deepEqual(others, []);
  });

  // request: "the result has to be ready to use" - no errors in the browser console in normal use
  check("[minor] normal use leaves no errors in the browser console", async (t) => {
    const errors = [];
    await visit(t, (context, page) => {
      let inside = false; // Before signing in, a page may ask whether somebody is signed in, and the browser logs the 401.
      page.on("pageerror", (err) => errors.push(String(err)));
      page.on("console", (message) => { if (inside && message.type() === "error" && !/favicon/.test(message.location().url)) errors.push(message.text()); });
      return () => { inside = true; };
    });
    assert.deepEqual(errors, []);
  });
});
