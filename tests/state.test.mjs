import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACTIVE_LINE, CLOSED_LINE, loadRoleDefaults, loadState, resolveRole } from "../scripts/lib/state.mjs";

const realBundle = fileURLToPath(new URL("..", import.meta.url));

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

  const tpl = fs.readFileSync(path.join(realBundle, "spec", "SHARED_MEMORY.template.md"), "utf8");
  assert.equal(ACTIVE_LINE.test(tpl), true);
  assert.equal(CLOSED_LINE.test(tpl), false);
  const closedTpl = tpl.replace("- **Status:** `ACTIVE`", "- **Status:** `CLOSED`");
  assert.equal(ACTIVE_LINE.test(closedTpl), false);
  assert.equal(CLOSED_LINE.test(closedTpl), true);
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

test("loadRoleDefaults hydrates readOnly and commandAllowlist from agents/*.md", (t) => {
  const root = repoWith({
    ".swarm/SHARED_MEMORY.md": "Status: ACTIVE\n",
    ".swarm/roles.json": JSON.stringify({
      sessions: {
        sSec: { role: "security-agent" },
        sDoc: { role: "docs-agent" },
        sSpec: { role: "spec-reviewer" },
        sQual: { role: "quality-reviewer" }
      }
    })
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const s = loadState(root, { env: {}, bundleRoot: realBundle });
  const sec = resolveRole(s, "sSec");
  assert.equal(sec.readOnly, true);
  assert.ok(Array.isArray(sec.commandAllowlist) && sec.commandAllowlist.length > 0);
  const doc = resolveRole(s, "sDoc");
  assert.deepEqual(doc.commandAllowlist, []);
  const spec = resolveRole(s, "sSpec");
  assert.equal(spec.readOnly, true);
  assert.deepEqual(spec.owns, [".swarm/reviews/spec.md"]);
  assert.ok(Array.isArray(spec.commandAllowlist) && spec.commandAllowlist.length >= 2);
  const qual = resolveRole(s, "sQual");
  assert.equal(qual.readOnly, true);
  assert.deepEqual(qual.owns, [".swarm/reviews/quality.md"]);
  assert.ok(Array.isArray(qual.commandAllowlist) && qual.commandAllowlist.length >= 2);
  assert.equal(loadRoleDefaults(null).orchestrator, undefined);
});
