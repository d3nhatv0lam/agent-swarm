import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_ROOT, decide, render } from "../scripts/lib/run-hook.mjs";

const script = (h) => fileURLToPath(new URL(`../scripts/hook-${h}.mjs`, import.meta.url));

function tempRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-hook-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  spawnSync("git", ["init", "-q", root]);
  fs.mkdirSync(path.join(root, ".swarm"));
  return root;
}

const payloads = {
  agy: (cwd, cmd) => ({ hookEventName: "PreToolUse", cwd, workspacePaths: [cwd], conversationId: "c", toolCall: { id: "1", name: "run_command", args: { CommandLine: cmd } } }),
  claude: (cwd, cmd) => ({ hook_event_name: "PreToolUse", cwd, session_id: "s", tool_name: "Bash", tool_input: { command: cmd } }),
  codex: (cwd, cmd) => ({ hook_event_name: "PreToolUse", cwd, session_id: "s", tool_name: "shell", tool_input: { command: ["bash", "-lc", cmd] } })
};

const cleanEnv = (extra = {}) => {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: "" };
  delete env.SWARM_ROLE;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  return { ...env, ...extra };
};

const exec = (h, payload, env = {}) =>
  spawnSync(process.execPath, [script(h)], { input: JSON.stringify(payload), encoding: "utf8", env: cleanEnv(env) });

for (const h of ["agy", "claude", "codex"]) {
  test(`${h}: pass-through prints nothing and exits 0`, (t) => {
    const r = exec(h, payloads[h](tempRepo(t), "git status"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "");
  });
}

test("agy: ask emits decision JSON", (t) => {
  const r = exec("agy", payloads.agy(tempRepo(t), "git push origin main"));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, "force_ask");
  assert.match(out.reason, /Law #5/);
});

test("claude: deny emits permissionDecision", (t) => {
  const r = exec("claude", payloads.claude(tempRepo(t), "npm publish"));
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("codex: deny exits 2 with reason on stderr", (t) => {
  const r = exec("codex", payloads.codex(tempRepo(t), "git push origin main"));
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /Law #5/);
});

test("garbage, empty and non-PreToolUse input fail open", (t) => {
  for (const input of ["", "nope"]) {
    const r = spawnSync(process.execPath, [script("agy")], { input, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  const post = { ...payloads.agy(tempRepo(t), "git push"), hookEventName: "PostToolUse" };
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
