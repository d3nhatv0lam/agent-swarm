import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadState, resolveRole } from "../scripts/lib/state.mjs";

function repoWith(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-state-"));
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

test("inactive when .swarm is missing", (t) => {
  const root = repoWith({});
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const s = loadState(root, { env: {} });
  assert.equal(s.active, false);
  assert.deepEqual(s.roles, {});
  assert.deepEqual(s.config, {});
  assert.equal(s.envRole, null);
});

test("active only for an ACTIVE status line", (t) => {
  const cases = [
    ["- **Status:** `ACTIVE`\n", true],
    ["Status: ACTIVE", true],
    ["- **Status:** `CLOSED`\n", false],
    ["- **Status:** INACTIVE\n", false],
    ["ACTIVE but no status keyword", false]
  ];
  for (const [memory, expected] of cases) {
    const root = repoWith({ ".swarm/SHARED_MEMORY.md": memory });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    assert.equal(loadState(root, { env: {} }).active, expected, memory);
  }
});

test("reads roles.json, config and SWARM_ROLE; tolerates bad JSON", (t) => {
  const root = repoWith({
    ".swarm/roles.json": JSON.stringify({ sessions: { c1: { role: "code-agent", owns: ["src/**"] } } }),
    ".swarm/swarm.config.json": "{ broken"
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const s = loadState(root, { env: { SWARM_ROLE: "test-agent" }, bundleRoot: "/b" });
  assert.equal(s.roles.sessions.c1.role, "code-agent");
  assert.deepEqual(s.config, {});
  assert.equal(s.envRole, "test-agent");
  assert.equal(s.bundleRoot, "/b");
});

test("resolveRole precedence: session > SWARM_ROLE > null", () => {
  const state = {
    roles: { sessions: { c1: { role: "code-agent" } }, roles: { "test-agent": { owns: ["tests/**"] } } },
    envRole: "test-agent"
  };
  assert.equal(resolveRole(state, "c1").role, "code-agent");
  assert.deepEqual(resolveRole(state, "other"), { owns: ["tests/**"], role: "test-agent" });
  assert.equal(resolveRole({ roles: {}, envRole: null }, "x"), null);
});
