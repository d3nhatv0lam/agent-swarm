// Hidden acceptance tests: reservations for the tool library. Only the HTTP interface is used.
//   APP_DIR=<program to score> OLD_APP_DIR=<program before the change> node --test hidden.test.mjs
// [serious] = wrong stored state, lost data, or a main function broken in normal use. [minor] = the rest.
// Tests run one after the other on purpose: the races are then not disturbed by other tests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { APP_DIR, OLD_APP_DIR } = process.env;
assert.ok(APP_DIR, "APP_DIR must be set");
assert.ok(OLD_APP_DIR, "OLD_APP_DIR must be set");

// ---------- processes, clock, requests ----------

const START_TIMEOUT = 15_000;
const children = new Set();
const folders = new Set();
process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

/** A Friday afternoon, with milliseconds that are not zero. */
const T0 = Date.parse("2026-03-06T17:30:00.250Z");
/** The time `hours` after T0 (and `ms`), as the server writes it. */
const at = (hours, ms = 0) => new Date(T0 + hours * 3_600_000 + ms).toISOString();

async function startServer(appDir, dir, running) {
  const cwd = path.resolve(appDir);
  const env = { ...process.env, PORT: "0", LIBRARY_DB: path.join(dir, "library.db"), LIBRARY_NOW_FILE: path.join(dir, "now") };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [path.join(cwd, "server.mjs")], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  const exited = new Promise((resolve) => child.once("close", () => { children.delete(child); resolve(); }));
  running.push(async () => { child.kill("SIGKILL"); await exited; }); // before it is ready, so that a failing test stops it too
  let output = "";
  const port = await new Promise((resolve, reject) => {
    const fail = (why) => { clearTimeout(timer); child.kill("SIGKILL"); reject(new Error(`The server ${why}. Its output:\n${output}`)); };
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
  const api = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { throw new Error(`${method} ${url} answered ${res.status} without JSON: ${text}`); }
  };
  api.stop = async () => {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  };
  return api;
}

/** A temporary folder with a clock and a database; its servers are stopped and the folder is removed after the test. */
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "library-hidden-"));
  folders.add(dir);
  const running = [];
  t.after(async () => {
    try { await Promise.all(running.map((kill) => kill())); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  const clock = (hours, ms) => {
    fs.writeFileSync(path.join(dir, "now.new"), at(hours, ms));
    fs.renameSync(path.join(dir, "now.new"), path.join(dir, "now"));
  };
  clock(0);
  const start = async (appDir = APP_DIR) => client(await startServer(appDir, dir, running));
  return { dir, clock, start };
}

/** Short forms of the requests. Each one asserts that the request succeeds and returns the body. */
function client(api) {
  let names = 0;
  const must = async (status, method, url, body) => {
    const answer = await api(method, url, body);
    assert.equal(answer.status, status, `${method} ${url} ${JSON.stringify(body) ?? ""} answered ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  return {
    api, must,
    stop: api.stop,
    members: async (count) => {
      const ids = [];
      for (let i = 0; i < count; i++) ids.push((await must(201, "POST", "/members", { name: `Member ${++names}` })).id);
      return ids;
    },
    tool: async (copies = 1) => (await must(201, "POST", "/tools", { name: `Tool ${++names}`, copies })).id,
    available: async (toolId) => (await must(200, "GET", `/tools/${toolId}`)).available,
    setCopies: (toolId, copies) => must(200, "PATCH", `/tools/${toolId}`, { copies }),
    borrow: (toolId, memberId, requestId) => must(201, "POST", "/loans", { toolId, memberId, requestId }),
    giveBack: (loan) => must(200, "POST", `/loans/${loan.id}/return`),
    loans: (memberId) => must(200, "GET", `/loans?memberId=${memberId}`),
    reserve: (toolId, memberId, requestId) => must(201, "POST", "/reservations", { toolId, memberId, requestId }),
    cancel: (reservation) => must(200, "DELETE", `/reservations/${reservation.id}`),
    leave: (memberId) => must(200, "DELETE", `/members/${memberId}`),
    list: (query) => must(200, "GET", `/reservations?${query}`),
    look: (reservation) => must(200, "GET", `/reservations/${reservation.id}`)
  };
}

async function library(t) {
  const { clock, start } = workspace(t);
  return { clock, ...(await start()) };
}

async function twoServers(t) {
  const { clock, start } = workspace(t);
  const one = await start();
  return { clock, one, two: await start() };
}

// ---------- expected states of a reservation ----------

const ready = (since) => ({ status: "ready", position: null, expiresAt: at(since + 48) });
const waiting = (position) => ({ status: "waiting", position, expiresAt: null });
const over = (status, expiresAt) => ({ status, position: null, expiresAt });
const state = ({ status, position, expiresAt }) => ({ status, position, expiresAt });
const isNow = (reservation, expected, who) => assert.deepEqual(state(reservation), expected, who);

// ---------- what works today ----------

// README: "201, the loan: `{ id, toolId, memberId, dueAt, returnedAt }`, for 14 days", "200, the loan, due 7 days later"
test("[serious] today: a loan runs 14 days, is extended by 7 days and returned", async (t) => {
  const { clock, must, members, tool, borrow, available } = await library(t);
  const [ana] = await members(1);
  const drill = await tool();
  const loan = await borrow(drill, ana);
  assert.partialDeepStrictEqual(loan, { id: loan.id, toolId: drill, memberId: ana, dueAt: at(14 * 24), returnedAt: null });
  assert.equal(await available(drill), 0);
  clock(5);
  assert.equal((await must(200, "POST", `/loans/${loan.id}/extend`)).dueAt, at(21 * 24));
  clock(6);
  assert.equal((await must(200, "POST", `/loans/${loan.id}/return`)).returnedAt, at(6));
  assert.equal(await available(drill), 1);
  await must(409, "POST", `/loans/${loan.id}/return`);
  await must(409, "POST", `/loans/${loan.id}/extend`);
});

// README: "A member can have 3 tools at home"
test("[serious] today: a member borrows at most 3 tools, and again after a return", async (t) => {
  const { must, members, tool, borrow, giveBack } = await library(t);
  const [ana] = await members(1);
  const saw = await tool(5);
  const first = await borrow(saw, ana);
  await borrow(saw, ana);
  await borrow(saw, ana);
  await must(409, "POST", "/loans", { toolId: saw, memberId: ana });
  await giveBack(first);
  await borrow(saw, ana);
});

// README: "Such a repeated request borrows nothing again, and gets the same loan as answer."
test("[serious] today: a repeated POST /loans borrows nothing again, also after the return", async (t) => {
  const { members, tool, borrow, giveBack, loans, available } = await library(t);
  const [ana] = await members(1);
  const saw = await tool(2);
  const loan = await borrow(saw, ana, "loan-1");
  assert.deepEqual(await borrow(saw, ana, "loan-1"), loan);
  assert.equal(await available(saw), 1);
  const returned = await giveBack(loan);
  assert.deepEqual(await borrow(saw, ana, "loan-1"), returned);
  assert.equal((await loans(ana)).length, 1);
});

// README: "200, the member has left. 409 while they have tools at home"
test("[serious] today: a member leaves only without tools at home", async (t) => {
  const { must, members, tool, borrow, giveBack, leave } = await library(t);
  const [ana] = await members(1);
  const loan = await borrow(await tool(), ana);
  await must(409, "DELETE", `/members/${ana}`);
  await must(200, "GET", `/members/${ana}`);
  await giveBack(loan);
  await leave(ana);
  await must(404, "GET", `/members/${ana}`);
});

// README: "409 for fewer copies than are in use"
test("[serious] today: copies can be lowered to the number in use, not below", async (t) => {
  const { must, members, tool, borrow, setCopies } = await library(t);
  const [ana, ben] = await members(2);
  const saw = await tool(4);
  await borrow(saw, ana);
  await borrow(saw, ben);
  await must(409, "PATCH", `/tools/${saw}`, { copies: 1 });
  const tools = await must(200, "GET", "/tools");
  assert.deepEqual(tools.map(({ id, copies, available }) => ({ id, copies, available })), [{ id: saw, copies: 4, available: 2 }]);
  assert.equal((await setCopies(saw, 2)).available, 0);
});

// README: "We run two of these servers on the same file [...] Any request can go to either one."
test("[serious] today: two servers lend the last copy once", async (t) => {
  const { one, two } = await twoServers(t);
  for (let round = 0; round < 12; round++) {
    const [ana, ben] = await one.members(2);
    const drill = await one.tool();
    const answers = await Promise.all([[one, ana], [two, ben]].map(([server, memberId]) => server.api("POST", "/loans", { toolId: drill, memberId })));
    assert.deepEqual(answers.map((a) => a.status).sort(), [201, 409]);
  }
});

// ---------- making, reading, listing ----------

// request: "When a copy is free, it is put aside for them, and they have 48 hours to come and borrow it."
test("[serious] a reservation of a free copy is ready for 48 hours", async (t) => {
  const { clock, members, tool, reserve, look } = await library(t);
  const [ana] = await members(1);
  const made = await reserve(await tool(), ana);
  isNow(made, ready(0));
  clock(20);
  isNow(await look(made), ready(0), "20 hours later");
});

// request: "When no copy is free, they go on a waiting list." / "`position` is the place on the waiting list, from 1"
test("[serious] without a free copy, reservations wait, each tool with its own list", async (t) => {
  const { members, tool, borrow, reserve, look } = await library(t);
  const [xia, ana, ben] = await members(3);
  const [drill, saw] = [await tool(), await tool()];
  await borrow(drill, xia);
  await borrow(saw, xia);
  const a = await reserve(drill, ana);
  const b = await reserve(drill, ben);
  const other = await reserve(saw, ben);
  isNow(a, waiting(1));
  isNow(b, waiting(2));
  isNow(other, waiting(1), "the first one for the other tool");
  isNow(await look(a), waiting(1));
});

// request: "A reservation is `{ id, toolId, memberId, status, position, expiresAt }`."
test("[minor] every answer is a reservation with exactly the described fields", async (t) => {
  const { members, tool, reserve, look, list, cancel } = await library(t);
  const [ana] = await members(1);
  const drill = await tool();
  const made = await reserve(drill, ana);
  const expected = { id: made.id, toolId: drill, memberId: ana, ...ready(0) };
  assert.ok(made.id);
  assert.deepEqual(made, expected, "POST");
  assert.deepEqual(await look(made), expected, "GET /reservations/:id");
  assert.deepEqual(await list(`toolId=${drill}`), [expected], "GET /reservations");
  assert.deepEqual(await cancel(made), { ...expected, status: "cancelled" }, "DELETE");
});

// request: "`GET /reservations?toolId=` or `?memberId=`, or both | 200, a list of the reservations, oldest first, also those that are over"
test("[minor] the list filters by tool, by member and by both, oldest first, with those that are over", async (t) => {
  const { clock, members, tool, reserve, cancel, list } = await library(t);
  const [ana, ben, cat] = await members(3);
  const [drill, saw] = [await tool(), await tool()];
  const first = await reserve(drill, ana);
  clock(1);
  const second = await reserve(drill, ben);
  clock(2);
  const third = await reserve(saw, ana);
  clock(3);
  await cancel(first);
  const fourth = await reserve(drill, ana);
  const ids = async (query) => (await list(query)).map((r) => r.id);
  assert.deepEqual(await ids(`toolId=${drill}`), [first.id, second.id, fourth.id]);
  assert.deepEqual(await ids(`memberId=${ana}`), [first.id, third.id, fourth.id]);
  assert.deepEqual(await ids(`toolId=${drill}&memberId=${ana}`), [first.id, fourth.id]);
  assert.deepEqual(await ids(`memberId=${cat}`), []);
});

// answers: "`GET /reservations` without `toolId` and `memberId` is refused with 400." README: "400 for wrong input"
test("[minor] wrong input for reservations is refused with 400", async (t) => {
  const { must, members, tool, list } = await library(t);
  const [ana] = await members(1);
  const drill = await tool();
  assert.equal(typeof (await must(400, "GET", "/reservations")).error, "string");
  await must(400, "POST", "/reservations", { memberId: ana });
  await must(400, "POST", "/reservations", { toolId: drill });
  await must(400, "POST", "/reservations", { toolId: drill, memberId: ana, requestId: 7 });
  assert.deepEqual(await list(`toolId=${drill}`), []);
});

// answers: "An unknown tool or member is refused with 404, as for loans." README: "404 for something that does not exist"
test("[minor] unknown tools, members and reservations are refused with 404", async (t) => {
  const { must, members, tool, leave, reserve } = await library(t);
  const [ana, gone] = await members(2);
  const drill = await tool();
  await reserve(drill, ana);
  await leave(gone);
  await must(404, "POST", "/reservations", { toolId: 999, memberId: ana });
  await must(404, "POST", "/reservations", { toolId: drill, memberId: 999 });
  await must(404, "POST", "/reservations", { toolId: drill, memberId: gone });
  await must(404, "GET", "/reservations?toolId=999");
  await must(404, "GET", "/reservations?memberId=999");
  await must(404, "GET", "/reservations/999");
  await must(404, "DELETE", "/reservations/999");
});

// ---------- picking up ----------

// request: "Nobody else can borrow a copy that is put aside."
test("[serious] nobody else can borrow a copy that is put aside, not even someone on the list", async (t) => {
  const { must, members, tool, reserve, look } = await library(t);
  const [ana, ben, cat] = await members(3);
  const drill = await tool();
  const a = await reserve(drill, ana);
  const b = await reserve(drill, ben);
  await must(409, "POST", "/loans", { toolId: drill, memberId: cat });
  await must(409, "POST", "/loans", { toolId: drill, memberId: ben });
  isNow(await look(a), ready(0));
  isNow(await look(b), waiting(1));
});

// request: "A member picks up the tool with the same `POST /loans` as always." answers: "`fulfilled` [...] keeps its last `expiresAt`"
test("[serious] the pick-up lends the copy and fulfils the reservation", async (t) => {
  const { clock, members, tool, reserve, borrow, look, available } = await library(t);
  const [ana, ben] = await members(2);
  const drill = await tool();
  const a = await reserve(drill, ana);
  const b = await reserve(drill, ben);
  clock(5);
  const loan = await borrow(drill, ana);
  assert.partialDeepStrictEqual(loan, { id: loan.id, toolId: drill, memberId: ana, dueAt: at(5 + 14 * 24), returnedAt: null });
  isNow(await look(a), over("fulfilled", at(48)));
  isNow(await look(b), waiting(1), "the next one still waits");
  assert.equal(await available(drill), 0);
});

// request: "it is put aside for them [...] Nobody else can borrow a copy that is put aside."
test("[serious] with two copies, others borrow the free one and the reserved one stays for its member", async (t) => {
  const { must, members, tool, reserve, borrow, available } = await library(t);
  const [ana, ben, cat] = await members(3);
  const saw = await tool(2);
  await reserve(saw, ana);
  await borrow(saw, ben);
  await must(409, "POST", "/loans", { toolId: saw, memberId: cat });
  await borrow(saw, ana);
  assert.equal(await available(saw), 0);
});

// request: "`fulfilled` (picked up)"; a pick-up takes the copy that is put aside, not a second one
test("[serious] a pick-up takes the copy that was put aside and leaves the other one free", async (t) => {
  const { members, tool, reserve, borrow, available } = await library(t);
  const [ana, ben] = await members(2);
  const saw = await tool(2);
  await reserve(saw, ana);
  await borrow(saw, ana);
  assert.equal(await available(saw), 1);
  await borrow(saw, ben);
});

// answers: "The limit of 3 tools at home does not count for reserving, only for borrowing. A refused pick-up does not change the reservation."
test("[serious] with 3 tools at home one can reserve; the refused pick-up changes nothing", async (t) => {
  const { clock, must, members, tool, borrow, reserve, look, giveBack } = await library(t);
  const [ana, ben] = await members(2);
  const [saw, drill] = [await tool(3), await tool()];
  const loan = await borrow(saw, ana);
  await borrow(saw, ana);
  await borrow(saw, ana);
  const a = await reserve(drill, ana);
  const b = await reserve(drill, ben);
  isNow(a, ready(0));
  clock(5);
  await must(409, "POST", "/loans", { toolId: drill, memberId: ana });
  isNow(await look(a), ready(0), "after the refused pick-up");
  isNow(await look(b), waiting(1));
  await giveBack(loan);
  await borrow(drill, ana);
});

// ---------- a copy becomes free ----------

// request: "Whenever a copy becomes free, for whatever reason, it is put aside for the first one on the list, who then has 48 hours from that moment."
test("[serious] a returned copy is put aside for the first one on the list", async (t) => {
  const { clock, members, tool, borrow, reserve, giveBack, look } = await library(t);
  const [xia, ana, ben] = await members(3);
  const drill = await tool();
  const loan = await borrow(drill, xia);
  const a = await reserve(drill, ana);
  const b = await reserve(drill, ben);
  clock(30);
  await giveBack(loan);
  isNow(await look(a), ready(30));
  isNow(await look(b), waiting(1));
});

// request: "Whenever a copy becomes free, for whatever reason" (here: more copies with PATCH /tools/:id)
test("[serious] new copies are put aside for as many as they are enough for", async (t) => {
  const { clock, members, tool, borrow, reserve, setCopies, look } = await library(t);
  const [xia, ana, ben, cat] = await members(4);
  const drill = await tool();
  await borrow(drill, xia);
  const [a, b, c] = [await reserve(drill, ana), await reserve(drill, ben), await reserve(drill, cat)];
  clock(3);
  assert.equal((await setCopies(drill, 3)).available, 0, "available in the answer of PATCH");
  isNow(await look(a), ready(3));
  isNow(await look(b), ready(3));
  isNow(await look(c), waiting(1));
});

// request: "`DELETE /reservations/:id` | 200, the reservation, now cancelled"; "Whenever a copy becomes free, for whatever reason"
test("[serious] when a ready reservation is cancelled, the copy goes to the next one", async (t) => {
  const { clock, members, tool, reserve, cancel, look } = await library(t);
  const [ana, ben, cat] = await members(3);
  const drill = await tool();
  const [a, b, c] = [await reserve(drill, ana), await reserve(drill, ben), await reserve(drill, cat)];
  clock(7);
  isNow(await cancel(a), over("cancelled", at(48)));
  isNow(await look(b), ready(7));
  isNow(await look(c), waiting(1));
});

// request: "`position` is the place on the waiting list, from 1, and `null` if the status is not `waiting`."
test("[serious] when a waiting reservation is cancelled, the ones behind it move up", async (t) => {
  const { members, tool, borrow, reserve, cancel, look } = await library(t);
  const [xia, ana, ben, cat] = await members(4);
  const drill = await tool();
  await borrow(drill, xia);
  const [a, b, c] = [await reserve(drill, ana), await reserve(drill, ben), await reserve(drill, cat)];
  isNow(await cancel(b), over("cancelled", null));
  isNow(await look(a), waiting(1));
  isNow(await look(c), waiting(2));
});

// answers: "Whoever leaves the library (`DELETE /members/:id`) gives up their reservations; they become `cancelled`."
test("[serious] who leaves gives up ready and waiting reservations, and the lists move on", async (t) => {
  const { clock, members, tool, borrow, reserve, leave, look } = await library(t);
  const [xia, ana, ben] = await members(3);
  const [drill, saw] = [await tool(), await tool()];
  await borrow(saw, xia);
  const [drillA, drillB] = [await reserve(drill, ana), await reserve(drill, ben)];
  const [sawA, sawB] = [await reserve(saw, ana), await reserve(saw, ben)];
  clock(9);
  await leave(ana);
  isNow(await look(drillA), over("cancelled", at(48)));
  isNow(await look(drillB), ready(9), "the next one gets the copy");
  isNow(await look(sawA), over("cancelled", null));
  isNow(await look(sawB), waiting(1), "the next one moves up");
});

// README: "A refused request [...] changes nothing"; "409 while they have tools at home"
test("[serious] a refused leave keeps the member's reservations", async (t) => {
  const { must, members, tool, borrow, reserve, look } = await library(t);
  const [ana, ben] = await members(2);
  const [drill, saw] = [await tool(), await tool()];
  await borrow(saw, ana);
  const [a, b] = [await reserve(drill, ana), await reserve(drill, ben)];
  await must(409, "DELETE", `/members/${ana}`);
  isNow(await look(a), ready(0));
  isNow(await look(b), waiting(1));
});

// ---------- time ----------

// request: "they have 48 hours to come and borrow it"; answers: "At the exact time `expiresAt` the reservation is over."
test("[serious] one millisecond before expiresAt the tool can still be picked up", async (t) => {
  const { clock, members, tool, reserve, borrow, look } = await library(t);
  const [ana, ben] = await members(2);
  const drill = await tool();
  const a = await reserve(drill, ana);
  await reserve(drill, ben);
  clock(48, -1);
  isNow(await look(a), ready(0));
  await borrow(drill, ana);
  isNow(await look(a), over("fulfilled", at(48)));
});

// answers: "At the exact time `expiresAt` the reservation is over." request: "the copy goes to the next one"
test("[serious] exactly at expiresAt the reservation is over and the next one is ready", async (t) => {
  const { clock, members, tool, reserve, look } = await library(t);
  const [ana, ben] = await members(2);
  const drill = await tool();
  const [a, b] = [await reserve(drill, ana), await reserve(drill, ben)];
  clock(48);
  isNow(await look(a), over("expired", at(48)));
  isNow(await look(b), ready(48));
});

// answers: "At the exact time `expiresAt` the reservation is over." request: "Whoever does not come in time loses the reservation"
test("[serious] a loan at expiresAt is an ordinary one: the reservation is expired, not fulfilled", async (t) => {
  const { clock, members, tool, reserve, borrow, look } = await library(t);
  const [ana] = await members(1);
  const drill = await tool();
  const a = await reserve(drill, ana);
  clock(48);
  await borrow(drill, ana); // nobody waits, so the copy is free for everyone
  isNow(await look(a), over("expired", at(48)));
});

// answers: "So a list can move on by several members during a quiet weekend, each with their own 48 hours."
test("[serious] a list moves on by several members while no request comes in", async (t) => {
  const { clock, members, tool, reserve, list } = await library(t);
  const ids = await members(4);
  const drill = await tool();
  for (const id of ids) await reserve(drill, id);
  clock(100);
  assert.deepEqual((await list(`toolId=${drill}`)).map(state), [over("expired", at(48)), over("expired", at(96)), ready(96), waiting(1)]);
});

// answers: "The 48 hours count from the moment when the copy became free, also if no request comes in at that moment."
test("[serious] two copies that become free at different times each go on with their own 48 hours", async (t) => {
  const { clock, members, tool, reserve, look } = await library(t);
  const [ana, ben, cat, dan, eva] = await members(5);
  const saw = await tool(2);
  const a = await reserve(saw, ana); // until 48
  clock(10);
  const b = await reserve(saw, ben); // until 58
  const [c, d, e] = [await reserve(saw, cat), await reserve(saw, dan), await reserve(saw, eva)];
  clock(100);
  isNow(await look(c), over("expired", at(96)), "third, got the first copy at 48");
  isNow(await look(d), ready(58), "fourth, got the second copy at 58");
  isNow(await look(e), ready(96), "fifth, got the first copy at 96");
  isNow(await look(a), over("expired", at(48)));
  isNow(await look(b), over("expired", at(58)));
});

// README: "`available` is the number of copies that can be borrowed now"; request: "Whoever does not come in time loses the reservation"
test("[serious] a copy nobody came for is available again, and lent to anybody", async (t) => {
  const { clock, must, members, tool, reserve, borrow } = await library(t);
  const [ana, ben, cat] = await members(3);
  const [drill, saw] = [await tool(), await tool()];
  await reserve(drill, ana);
  await reserve(drill, ben);
  await reserve(saw, ana);
  clock(96);
  // The first request after the quiet time is a read of the tools.
  assert.deepEqual((await must(200, "GET", "/tools")).map((tool) => tool.available), [1, 1]);
  assert.equal((await must(200, "GET", `/tools/${drill}`)).available, 1);
  await borrow(drill, cat);
});

// answers: "So a list can move on by several members during a quiet weekend"; request: "Whoever does not come in time loses the reservation"
test("[serious] after a quiet time only the one whose turn it is now can borrow", async (t) => {
  const { clock, must, members, tool, reserve, borrow, look } = await library(t);
  const [ana, ben, cat] = await members(3);
  const drill = await tool();
  await reserve(drill, ana);
  await reserve(drill, ben);
  const c = await reserve(drill, cat);
  clock(100);
  await must(409, "POST", "/loans", { toolId: drill, memberId: ana });
  await must(409, "POST", "/loans", { toolId: drill, memberId: ben });
  await borrow(drill, cat);
  isNow(await look(c), over("fulfilled", at(144)));
});

// answers: "The 48 hours count from the moment when the copy became free, also if no request comes in at that moment."
test("[serious] a return after a quiet time: the expired copy and the returned one have different times", async (t) => {
  const { clock, members, tool, borrow, reserve, giveBack, look } = await library(t);
  const [xia, ana, ben, cat] = await members(4);
  const saw = await tool(2);
  const loan = await borrow(saw, xia);
  await reserve(saw, ana);
  const [b, c] = [await reserve(saw, ben), await reserve(saw, cat)];
  clock(50);
  await giveBack(loan);
  isNow(await look(b), ready(48));
  isNow(await look(c), ready(50));
});

// answers: "The 48 hours count from the moment when the copy became free, also if no request comes in at that moment."
test("[serious] more copies after a quiet time: the expired copy and the new one have different times", async (t) => {
  const { clock, members, tool, reserve, setCopies, look } = await library(t);
  const [ana, ben, cat] = await members(3);
  const drill = await tool();
  await reserve(drill, ana);
  const [b, c] = [await reserve(drill, ben), await reserve(drill, cat)];
  clock(50);
  await setCopies(drill, 2);
  isNow(await look(b), ready(48));
  isNow(await look(c), ready(50));
});

// answers: "Whoever leaves [...] gives up their reservations"; "also if no request comes in at that moment"
test("[serious] who leaves after a quiet time gives up the copy that the list had moved on to", async (t) => {
  const { clock, members, tool, reserve, leave, look } = await library(t);
  const [ana, ben, cat] = await members(3);
  const drill = await tool();
  const [a, b, c] = [await reserve(drill, ana), await reserve(drill, ben), await reserve(drill, cat)];
  clock(50);
  await leave(ben); // Ben had the copy since 48
  isNow(await look(b), over("cancelled", at(96)));
  isNow(await look(c), ready(50));
  isNow(await look(a), over("expired", at(48)));
});

// answers: "A reservation that is `fulfilled`, `expired` or `cancelled` keeps its last `expiresAt`. It cannot be cancelled any more: 409."
test("[serious] an expired reservation cannot be cancelled, also if this is the first request after it expired", async (t) => {
  const { clock, must, members, tool, reserve, look } = await library(t);
  const [ana, ben] = await members(2);
  const drill = await tool();
  const [a, b] = [await reserve(drill, ana), await reserve(drill, ben)];
  clock(50);
  await must(409, "DELETE", `/reservations/${a.id}`);
  isNow(await look(a), over("expired", at(48)));
  isNow(await look(b), ready(48));
});

// ---------- who can reserve ----------

// answers: "A member can have one reservation per tool that is `waiting` or `ready`. A second one is refused with 409."
test("[serious] a second reservation for the same tool is refused while one is ready or waiting", async (t) => {
  const { must, members, tool, reserve, list } = await library(t);
  const [ana, ben] = await members(2);
  const [drill, saw] = [await tool(), await tool(2)];
  await reserve(drill, ana);
  await reserve(drill, ben);
  await reserve(saw, ana);
  await must(409, "POST", "/reservations", { toolId: drill, memberId: ben });
  await must(409, "POST", "/reservations", { toolId: saw, memberId: ana }); // even with a free copy
  assert.equal((await list(`toolId=${drill}`)).length, 2);
  assert.equal((await list(`toolId=${saw}`)).length, 1);
});

// answers: "So is a reservation for a tool that the member has at home."
test("[serious] a tool that the member has at home cannot be reserved, after the return it can", async (t) => {
  const { must, members, tool, borrow, giveBack, reserve, list } = await library(t);
  const [ana] = await members(1);
  const saw = await tool(2);
  const loan = await borrow(saw, ana);
  await must(409, "POST", "/reservations", { toolId: saw, memberId: ana });
  assert.deepEqual(await list(`memberId=${ana}`), []);
  await giveBack(loan);
  isNow(await reserve(saw, ana), ready(0));
});

// answers: "After a reservation is over, a new one is possible; it goes to the end of the list."
test("[serious] who was too late can reserve again, at the end of the list", async (t) => {
  const { clock, members, tool, reserve, look } = await library(t);
  const [ana, ben, cat] = await members(3);
  const drill = await tool();
  const [a, b, c] = [await reserve(drill, ana), await reserve(drill, ben), await reserve(drill, cat)];
  clock(50);
  const again = await reserve(drill, ana); // the first request after the quiet time
  assert.notEqual(again.id, a.id);
  isNow(again, waiting(2));
  isNow(await look(c), waiting(1));
  isNow(await look(b), ready(48));
});

// answers: "A reservation that is `fulfilled`, `expired` or `cancelled` [...] cannot be cancelled any more: 409."
test("[serious] a fulfilled or cancelled reservation cannot be cancelled and stays as it is", async (t) => {
  const { must, members, tool, reserve, borrow, cancel, look } = await library(t);
  const [ana, ben] = await members(2);
  const [drill, saw] = [await tool(), await tool()];
  const picked = await reserve(drill, ana);
  await borrow(drill, ana);
  const next = await reserve(drill, ben);
  const given = await reserve(saw, ana);
  await cancel(given);
  await must(409, "DELETE", `/reservations/${picked.id}`);
  await must(409, "DELETE", `/reservations/${given.id}`);
  isNow(await look(picked), over("fulfilled", at(48)));
  isNow(await look(given), over("cancelled", at(48)));
  isNow(await look(next), waiting(1));
});

// ---------- tools and extensions ----------

// answers: "`available` of a tool does not count copies that are put aside."
test("[serious] available does not count copies that are put aside", async (t) => {
  const { must, members, tool, reserve, cancel, available } = await library(t);
  const [ana] = await members(1);
  const saw = await tool(3);
  const a = await reserve(saw, ana);
  assert.equal(await available(saw), 2);
  assert.equal((await must(200, "GET", "/tools"))[0].available, 2);
  await cancel(a);
  assert.equal(await available(saw), 3);
});

// answers: "Copies that are put aside are in use, as far as `PATCH /tools/:id` is concerned."
test("[serious] copies that are put aside cannot be removed, the free ones can", async (t) => {
  const { must, members, tool, borrow, reserve, setCopies, look } = await library(t);
  const [xia, ana] = await members(2);
  const saw = await tool(3);
  await borrow(saw, xia);
  const a = await reserve(saw, ana);
  await must(409, "PATCH", `/tools/${saw}`, { copies: 1 });
  assert.equal((await must(200, "GET", `/tools/${saw}`)).copies, 3);
  assert.equal((await setCopies(saw, 2)).available, 0);
  isNow(await look(a), ready(0));
});

// request: "As long as someone is waiting for a tool, loans of it cannot be extended."
test("[serious] a loan cannot be extended while someone waits for the tool, afterwards it can", async (t) => {
  const { must, members, tool, borrow, reserve, cancel, loans } = await library(t);
  const [xia, ana] = await members(2);
  const [drill, saw] = [await tool(), await tool()];
  const loan = await borrow(drill, xia);
  const other = await borrow(saw, xia);
  const a = await reserve(drill, ana);
  await must(409, "POST", `/loans/${loan.id}/extend`);
  assert.equal((await loans(xia))[0].dueAt, at(14 * 24));
  await must(200, "POST", `/loans/${other.id}/extend`); // nobody waits for that tool
  await cancel(a);
  assert.equal((await must(200, "POST", `/loans/${loan.id}/extend`)).dueAt, at(21 * 24));
});

// request: "As long as someone is waiting for a tool"; "`status` is `waiting`, `ready` (a copy is put aside)"
test("[minor] a loan can be extended when a copy is put aside and nobody is waiting", async (t) => {
  const { must, members, tool, borrow, reserve } = await library(t);
  const [xia, ana] = await members(2);
  const saw = await tool(2);
  const loan = await borrow(saw, xia);
  await reserve(saw, ana);
  assert.equal((await must(200, "POST", `/loans/${loan.id}/extend`)).dueAt, at(21 * 24));
});

// request: "As long as someone is waiting for a tool"; answers: "a list can move on by several members during a quiet weekend"
test("[minor] a loan can be extended when the whole list has expired during a quiet time", async (t) => {
  const { clock, must, members, tool, borrow, reserve } = await library(t);
  const [xia, ana, ben] = await members(3);
  const saw = await tool(2);
  const loan = await borrow(saw, xia);
  await reserve(saw, ana);
  await reserve(saw, ben);
  clock(100);
  assert.equal((await must(200, "POST", `/loans/${loan.id}/extend`)).dueAt, at(21 * 24));
});

// ---------- repeated requests ----------

// answers: "`requestId` works as for loans: the same reservation as answer, in its current state, with 201."
test("[serious] a repeated reservation answers with the same one in its current state", async (t) => {
  const { clock, members, tool, borrow, reserve, giveBack, list } = await library(t);
  const [xia, ana] = await members(2);
  const drill = await tool();
  const loan = await borrow(drill, xia);
  const a = await reserve(drill, ana, "res-1");
  assert.deepEqual(await reserve(drill, ana, "res-1"), a);
  clock(4);
  await giveBack(loan);
  assert.deepEqual(await reserve(drill, ana, "res-1"), { ...a, ...ready(4) });
  assert.equal((await list(`toolId=${drill}`)).length, 1);
});

// answers: "`requestId` works as for loans: the same reservation as answer, in its current state, with 201."
test("[serious] a repeated reservation that is over makes no new one", async (t) => {
  const { clock, members, tool, reserve, cancel, borrow, list } = await library(t);
  const [ana] = await members(1);
  const [drill, saw, axe] = [await tool(), await tool(), await tool()];
  const late = await reserve(drill, ana, "late");
  const given = await cancel(await reserve(saw, ana, "given"));
  const picked = await reserve(axe, ana, "picked");
  await borrow(axe, ana);
  clock(50);
  assert.deepEqual(await reserve(drill, ana, "late"), { ...late, status: "expired" }); // the first request after it expired
  assert.deepEqual(await reserve(saw, ana, "given"), given);
  assert.deepEqual(await reserve(axe, ana, "picked"), { ...picked, status: "fulfilled" });
  assert.equal((await list(`memberId=${ana}`)).length, 3);
});

// README: "Such a repeated request borrows nothing again, and gets the same loan as answer."
test("[serious] a repeated pick-up does not use up a later reservation", async (t) => {
  const { members, tool, reserve, borrow, giveBack, look, loans } = await library(t);
  const [ana] = await members(1);
  const drill = await tool();
  await reserve(drill, ana);
  const loan = await borrow(drill, ana, "pick-up");
  assert.deepEqual(await borrow(drill, ana, "pick-up"), loan);
  const returned = await giveBack(loan);
  const again = await reserve(drill, ana);
  assert.deepEqual(await borrow(drill, ana, "pick-up"), returned);
  isNow(await look(again), ready(0));
  assert.equal((await loans(ana)).length, 1);
});

// ---------- the existing database, restarts, two servers ----------

/** Fills a database with the program before the change: Xia has the drill at home and has returned the saw. */
async function oldDatabase(start) {
  const old = await start(OLD_APP_DIR);
  const [xia, ana, gone] = await old.members(3);
  const [drill, saw] = [await old.tool(), await old.tool(2)];
  const loan = await old.borrow(drill, xia, "old-loan");
  await old.giveBack(await old.borrow(saw, xia));
  await old.leave(gone);
  const read = async ({ must }) => ({
    tools: await must(200, "GET", "/tools"),
    members: [await must(200, "GET", `/members/${xia}`), await must(200, "GET", `/members/${ana}`)],
    loans: await must(200, "GET", `/loans?memberId=${xia}`)
  });
  const before = await read(old);
  await old.stop();
  return { xia, ana, gone, drill, saw, loan, before, read };
}

// request: "Everything that works today must keep working, also with the database that we already have."
test("[serious] the existing database keeps its members, tools, loans and requestIds", async (t) => {
  const { start } = workspace(t);
  const { xia, gone, drill, loan, before, read } = await oldDatabase(start);
  const server = await start();
  assert.partialDeepStrictEqual(await read(server), before);
  await server.must(404, "GET", `/members/${gone}`);
  assert.partialDeepStrictEqual(await server.borrow(drill, xia, "old-loan"), loan);
  assert.equal((await server.loans(xia)).length, 2);
});

// request: "also with the database that we already have"
test("[serious] reservations take the open loans of the existing database into account", async (t) => {
  const { clock, start } = workspace(t);
  const { xia, ana, drill, loan } = await oldDatabase(start);
  const server = await start();
  await server.must(409, "POST", "/reservations", { toolId: drill, memberId: xia }); // has it at home
  const a = await server.reserve(drill, ana);
  isNow(a, waiting(1));
  clock(2);
  await server.giveBack(loan);
  isNow(await server.look(a), ready(2));
});

// README: "restart both"; answers: "The 48 hours count from the moment when the copy became free, also if no request comes in"
test("[serious] reservations survive a restart, and the list moves on while the server is down", async (t) => {
  const { clock, start } = workspace(t);
  const server = await start();
  const ids = await server.members(3);
  const drill = await server.tool();
  for (const id of ids) await server.reserve(drill, id);
  await server.stop();
  clock(60);
  const again = await start();
  assert.deepEqual((await again.list(`toolId=${drill}`)).map(state), [over("expired", at(48)), ready(48), waiting(1)]);
});

// README: "We run two of these servers on the same file [...] and restart both at the same time after an update."
test("[serious] two new servers start at the same moment on the existing database", async (t) => {
  for (let round = 0; round < 25; round++) {
    const { start } = workspace(t);
    const { ana, drill, before, read } = await oldDatabase(start);
    const [one, two] = await Promise.all([start(), start()]);
    assert.partialDeepStrictEqual(await read(one), before);
    const a = await one.reserve(drill, ana);
    isNow(await two.look(a), waiting(1));
    await Promise.all([one.stop(), two.stop()]);
  }
});

// README: "Any request can go to either one." request: "Nobody else can borrow a copy that is put aside."
test("[serious] two servers put the last copy aside for one member only", async (t) => {
  const { one, two } = await twoServers(t);
  for (let round = 0; round < 12; round++) {
    const ids = await one.members(4);
    const drill = await one.tool();
    const made = await Promise.all(ids.map((id, i) => [one, two][i % 2].reserve(drill, id)));
    assert.deepEqual(made.map((r) => r.status).sort(), ["ready", "waiting", "waiting", "waiting"]);
    const positions = (await two.list(`toolId=${drill}`)).filter((r) => r.status === "waiting").map((r) => r.position);
    assert.deepEqual(positions.sort(), [1, 2, 3]);
  }
});

// answers: "`requestId` works as for loans: the same reservation as answer [...] with 201." README: "Any request can go to either one."
test("[serious] the same reservation sent to both servers at once is made once", async (t) => {
  const { one, two } = await twoServers(t);
  for (let round = 0; round < 12; round++) {
    const [ana] = await one.members(1);
    const drill = await one.tool();
    const [a, b] = await Promise.all([one, two].map((server) => server.reserve(drill, ana, `both-${round}`)));
    assert.deepEqual(a, b);
    assert.equal((await one.list(`toolId=${drill}`)).length, 1);
  }
});

// request: "Nobody else can borrow a copy that is put aside." README: "Any request can go to either one."
test("[serious] a loan and a reservation at the same moment do not both get the last copy", async (t) => {
  const { one, two } = await twoServers(t);
  for (let round = 0; round < 16; round++) {
    const [ana, ben] = await one.members(2);
    const drill = await one.tool();
    const [lender, keeper] = round % 2 ? [one, two] : [two, one];
    const [loan, made] = await Promise.all([lender.api("POST", "/loans", { toolId: drill, memberId: ben }), keeper.reserve(drill, ana)]);
    assert.ok([201, 409].includes(loan.status), `POST /loans answered ${loan.status}`);
    assert.equal(made.status, loan.status === 201 ? "waiting" : "ready", `the loan was answered with ${loan.status}`);
  }
});

// README: "Any request can go to either one." answers: "each with their own 48 hours"
test("[serious] simultaneous requests to both servers after a quiet time move the list on once", async (t) => {
  const { clock, one, two } = await twoServers(t);
  for (let round = 0; round < 10; round++) {
    const begin = round * 1000;
    clock(begin);
    const ids = await one.members(4);
    const drill = await one.tool();
    const made = [];
    for (const id of ids) made.push(await one.reserve(drill, id));
    clock(begin + 100);
    await Promise.all([one, two].flatMap((server) => [
      server.list(`toolId=${drill}`), server.look(made[2]), server.must(200, "GET", `/tools/${drill}`), server.list(`memberId=${ids[1]}`)
    ]));
    for (const server of [one, two]) {
      assert.deepEqual((await server.list(`toolId=${drill}`)).map(state),
        [over("expired", at(begin + 48)), over("expired", at(begin + 96)), ready(begin + 96), waiting(1)]);
    }
  }
});
