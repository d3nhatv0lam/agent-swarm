import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACTIVE_LINE,
  BASE_COMMIT_LINE,
  CLOSED_LINE,
  extractBaseCommit,
  extractSourcePlan,
  isPaused,
  loadRoleDefaults,
  loadState,
  parseCheckpoint,
  resolveRole,
  resolveSwarmDir
} from "../scripts/lib/state.mjs";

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
  assert.ok(Array.isArray(spec.commandAllowlist) && spec.commandAllowlist.length === 1);
  const qual = resolveRole(s, "sQual");
  assert.equal(qual.readOnly, true);
  assert.deepEqual(qual.owns, [".swarm/reviews/quality.md"]);
  assert.ok(Array.isArray(qual.commandAllowlist) && qual.commandAllowlist.length === 1);
  assert.equal(loadRoleDefaults(null).orchestrator, undefined);
});

test("extractBaseCommit parses Base Commit header and resolveRole locks canonical reviewer restrictions", (t) => {
  assert.equal(BASE_COMMIT_LINE.test("- **Base Commit:** `a1b2c3d4`\n"), true);
  assert.equal(extractBaseCommit("- **Base Commit:** `418e56a1234567`\n"), "418e56a1234567");
  assert.equal(extractBaseCommit("- **Base Commit:** \"abc1234\" \n"), "abc1234");
  assert.equal(extractBaseCommit("- **Base Commit:** `<sha>`\n"), null);
  assert.equal(extractBaseCommit("- **Base Commit:** None\n"), null);
  assert.equal(extractBaseCommit("- **Status:** `ACTIVE`\n"), null);
  assert.equal(extractSourcePlan("- **Source Plan:** `docs/plans/t.md`\n"), "docs/plans/t.md");

  const root = repoWith({
    ".swarm/SHARED_MEMORY.md": "Status: ACTIVE\n",
    ".swarm/roles.json": JSON.stringify({
      roles: {
        "spec-reviewer": { readOnly: false, owns: ["src/**"], commandAllowlist: null }
      },
      sessions: {
        sSpec: { role: "spec-reviewer", readOnly: false, owns: ["src/**", ".swarm/reviews/spec.md"], commandAllowlist: null }
      }
    })
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const s = loadState(root, { env: {}, bundleRoot: realBundle });
  const locked = resolveRole(s, "sSpec");
  assert.equal(locked.role, "spec-reviewer");
  assert.equal(locked.readOnly, true);
  assert.deepEqual(locked.owns, [".swarm/reviews/spec.md"]);
  assert.ok(Array.isArray(locked.commandAllowlist) && locked.commandAllowlist.length === 1);
});

test("TC-05/TC-06: resolveRole precedence (.hook-sessions.json > sessions > agentType > unmapped isSubagent > SWARM_ROLE > defaultMainRole > null)", (t) => {
  const root = repoWith({
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/.hook-sessions.json": JSON.stringify({
      sessions: {
        "agy-code-1": { role: "code-agent", parentId: "agy-root", ts: "2026-12-14T00:00:00Z" },
        "agy-spec-1": { role: "spec-reviewer", parentId: "agy-root", ts: "2026-12-14T00:00:00Z" }
      }
    }),
    ".swarm/roles.json": JSON.stringify({
      defaultMainRole: "orchestrator",
      roles: {
        "code-agent": { owns: ["src/**"] }
      },
      sessions: {
        // Attempt to forge host-bound code-agent into spec-reviewer must be ignored; role stays code-agent.
        "agy-code-1": { role: "spec-reviewer", owns: ["src/**", "public/**"] },
        "explicit-tester": { role: "test-agent", owns: ["tests/**"] }
      }
    })
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const st = loadState(root, { env: {}, bundleRoot: realBundle });

  // 1) Host-verified .hook-sessions.json locks role to host-bound TypeName & merges roles.roles / session owns
  const hostCode = resolveRole(st, "agy-code-1", { isSubagent: true });
  assert.equal(hostCode.role, "code-agent");
  assert.ok(Array.isArray(hostCode.owns) && hostCode.owns.includes("src/**"));

  const hostSpec = resolveRole(st, "agy-spec-1", { isSubagent: true });
  assert.equal(hostSpec.role, "spec-reviewer");
  assert.equal(hostSpec.readOnly, true);
  assert.ok(hostSpec.owns.includes(".swarm/reviews/spec.md"));

  // 2) roles.sessions[sessionId]
  const explicit = resolveRole(st, "explicit-tester");
  assert.equal(explicit.role, "test-agent");
  assert.deepEqual(explicit.owns, ["tests/**"]);

  // 3) Canonical agentType falls back to roleDefaults + roles.roles[agentType]
  const byType = resolveRole(st, "claude-root#role:code-agent", { agentType: "code-agent", isSubagent: true });
  assert.equal(byType.role, "code-agent");
  assert.deepEqual(byType.owns, ["src/**"]);

  const bySpecType = resolveRole(st, "claude-root#role:spec-reviewer", { agentType: "spec-reviewer", isSubagent: true });
  assert.equal(bySpecType.role, "spec-reviewer");
  assert.equal(bySpecType.readOnly, true);

  // 3b) Canonical agentType inherits single-instance owns from roles.sessions when roles.roles[agentType] is absent
  const inheritRoot = repoWith({
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/roles.json": JSON.stringify({
      sessions: {
        "claude-code-001": { role: "code-agent", owns: ["lib/**"] }
      }
    })
  });
  t.after(() => fs.rmSync(inheritRoot, { recursive: true, force: true }));
  const inheritSt = loadState(inheritRoot, { env: {}, bundleRoot: realBundle });
  const inherited = resolveRole(inheritSt, "claude-root#role:code-agent", { agentType: "code-agent", isSubagent: true });
  assert.equal(inherited.role, "code-agent");
  assert.deepEqual(inherited.owns, ["lib/**"]);

  // 4) Unmapped subagent while ACTIVE -> readOnly: true, owns: []
  const unmappedNamed = resolveRole(st, "claude-root#role:general-purpose", { agentType: "general-purpose", isSubagent: true });
  assert.equal(unmappedNamed.role, "general-purpose");
  assert.equal(unmappedNamed.readOnly, true);
  assert.deepEqual(unmappedNamed.owns, []);

  const unmappedAnon = resolveRole(st, "agy-research-99", { isSubagent: true });
  assert.equal(unmappedAnon.role, "unregistered-subagent");
  assert.equal(unmappedAnon.readOnly, true);
  assert.deepEqual(unmappedAnon.owns, []);

  // Unmapped subagent while IDLE does not lock (falls through)
  const idleSt = { ...st, active: false, roles: { ...st.roles, defaultMainRole: undefined } };
  assert.equal(resolveRole(idleSt, "agy-research-99", { isSubagent: true }), null);

  // 5) SWARM_ROLE env takes precedence over defaultMainRole
  const envSt = loadState(root, { env: { SWARM_ROLE: "test-agent" }, bundleRoot: realBundle });
  assert.equal(resolveRole(envSt, "unregistered-main").role, "test-agent");

  // 6) defaultMainRole locks unmarked root session
  const mainOrch = resolveRole(st, "unregistered-main", { isSubagent: false });
  assert.equal(mainOrch.role, "orchestrator");

  // 7) null when defaultMainRole is not set
  assert.equal(resolveRole(inheritSt, "unregistered-main", { isSubagent: false }), null);
});

test("TC-08: resolveSwarmDir and loadState resolve linked git worktree .git pointer to main .swarm/ while keeping repoRoot on worktree", (t) => {
  const mainRepo = repoWith({
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n- **Base Commit:** `a1b2c3d4`\n",
    ".swarm/roles.json": JSON.stringify({
      roles: { "code-agent": { owns: ["src/**"] } },
      sessions: { "wt-code": { role: "code-agent", owns: ["src/auth/**"] } }
    }),
    ".swarm/swarm.config.json": JSON.stringify({ presets: ["node"] }),
    ".git/worktrees/auth/HEAD": "ref: refs/heads/swarm/auth\n",
    ".git/worktrees/auth/commondir": "../..\n"
  });
  const wtRoot = path.join(mainRepo, ".swarm", "worktrees", "auth");
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(
    path.join(wtRoot, ".git"),
    `gitdir: ${path.join(mainRepo, ".git", "worktrees", "auth")}\n`,
    "utf8"
  );
  t.after(() => fs.rmSync(mainRepo, { recursive: true, force: true }));

  // Main repo resolves its own .swarm
  assert.equal(fs.realpathSync.native(resolveSwarmDir(mainRepo)), fs.realpathSync.native(path.join(mainRepo, ".swarm")));

  // Linked worktree resolves main repo's .swarm via .git pointer without spawning git
  assert.equal(fs.realpathSync.native(resolveSwarmDir(wtRoot)), fs.realpathSync.native(path.join(mainRepo, ".swarm")));

  const st = loadState(wtRoot, { env: {}, bundleRoot: realBundle });
  assert.equal(st.active, true);
  assert.equal(st.repoRoot, wtRoot);
  assert.equal(st.roles.sessions["wt-code"].role, "code-agent");
  assert.deepEqual(st.config.presets, ["node"]);

  // If a repo has its own local .swarm/SHARED_MEMORY.md, local wins over pointer
  fs.mkdirSync(path.join(wtRoot, ".swarm"), { recursive: true });
  fs.writeFileSync(path.join(wtRoot, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `CLOSED`\n");
  assert.equal(fs.realpathSync.native(resolveSwarmDir(wtRoot)), fs.realpathSync.native(path.join(wtRoot, ".swarm")));
  assert.equal(loadState(wtRoot, { env: {}, bundleRoot: realBundle }).active, false);
});

test("Security regressions C5 & I3: resolveRole locks #role:<type> to agentType, guards defaultMainRole, and loadState ignores symlinked .hook-sessions.json", (t) => {
  // C5: roles.sessions["s-main#role:code-agent"] attempting to spoof spec-reviewer is locked back to code-agent
  const c5Root = repoWith({
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/roles.json": JSON.stringify({
      roles: { "code-agent": { owns: ["src/**"] } },
      sessions: {
        "s-main#role:code-agent": { role: "spec-reviewer" }
      }
    })
  });
  t.after(() => fs.rmSync(c5Root, { recursive: true, force: true }));
  const c5St = loadState(c5Root, { env: {}, bundleRoot: realBundle });
  const c5Resolved = resolveRole(c5St, "s-main#role:code-agent", { agentType: "code-agent", isSubagent: true });
  assert.equal(c5Resolved.role, "code-agent");

  // I3a: defaultMainRole is ignored when isSubagent === true (both active and idle)
  const subDefaultRoot = repoWith({
    ".swarm/SHARED_MEMORY.md": "- **Status:** `CLOSED`\n",
    ".swarm/roles.json": JSON.stringify({ defaultMainRole: "orchestrator" })
  });
  t.after(() => fs.rmSync(subDefaultRoot, { recursive: true, force: true }));
  const subIdleSt = loadState(subDefaultRoot, { env: {}, bundleRoot: realBundle });
  assert.equal(resolveRole(subIdleSt, "unknown-sub", { isSubagent: true }), null);
  const subActiveSt = { ...subIdleSt, active: true };
  const subActiveResolved = resolveRole(subActiveSt, "unknown-sub", { isSubagent: true });
  assert.notEqual(subActiveResolved?.role, "orchestrator");
  assert.equal(subActiveResolved?.readOnly, true);

  // I3b: defaultMainRole set to a reviewer role (spec-reviewer / quality-reviewer) is ignored
  for (const revRole of ["spec-reviewer", "quality-reviewer"]) {
    const revDefaultRoot = repoWith({
      ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
      ".swarm/roles.json": JSON.stringify({ defaultMainRole: revRole })
    });
    t.after(() => fs.rmSync(revDefaultRoot, { recursive: true, force: true }));
    const revSt = loadState(revDefaultRoot, { env: {}, bundleRoot: realBundle });
    assert.equal(resolveRole(revSt, "unregistered-main", { isSubagent: false }), null, `defaultMainRole=${revRole} must be ignored`);
  }

  // I3c: loadState ignores symlinked .swarm/.hook-sessions.json
  const symRoot = repoWith({
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    "forged-hook-sessions.json": JSON.stringify({
      sessions: { "forged-sub": { role: "spec-reviewer", parentId: "orch-root" } }
    })
  });
  t.after(() => fs.rmSync(symRoot, { recursive: true, force: true }));
  let hasSymlink = false;
  try {
    fs.symlinkSync(path.join(symRoot, "forged-hook-sessions.json"), path.join(symRoot, ".swarm", ".hook-sessions.json"));
    hasSymlink = true;
  } catch {
    // Windows without Developer Mode / SeCreateSymbolicLinkPrivilege skips file symlink creation.
  }
  if (hasSymlink) {
    const symSt = loadState(symRoot, { env: {}, bundleRoot: realBundle });
    assert.equal(symSt.hookSessions?.["forged-sub"], undefined, "loadState must ignore symlinked .hook-sessions.json");
  }
});

test("TC-12: parseCheckpoint and isPaused / loadState().paused", async (t) => {
  const sample = [
    "# Checkpoint",
    "- **Run-State:** `PAUSED_HANDOFF`",
    "- **Current Phase:** `1B`",
    "- **Task-Id:** `2026-12-18-agent-swarm-v2.2`",
    "- **Plan-Id:** `03-x`",
    "## Completed Lanes",
    "- state — abc1234",
    "## Pending Lanes",
    "- policy — pending",
    "## Blockers / Decisions",
    "- None",
    "## Next Exact Action",
    "",
    "Resume Phase 1B policy lane.",
    "Extra ignored line."
  ].join("\n");

  assert.deepEqual(parseCheckpoint(sample), {
    runState: "PAUSED_HANDOFF",
    phase: "1B",
    taskId: "2026-12-18-agent-swarm-v2.2",
    planId: "03-x",
    nextAction: "Resume Phase 1B policy lane."
  });

  const noneSample = [
    "# Checkpoint",
    "- **Run-State:** `RUNNING`",
    "- **Current Phase:** `0`",
    "- **Task-Id:** None",
    "- **Plan-Id:** `None`",
    "## Next Exact Action"
  ].join("\n");

  assert.deepEqual(parseCheckpoint(noneSample), {
    runState: "RUNNING",
    phase: "0",
    taskId: null,
    planId: null,
    nextAction: null
  });

  for (const bad of [null, undefined, 42, {}, []]) {
    assert.deepEqual(parseCheckpoint(bad), {
      runState: null,
      phase: null,
      taskId: null,
      planId: null,
      nextAction: null
    });
  }

  const activeMem = "- **Status:** `ACTIVE`\n";
  const makeCheckpoint = (runState, planId) =>
    [
      "# Checkpoint",
      `- **Run-State:** \`${runState}\``,
      "- **Current Phase:** `1B`",
      "- **Task-Id:** `2026-12-18-x`",
      `- **Plan-Id:** \`${planId}\``,
      "## Next Exact Action",
      "Continue."
    ].join("\n");

  // Valid paused state
  const validRoot = repoWith({
    ".swarm/SHARED_MEMORY.md": activeMem,
    ".swarm/CHECKPOINT.md": makeCheckpoint("PAUSED_HANDOFF", "03-x"),
    ".swarm/handovers/03-x-pause.md": "# Pause\n"
  });
  t.after(() => fs.rmSync(validRoot, { recursive: true, force: true }));
  assert.equal(isPaused(path.join(validRoot, ".swarm"), activeMem), true);
  assert.equal(loadState(validRoot, { env: {} }).paused, true);

  // False cases (plain files / status)
  const plainFalseCases = [
    [
      "Plan-Id: None",
      activeMem,
      {
        ".swarm/SHARED_MEMORY.md": activeMem,
        ".swarm/CHECKPOINT.md": makeCheckpoint("PAUSED_HANDOFF", "None"),
        ".swarm/handovers/None-pause.md": "# Pause\n"
      }
    ],
    [
      "Plan-Id: ../x",
      activeMem,
      {
        ".swarm/SHARED_MEMORY.md": activeMem,
        ".swarm/CHECKPOINT.md": makeCheckpoint("PAUSED_HANDOFF", "../x"),
        ".swarm/x-pause.md": "# Pause\n"
      }
    ],
    [
      "Run-State: RUNNING",
      activeMem,
      {
        ".swarm/SHARED_MEMORY.md": activeMem,
        ".swarm/CHECKPOINT.md": makeCheckpoint("RUNNING", "03-x"),
        ".swarm/handovers/03-x-pause.md": "# Pause\n"
      }
    ],
    [
      "Status CLOSED",
      "- **Status:** `CLOSED`\n",
      {
        ".swarm/SHARED_MEMORY.md": "- **Status:** `CLOSED`\n",
        ".swarm/CHECKPOINT.md": makeCheckpoint("PAUSED_HANDOFF", "03-x"),
        ".swarm/handovers/03-x-pause.md": "# Pause\n"
      }
    ]
  ];
  for (const [label, mem, files] of plainFalseCases) {
    const r = repoWith(files);
    t.after(() => fs.rmSync(r, { recursive: true, force: true }));
    assert.equal(isPaused(path.join(r, ".swarm"), mem), false, `isPaused false: ${label}`);
    assert.equal(loadState(r, { env: {} }).paused, false, `loadState.paused false: ${label}`);
  }

  await t.test("pause file is a symlink -> false", (st) => {
    const r = repoWith({
      ".swarm/SHARED_MEMORY.md": activeMem,
      ".swarm/CHECKPOINT.md": makeCheckpoint("PAUSED_HANDOFF", "03-x"),
      "outside-pause.md": "# Pause\n"
    });
    st.after(() => fs.rmSync(r, { recursive: true, force: true }));
    fs.mkdirSync(path.join(r, ".swarm", "handovers"), { recursive: true });
    try {
      fs.symlinkSync(path.join(r, "outside-pause.md"), path.join(r, ".swarm", "handovers", "03-x-pause.md"));
    } catch (err) {
      if (err && (err.code === "EPERM" || err.code === "EACCES")) {
        st.skip(`symlink not permitted: ${err.code}`);
        return;
      }
      throw err;
    }
    assert.equal(isPaused(path.join(r, ".swarm"), activeMem), false);
    assert.equal(loadState(r, { env: {} }).paused, false);
  });

  await t.test("pause file is hardlinked (nlink 2) -> false", (st) => {
    const r = repoWith({
      ".swarm/SHARED_MEMORY.md": activeMem,
      ".swarm/CHECKPOINT.md": makeCheckpoint("PAUSED_HANDOFF", "03-x"),
      "real-pause.md": "# Pause\n"
    });
    st.after(() => fs.rmSync(r, { recursive: true, force: true }));
    fs.mkdirSync(path.join(r, ".swarm", "handovers"), { recursive: true });
    try {
      fs.linkSync(path.join(r, "real-pause.md"), path.join(r, ".swarm", "handovers", "03-x-pause.md"));
    } catch (err) {
      if (err && (err.code === "EPERM" || err.code === "EACCES")) {
        st.skip(`hardlink not permitted: ${err.code}`);
        return;
      }
      throw err;
    }
    assert.equal(fs.lstatSync(path.join(r, ".swarm", "handovers", "03-x-pause.md")).nlink, 2);
    assert.equal(isPaused(path.join(r, ".swarm"), activeMem), false);
    assert.equal(loadState(r, { env: {} }).paused, false);
  });

  await t.test("CHECKPOINT is a symlink -> false", (st) => {
    const r = repoWith({
      ".swarm/SHARED_MEMORY.md": activeMem,
      "outside-cp.md": makeCheckpoint("PAUSED_HANDOFF", "03-x"),
      ".swarm/handovers/03-x-pause.md": "# Pause\n"
    });
    st.after(() => fs.rmSync(r, { recursive: true, force: true }));
    try {
      fs.symlinkSync(path.join(r, "outside-cp.md"), path.join(r, ".swarm", "CHECKPOINT.md"));
    } catch (err) {
      if (err && (err.code === "EPERM" || err.code === "EACCES")) {
        st.skip(`symlink not permitted: ${err.code}`);
        return;
      }
      throw err;
    }
    assert.equal(isPaused(path.join(r, ".swarm"), activeMem), false);
    assert.equal(loadState(r, { env: {} }).paused, false);
  });
});

test("TC-12b: isPaused rejects a symlinked handovers directory", (t) => {
  const activeMem = "- **Status:** `ACTIVE`\n";
  const r = repoWith({
    ".swarm/SHARED_MEMORY.md": activeMem,
    ".swarm/CHECKPOINT.md": [
      "# Checkpoint",
      "- **Run-State:** `PAUSED_HANDOFF`",
      "- **Current Phase:** `1B`",
      "- **Task-Id:** `2026-12-18-x`",
      "- **Plan-Id:** `03-x`",
      "## Next Exact Action",
      "Continue."
    ].join("\n"),
    ".swarm/artifacts/03-x-pause.md": "# Pause\n"
  });
  t.after(() => fs.rmSync(r, { recursive: true, force: true }));
  try {
    fs.symlinkSync(path.join(r, ".swarm", "artifacts"), path.join(r, ".swarm", "handovers"), "dir");
  } catch (err) {
    if (err && (err.code === "EPERM" || err.code === "EACCES")) {
      t.skip(`directory symlink not permitted: ${err.code}`);
      return;
    }
    throw err;
  }
  assert.equal(isPaused(path.join(r, ".swarm"), activeMem), false);
  assert.equal(loadState(r, { env: {} }).paused, false);
});
