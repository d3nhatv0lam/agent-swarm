import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "../scripts/lib/agents.mjs";
import {
  ORCHESTRATOR_STATE_DIRS,
  ORCHESTRATOR_STATE_FILES,
  REVIEW_ROLE_OWNERS,
  checkReviewEdits,
  inspectShellSwarmWrites
} from "../scripts/lib/lanes.mjs";
import { normalize } from "../scripts/lib/normalize.mjs";
import { validateScopeLanes } from "../scripts/lib/plan.mjs";
import { evaluate } from "../scripts/lib/policy-core.mjs";
import { loadState, resolveRole } from "../scripts/lib/state.mjs";

const bundleDir = fileURLToPath(new URL("..", import.meta.url));
const UI_PASS = `# Review: ui\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- artifact .swarm/artifacts/ui.png\nReviewed-Diff: sha256:${"0".repeat(64)}\n`;

function tempRepo(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-lanes22-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

test("TC-09: ui-agent is sole native writer of .swarm/reviews/ui.md, locked in state.mjs and E15 policy-core", (t) => {
  assert.equal(REVIEW_ROLE_OWNERS[".swarm/reviews/ui.md"], "ui-agent");
  assert.equal(Object.keys(REVIEW_ROLE_OWNERS).length, 4);

  const root = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/roles.json": JSON.stringify({
      sessions: {
        orch: { role: "orchestrator" },
        code: { role: "code-agent", owns: ["src/**"] },
        specRev: { role: "spec-reviewer" },
        qualRev: { role: "quality-reviewer" },
        ui: { role: "ui-agent", readOnly: false, owns: ["src/**"] }
      }
    })
  });
  const st = loadState(root, { env: {}, bundleRoot: bundleDir });

  // LOCKED_REVIEWER_ROLES floors ui-agent to canonical readOnly: true, owns: [".swarm/reviews/ui.md"]
  const resolvedUi = resolveRole(st, "ui");
  assert.equal(resolvedUi.role, "ui-agent");
  assert.equal(resolvedUi.readOnly, true);
  assert.deepEqual(resolvedUi.owns, [".swarm/reviews/ui.md"]);

  // defaultMainRole: "ui-agent" is ignored by resolveRole
  const defUiRoot = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/roles.json": JSON.stringify({ defaultMainRole: "ui-agent" })
  });
  assert.equal(
    resolveRole(loadState(defUiRoot, { env: {}, bundleRoot: bundleDir }), "unreg-main", { isSubagent: false }),
    null
  );

  // Native write checks
  const writeAs = (conversationId, relPath, content = UI_PASS) =>
    evaluate(
      normalize("agy", {
        cwd: root,
        workspacePaths: [root],
        conversationId,
        toolCall: { name: "write_file", args: { Path: relPath, Content: content } }
      }),
      st
    );

  assert.equal(writeAs("ui", ".swarm/reviews/ui.md").verdict, "pass");
  assert.equal(writeAs("ui", ".swarm/reviews/spec.md").verdict, "deny");
  assert.equal(writeAs("ui", "src/app.mjs", "export default 1;\n").verdict, "deny");

  for (const forger of ["code", "specRev", "qualRev", "orch", "unregistered"]) {
    const res = writeAs(forger, ".swarm/reviews/ui.md");
    assert.equal(res.verdict, "deny", `${forger} must not write .swarm/reviews/ui.md`);
    assert.match(res.reason, /ui-agent/);
  }

  // checkReviewEdits locked-path message lists all 4 verdict files
  const lockedMsg = checkReviewEdits([path.join(root, ".swarm", "reviews", "other.md")], st, resolvedUi);
  assert.match(lockedMsg, /\.swarm\/reviews\/spec\.md/);
  assert.match(lockedMsg, /\.swarm\/reviews\/quality\.md/);
  assert.match(lockedMsg, /\.swarm\/reviews\/ui\.md/);
  assert.match(lockedMsg, /\.swarm\/reviews\/plan\.md/);

  // Shell writes to ui.md (plain and quoted) denied even for ui-agent
  for (const cmd of [
    "echo x > .swarm/reviews/ui.md",
    'echo x > ".swarm/reviews/ui.md"'
  ]) {
    assert.equal(inspectShellSwarmWrites(cmd, { repoRoot: root }).reviews, true, cmd);
    const res = evaluate({ sessionId: "ui", commands: [cmd], editPaths: [] }, st);
    assert.equal(res.verdict, "deny", `ui-agent shell denied: ${cmd}`);
  }

  // E15 roles.json writes: dual ui-agent + code-agent session and defaultMainRole: "ui-agent" denied
  const writeRoles = (obj) =>
    evaluate(
      normalize("agy", {
        cwd: root,
        workspacePaths: [root],
        conversationId: "orch",
        rootConversationId: "orch",
        toolCall: { name: "write_file", args: { Path: ".swarm/roles.json", Content: JSON.stringify(obj) } }
      }),
      st
    );

  const dualDeny = writeRoles({
    sessions: {
      orch: { role: "orchestrator" },
      dual: { role: "ui-agent", roles: ["ui-agent", "code-agent"] }
    }
  });
  assert.equal(dualDeny.verdict, "deny", "dual ui-agent + code-agent session must be denied");

  const defaultMainUiDeny = writeRoles({
    defaultMainRole: "ui-agent",
    sessions: { orch: { role: "orchestrator" } }
  });
  assert.equal(defaultMainUiDeny.verdict, "deny", 'defaultMainRole: "ui-agent" must be denied');

  // Plan validateScopeLanes rejects non-ui-agent on ui.md
  const roles = loadAgents(path.join(bundleDir, "agents"));
  const badPlanUi = validateScopeLanes(["- `.swarm/reviews/ui.md` — code-agent"], roles);
  assert.ok(badPlanUi.length >= 1, "code-agent cannot claim .swarm/reviews/ui.md in plan");
  assert.deepEqual(validateScopeLanes(["- `.swarm/reviews/ui.md` — ui-agent"], roles), []);
});

test("TC-10: CHECKPOINT.md, lessons.draft.md, and handovers/** are Orchestrator-only while ACTIVE (file tools + shell)", (t) => {
  assert.ok(ORCHESTRATOR_STATE_FILES.includes(".swarm/checkpoint.md"));
  assert.ok(ORCHESTRATOR_STATE_FILES.includes(".swarm/lessons.draft.md"));
  assert.equal(Object.isFrozen(ORCHESTRATOR_STATE_DIRS), true);
  assert.deepEqual(ORCHESTRATOR_STATE_DIRS, [".swarm/handovers/"]);

  const root = tempRepo(t, {
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/roles.json": JSON.stringify({
      sessions: {
        orch: { role: "orchestrator" },
        code: { role: "code-agent", owns: ["src/**"] },
        tester: { role: "test-agent", owns: ["tests/**"] }
      }
    })
  });
  const st = loadState(root, { env: {}, bundleRoot: bundleDir });

  const writeAs = (conversationId, relPath) =>
    evaluate(
      normalize("agy", {
        cwd: root,
        workspacePaths: [root],
        conversationId,
        toolCall: { name: "write_file", args: { Path: relPath, Content: "data\n" } }
      }),
      st
    );

  // Orchestrator allowed
  for (const rel of [".swarm/CHECKPOINT.md", ".swarm/lessons.draft.md", ".swarm/handovers/01-x-pause.md"]) {
    assert.equal(writeAs("orch", rel).verdict, "pass", `orchestrator -> ${rel}`);
  }

  // Non-orchestrator native writes (including case variants) denied with Law #2
  for (const who of ["code", "tester"]) {
    for (const rel of [
      ".swarm/CHECKPOINT.md",
      ".swarm/checkpoint.MD",
      ".swarm/lessons.draft.md",
      ".swarm/handovers/01-x-pause.md",
      ".swarm/Handovers/x.md"
    ]) {
      const res = writeAs(who, rel);
      assert.equal(res.verdict, "deny", `${who} -> ${rel}`);
      assert.match(res.reason, /\[Law #2\].*Orchestrator/);
    }
  }

  // Non-orchestrator shell redirects, quoted targets, case variants, rm/mv denied
  for (const cmd of [
    "echo x > .swarm/CHECKPOINT.md",
    "echo x > .swarm/lessons.draft.md",
    'echo x > ".swarm/handovers/a.md"',
    "echo x > .swarm/Handovers/x.md",
    "rm -rf .swarm/handovers",
    "mv .swarm/handovers x"
  ]) {
    assert.equal(inspectShellSwarmWrites(cmd, { repoRoot: root }).stateFiles, true, `inspectShell: ${cmd}`);
    const res = evaluate({ sessionId: "code", commands: [cmd], editPaths: [] }, st);
    assert.equal(res.verdict, "deny", `code shell denied: ${cmd}`);
    assert.match(res.reason, /Law #2/);
  }

  // Sibling directory name should not false-positive in inspectShellSwarmWrites
  assert.equal(inspectShellSwarmWrites("echo x > .swarm/handovers-bak/x.md", { repoRoot: root }).stateFiles, false);

  // validateScopeLanes rejects non-orchestrator claims on runtime files and handovers/**
  const roles = loadAgents(path.join(bundleDir, "agents"));
  for (const line of [
    "- `.swarm/CHECKPOINT.md` — code-agent",
    "- `.swarm/lessons.draft.md` — test-agent",
    "- `.swarm/handovers/**` — code-agent"
  ]) {
    assert.ok(validateScopeLanes([line], roles).length >= 1, `should reject: ${line}`);
  }
  assert.deepEqual(validateScopeLanes(["- `.swarm/handovers/**` — orchestrator"], roles), []);
});
