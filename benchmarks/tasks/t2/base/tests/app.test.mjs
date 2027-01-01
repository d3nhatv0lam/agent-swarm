import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.mjs";
import { openDatabase } from "../src/db.mjs";

async function start(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "library-"));
  const clock = path.join(dir, "now");
  process.env.LIBRARY_NOW_FILE = clock;
  fs.writeFileSync(clock, "2026-03-02T09:00:00.000Z");
  const db = openDatabase(path.join(dir, "library.db"));
  const server = createApp(db).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
}

test("a tool is borrowed, extended and returned", async (t) => {
  const api = await start(t);
  await api("POST", "/members", { name: "Ana" });
  await api("POST", "/tools", { name: "Drill" });
  const loan = await api("POST", "/loans", { toolId: 1, memberId: 1 });
  assert.deepEqual(loan, { status: 201, body: { id: 1, toolId: 1, memberId: 1, dueAt: "2026-03-16T09:00:00.000Z", returnedAt: null } });
  assert.equal((await api("GET", "/tools/1")).body.available, 0);
  assert.equal((await api("POST", "/loans/1/extend")).body.dueAt, "2026-03-23T09:00:00.000Z");
  assert.equal((await api("DELETE", "/members/1")).status, 409);
  assert.equal((await api("POST", "/loans/1/return")).body.returnedAt, "2026-03-02T09:00:00.000Z");
  assert.equal((await api("POST", "/loans/1/return")).status, 409);
  assert.equal((await api("GET", "/tools/1")).body.available, 1);
  assert.equal((await api("DELETE", "/members/1")).status, 200);
  assert.equal((await api("GET", "/members/1")).status, 404);
});

test("only free copies are lent, and 3 tools per member", async (t) => {
  const api = await start(t);
  for (const name of ["Ana", "Ben"]) await api("POST", "/members", { name });
  await api("POST", "/tools", { name: "Saw", copies: 4 });
  for (let i = 0; i < 3; i++) assert.equal((await api("POST", "/loans", { toolId: 1, memberId: 1 })).status, 201);
  assert.equal((await api("POST", "/loans", { toolId: 1, memberId: 1 })).status, 409);
  assert.equal((await api("PATCH", "/tools/1", { copies: 2 })).status, 409);
  assert.equal((await api("PATCH", "/tools/1", { copies: 3 })).body.available, 0);
  assert.equal((await api("POST", "/loans", { toolId: 1, memberId: 2 })).status, 409);
});

test("a repeated request borrows once", async (t) => {
  const api = await start(t);
  await api("POST", "/members", { name: "Ana" });
  await api("POST", "/tools", { name: "Saw", copies: 2 });
  const body = { toolId: 1, memberId: 1, requestId: "a1" };
  assert.deepEqual(await api("POST", "/loans", body), await api("POST", "/loans", body));
  assert.equal((await api("GET", "/loans?memberId=1")).body.length, 1);
});

test("wrong input is refused", async (t) => {
  const api = await start(t);
  assert.equal((await api("POST", "/members", { name: " " })).status, 400);
  assert.equal((await api("POST", "/tools", { name: "Saw", copies: -1 })).status, 400);
  assert.equal((await api("POST", "/loans", { toolId: 1, memberId: 1 })).status, 404);
  assert.equal((await api("GET", "/loans")).status, 400);
  assert.equal((await api("GET", "/nothing")).status, 404);
});
