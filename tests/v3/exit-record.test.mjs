/** How workers are told to write exit.md (C-02), and the hook rule behind it. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { REPO_ROOT, loadModels, makePlanObject, makeTempDir, makeTestFirstRepo, runSwarmCli, seedRed } from "./helpers.mjs";

// Copied from C-02 in docs/specs/2026-12-24-backlog-batch/contracts.md, never read from the code.
const SENTENCE =
  "Create it with your file-writing or file-editing tool, never with a shell command (no `cat >`, `tee`, `touch` or heredoc), because a shell write there can be refused. Without such a tool, put the record in your final reply.";
const HARNESS_TOOLS = /Write|write_file|apply_patch/;
const WORKERS = [["t-test", "test-agent"], ["t-code", "code-agent"], ["t-docs", "docs-agent"]];
const exitPath = (id) => `.swarm/current/tasks/${id}/exit.md`;

function startRun(t, as) {
  const task = (id, role, globs) => ({ id, role, globs, weight: "normal", deps: id === "t-test" ? [] : ["t-test"], acs: ["AC-1"] });
  const plan = makePlanObject({
    tasks: [task("t-test", "test-agent", ["tests/**"]), task("t-code", "code-agent", ["src/**"]), task("t-docs", "docs-agent", ["docs/guide/**"])]
  });
  const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
  const started = runSwarmCli(["start", planRelDir, "--as", as, "--json"], { cwd: repoRoot });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  return { repoRoot, token: started.json.token };
}

describe("exit record text in the task brief", () => {
  test("AC-1 / TC-01 / TC-05: plain-text brief puts the sentence on the line after the bare path, for every worker role", (t) => {
    const { repoRoot } = startRun(t, "claude");
    for (const [id, role] of WORKERS) {
      const res = runSwarmCli(["task", "brief", id], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stderr);
      const lines = res.stdout.split("\n");
      assert.equal(lines[lines.indexOf("## role") + 1], role);
      const at = lines.indexOf("## exitRecord");
      assert.ok(at >= 0, `${role}: no ## exitRecord heading`);
      assert.equal(lines[at + 1], exitPath(id), `${role}: path line`);
      assert.equal(lines[at + 2], SENTENCE, `${role}: sentence line`);
      assert.equal(lines.slice(at + 1).find((l) => l.startsWith("## ")), "## rules", `${role}: next heading`);
      assert.doesNotMatch(res.stdout, HARNESS_TOOLS, `${role}: brief names a tool of one harness`);
    }
  });

  test("AC-2 / TC-02: --json keeps exitRecord as the bare path and the same keys", (t) => {
    const { repoRoot } = startRun(t, "claude");
    const keys = ["acs", "contractNotes", "contracts", "deps", "exitRecord", "globs", "ok", "role", "rules", "state", "task", "testFiles", "weight"];
    for (const [id, role] of WORKERS) {
      const res = runSwarmCli(["task", "brief", id, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json.role, role);
      assert.equal(res.json.exitRecord, exitPath(id));
      assert.deepEqual(Object.keys(res.json).sort(), keys, role);
    }
  });
});

describe("exit record text in the worker roles", () => {
  const exitSection = (text) => text.split(/^## Exit Record$/m)[1]?.split(/^## /m)[0] ?? "";

  for (const [, role] of WORKERS) {
    test(`AC-3 / TC-03 / TC-05: agents/${role}.md has the sentence once, under ## Exit Record, after the path instruction`, () => {
      const text = fs.readFileSync(path.join(REPO_ROOT, "agents", `${role}.md`), "utf8").replace(/\r\n/g, "\n");
      assert.equal(text.split(SENTENCE).length - 1, 1, "occurrences in the file");
      const section = exitSection(text);
      const intro = section.indexOf("Write your concise exit record to the path given in your brief");
      assert.ok(intro >= 0, "path instruction missing from ## Exit Record");
      assert.ok(section.indexOf(SENTENCE) > intro, "sentence must follow the path instruction inside ## Exit Record");
    });
  }

  for (const [target, fileOf] of [
    ["claude", (role) => [".claude", "agents", `${role}.md`]],
    ["codex", (role) => [".codex", "agents", `${role.replace(/-/g, "_")}.toml`]]
  ]) {
    test(`AC-3 / TC-04: exported ${target} worker roles contain the sentence unchanged`, (t) => {
      const outDir = makeTempDir(t);
      exportAdapters({ target, outDir });
      for (const [, role] of WORKERS) {
        const text = fs.readFileSync(path.join(outDir, ...fileOf(role)), "utf8");
        assert.equal(text.split(SENTENCE).length - 1, 1, `${target} ${role}`);
      }
    });
  }
});

describe("AC-4 / TC-06: the hook rule for exit.md", () => {
  const env = (repoRoot) => ({ CLAUDE_PROJECT_DIR: repoRoot });
  const agy = (repoRoot, conversationId, rest) => ({
    hookEventName: "PreToolUse",
    conversationId,
    rootConversationId: "root-agy-1",
    cwd: repoRoot,
    workspacePaths: [repoRoot],
    ...rest
  });
  const claudeLike = (repoRoot, tool_name, tool_input) => ({
    hook_event_name: "PreToolUse",
    session_id: "s",
    agent_id: "a-code",
    agent_type: "code-agent",
    cwd: repoRoot,
    tool_name,
    tool_input
  });
  const payloads = {
    claude: {
      shell: (root, command) => claudeLike(root, "Bash", { command }),
      file: (root, rel) => claudeLike(root, "Write", { file_path: path.join(root, rel), content: "x\n" })
    },
    agy: {
      shell: (root, command) => agy(root, "child-code", { toolCall: { name: "run_command", args: { CommandLine: command } } }),
      file: (root, rel) => agy(root, "child-code", { toolCall: { name: "write_file", args: { Path: path.join(root, rel), Content: "x\n" } } })
    },
    codex: {
      shell: (root, command) => claudeLike(root, "Bash", { command }),
      file: (root, rel) => claudeLike(root, "apply_patch", { input: `*** Begin Patch\n*** Add File: ${rel}\n+x\n*** End Patch` })
    }
  };

  for (const harness of ["claude", "agy", "codex"]) {
    test(`[${harness}] shell writes to the running task's exit.md are denied, the file tool is not`, (t) => {
      const { repoRoot, token } = startRun(t, harness);
      seedRed(repoRoot, token);
      const model = loadModels(REPO_ROOT).weights.normal[0].model;
      const started = runSwarmCli(["task", "start", "t-code", "--model", model, "--token", token, "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const hook = (payload) => decide(harness, JSON.stringify(payload), { env: env(repoRoot), bundleRoot: REPO_ROOT });
      if (harness === "agy") {
        const spawned = hook(agy(repoRoot, "root-agy-1", {
          hookEventName: "PostToolUse",
          toolCall: { name: "invoke_subagent", args: { TypeName: "code-agent" } },
          result: { conversationId: "child-code" }
        }));
        assert.equal(spawned.verdict, "pass");
      }
      const own = exitPath("t-code");
      // Control: this session may write by shell inside its globs, so a deny below comes from the target.
      const control = hook(payloads[harness].shell(repoRoot, "echo x > src/a.js"));
      assert.equal(control.verdict, "pass", control.reason);
      for (const command of [`cat > ${own}`, `echo x | tee ${own}`, `touch ${own}`, `cat <<'EOF' > ${own}\nTOUCHED: none\nEOF`]) {
        const res = hook(payloads[harness].shell(repoRoot, command));
        assert.equal(res.verdict, "deny", `${command} -> ${JSON.stringify(res)}`);
        assert.match(res.reason, /\[E_STATE_WRITE\]/, command);
      }
      const file = hook(payloads[harness].file(repoRoot, own));
      assert.notEqual(file.verdict, "deny", file.reason);
    });
  }

  // docs-agent has no shell, so the file tool is its only way to write the record.
  for (const [id, role] of WORKERS.filter(([, r]) => r !== "code-agent")) {
    test(`the file tool may write the exit.md of a running ${role} task`, (t) => {
      const { repoRoot, token } = startRun(t, "claude");
      if (id !== "t-test") seedRed(repoRoot, token);
      const model = loadModels(REPO_ROOT).weights.normal[0].model;
      const started = runSwarmCli(["task", "start", id, "--model", model, "--token", token, "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const write = (rel) =>
        decide("claude", JSON.stringify({ ...payloads.claude.file(repoRoot, rel), agent_type: role }), { env: env(repoRoot), bundleRoot: REPO_ROOT });
      const own = write(exitPath(id));
      assert.equal(own.verdict, "pass", own.reason);
      assert.equal(write("src/a.js").verdict, "deny", "control: the role is limited to its own files");
    });
  }
});
