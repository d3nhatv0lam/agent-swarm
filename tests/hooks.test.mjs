import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_ROOT, decide, render } from "../scripts/lib/run-hook.mjs";

const script = (h) => fileURLToPath(new URL(`../scripts/hook-${h}.mjs`, import.meta.url));

function activeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-hook-"));
  fs.mkdirSync(path.join(root, ".swarm"));
  fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `ACTIVE`\n");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const payloads = {
  agy: (cwd, cmd) => ({ hookEventName: "PreToolUse", cwd, workspacePaths: [cwd], conversationId: "c", toolCall: { id: "1", name: "run_command", args: { CommandLine: cmd } } }),
  claude: (cwd, cmd) => ({ hook_event_name: "PreToolUse", cwd, session_id: "s", tool_name: "Bash", tool_input: { command: cmd } }),
  codex: (cwd, cmd) => ({ hook_event_name: "PreToolUse", cwd, session_id: "s", tool_name: "shell", tool_input: { command: ["bash", "-lc", cmd] } })
};

const exec = (h, payload, env = {}) =>
  spawnSync(process.execPath, [script(h)], { input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: "", ...env } });

for (const h of ["agy", "claude", "codex"]) {
  test(`${h}: pass-through prints nothing and exits 0`, (t) => {
    const r = exec(h, payloads[h](activeRepo(t), "git status"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "");
  });
}

test("agy: deny emits decision JSON", (t) => {
  const r = exec("agy", payloads.agy(activeRepo(t), "git push"));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, "deny");
  assert.match(out.reason, /Law #5/);
});

test("claude: deny emits permissionDecision", (t) => {
  const r = exec("claude", payloads.claude(activeRepo(t), "npm publish"));
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("codex: deny exits 2 with reason on stderr", (t) => {
  const r = exec("codex", payloads.codex(activeRepo(t), "git reset --hard"));
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /Law #2/);
});

test("polyglot repo denies unwrapped heavy commands across all 3 harnesses and passes run-locked", (t) => {
  const root = activeRepo(t);
  fs.writeFileSync(path.join(root, "App.sln"), "");
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  for (const h of ["agy", "claude", "codex"]) {
    const rawDeny = exec(h, payloads[h](root, "dotnet test --no-build"));
    if (h === "codex") {
      assert.equal(rawDeny.status, 2, h);
      assert.match(rawDeny.stderr, /run-locked\.mjs/);
    } else {
      assert.equal(rawDeny.status, 0, h);
      assert.match(rawDeny.stdout, /run-locked\.mjs/);
    }
    const wrappedPass = exec(h, payloads[h](root, "node scripts/run-locked.mjs -- dotnet test --no-build"));
    assert.equal(wrappedPass.status, 0, h);
    assert.equal(wrappedPass.stdout, "", h);
  }
});

test("cross-harness adversarial matrix: multi-file apply_edits, apply_patch, and SWARM_ROLE env enforcement", (t) => {
  const root = activeRepo(t);
  fs.writeFileSync(
    path.join(root, ".swarm", "roles.json"),
    JSON.stringify({
      sessions: {
        "c-code": { role: "code-agent", owns: ["src/**"] },
        "c-sec": { role: "security-agent" }
      },
      roles: {
        "code-agent": { owns: ["src/**"] }
      }
    })
  );

  const agyMulti = exec("agy", {
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "c-code",
    toolCall: {
      id: "2",
      name: "mcp_agy-fast_fast_apply_edits",
      args: { cwd: root, edits: [{ path: "src/ok.mjs" }, { path: "tests/sneak.test.mjs" }] }
    }
  });
  assert.equal(JSON.parse(agyMulti.stdout).decision, "deny");

  const agySecShell = exec("agy", {
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "c-sec",
    toolCall: { id: "3", name: "run_command", args: { CommandLine: "git diff && rm -rf src" } }
  });
  assert.equal(JSON.parse(agySecShell.stdout).decision, "deny");

  const codexPatch = exec(
    "codex",
    {
      hook_event_name: "PreToolUse",
      cwd: root,
      session_id: "unknown-codex",
      tool_name: "apply_patch",
      tool_input: { input: "*** Begin Patch\n*** Update File: src/ok.js\n*** Update File: .swarm/roles.json\n*** End Patch" }
    },
    { SWARM_ROLE: "code-agent" }
  );
  assert.equal(codexPatch.status, 2);
  assert.match(codexPatch.stderr, /Orchestrator/);
});

test("garbage, empty and non-PreToolUse input fail open", (t) => {
  for (const input of ["", "nope"]) {
    const r = spawnSync(process.execPath, [script("agy")], { input, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  const post = { ...payloads.agy(activeRepo(t), "git push"), hookEventName: "PostToolUse" };
  assert.equal(decide("agy", JSON.stringify(post)).verdict, "pass");
});

test("real probe payloads pass through when the swarm is idle", () => {
  const lines = fs.readFileSync(new URL("./fixtures/agy/cli-probe-main-and-subagent.jsonl", import.meta.url), "utf8").trim().split("\n");
  for (const line of lines) {
    const { payload } = JSON.parse(line);
    assert.equal(decide("agy", JSON.stringify({ ...payload, cwd: os.tmpdir(), workspacePaths: [os.tmpdir()] })).verdict, "pass");
  }
});

test("bundle root resolves to the repo root and render handles unknown harness", () => {
  assert.ok(fs.existsSync(path.join(BUNDLE_ROOT, "plugin.json")));
  assert.equal(render("x", { verdict: "deny", reason: "r" }).exitCode, 0);
});

test("hooks.json references only existing scripts and never enforce-tool-policy.mjs", () => {
  const hooksJson = JSON.parse(fs.readFileSync(path.join(BUNDLE_ROOT, "hooks.json"), "utf8"));
  assert.equal(fs.existsSync(path.join(BUNDLE_ROOT, "scripts", "enforce-tool-policy.mjs")), false);
  const commands = [];
  for (const spec of Object.values(hooksJson)) {
    for (const [k, v] of Object.entries(spec)) {
      if (k === "enabled" || !Array.isArray(v)) {
        continue;
      }
      for (const item of v) {
        const list = Array.isArray(item.hooks) ? item.hooks : [item];
        for (const h of list) {
          if (typeof h.command === "string") {
            commands.push(h.command);
          }
        }
      }
    }
  }
  assert.ok(commands.length >= 5);
  for (const cmd of commands) {
    const match = cmd.match(/^node\s+(\.\/scripts\/\S+)/);
    assert.ok(match, `unexpected hook command format: ${cmd}`);
    assert.ok(fs.existsSync(path.join(BUNDLE_ROOT, match[1])), `missing script: ${match[1]}`);
  }
});
