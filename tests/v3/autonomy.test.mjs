/** The `autonomy` key in .swarm/config.json (docs/specs/2026-12-23-autonomy, plan 01: TC-01 to TC-06 and TC-12). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { readConfig } from "../../scripts/lib/schema.mjs";
import { REPO_ROOT, gitRun, makeTempDir, makeTestFirstRepo, runSwarmCli, seedClosable } from "./helpers.mjs";

const EXPLANATION = "whether agents commit, merge groups, push the feature branch and open a draft PR without asking";
const configFile = (root) => path.join(root, ".swarm", "config.json");
const configText = (o = {}) => JSON.stringify({ schema: "d3n-swarm/config@1", ...o }, null, 2);

/** Verdict of the real hook entry. extra.agent_type makes it a subagent. */
const hook = (root, tool_name, tool_input, extra = {}) =>
  decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", permission_mode: "default", cwd: root, tool_name, tool_input, ...extra }), {
    env: { CLAUDE_PROJECT_DIR: root },
    bundleRoot: REPO_ROOT
  });
const propose = (root, content, extra) => hook(root, "Write", { file_path: configFile(root), content }, extra);
const CODE_AGENT = { agent_id: "a-code-agent", agent_type: "code-agent" };

function startRun(cwd, planRelDir) {
  const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd });
  assert.equal(res.status, 0, res.stdout || res.stderr);
  return res.json.token;
}

describe("autonomy setting", () => {
  test("AC-1 (TC-01): only manual, auto and full are valid", (t) => {
    const { repoRoot } = makeTestFirstRepo(t);
    const read = (o) => {
      fs.writeFileSync(configFile(repoRoot), configText(o));
      return readConfig(resolveRun(repoRoot), { bundleRoot: REPO_ROOT });
    };
    for (const autonomy of ["manual", "auto", "full"]) {
      const res = read({ autonomy });
      assert.equal(res.status, "ok", `${autonomy}: ${JSON.stringify(res.errors)}`);
      assert.equal(res.config.autonomy, autonomy);
    }
    assert.equal(read({}).status, "ok");
    for (const autonomy of ["AUTO", "FULL", "", true, null]) assert.equal(read({ autonomy }).status, "invalid", JSON.stringify(autonomy));
  });

  test("AC-2 (TC-02): the main session is asked with old value, new value and explanation; a subagent is denied", (t) => {
    const { repoRoot } = makeTestFirstRepo(t);
    const rows = [
      [{}, { autonomy: "auto" }, 'autonomy (none) -> "auto"'],
      [{ autonomy: "manual" }, { autonomy: "auto" }, 'autonomy "manual" -> "auto"'],
      [{ autonomy: "auto" }, {}, 'autonomy "auto" -> (none)']
    ];
    for (const [before, after, change] of rows) {
      fs.writeFileSync(configFile(repoRoot), configText(before));
      const asked = propose(repoRoot, configText(after));
      assert.equal(asked.verdict, "ask", asked.reason);
      for (const text of [change, EXPLANATION]) assert.ok(asked.reason.includes(text), `${asked.reason} should mention ${text}`);
      const denied = propose(repoRoot, configText(after), CODE_AGENT);
      assert.equal(denied.verdict, "deny", denied.reason);
      assert.match(denied.reason, /main session/);
    }
  });

  // docs/specs/2026-12-25-autonomy-full, plan 01.
  test("AC-1 (TC-01, full): the question for a config edit names what full allows", (t) => {
    const { repoRoot } = makeTestFirstRepo(t);
    fs.writeFileSync(configFile(repoRoot), configText({ autonomy: "auto" }));
    const asked = propose(repoRoot, configText({ autonomy: "full" }));
    assert.equal(asked.verdict, "ask", asked.reason);
    assert.ok(asked.reason.includes('autonomy "auto" -> "full"'), asked.reason);
    const added = asked.reason.split(EXPLANATION)[1];
    assert.equal(typeof added, "string", `the present sentence stays: ${asked.reason}`);
    // With "full", `finish` can merge and release (contracts.md, INV-04).
    for (const word of [/\bfull\b/, /\bmerg/, /\breleas/]) assert.match(added, word);
  });

  test("AC-2, AC-6 (TC-02, TC-12): with auto, a run still blocks commit, push and changes to the setting", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const commands = ["git commit -m x", "git push origin feat/x"];
    for (const command of commands) assert.equal(hook(repoRoot, "Bash", { command }).verdict, "pass", `idle: ${command}`);
    startRun(repoRoot, planRelDir);
    for (const extra of [{}, CODE_AGENT]) {
      const who = extra.agent_type ?? "main session";
      for (const command of commands) {
        const res = hook(repoRoot, "Bash", { command }, extra);
        assert.equal(res.verdict, "deny", `${who}: ${command} -> ${res.reason}`);
      }
    }
    for (const autonomy of ["manual", "auto"]) {
      fs.writeFileSync(configFile(repoRoot), configText({ autonomy }));
      const res = propose(repoRoot, configText({ autonomy: autonomy === "auto" ? "manual" : "auto" }));
      assert.equal(res.verdict, "deny", res.reason);
      assert.match(res.reason, /during a run/);
    }
  });

  test("AC-1, AC-3 (TC-03, TC-04, TC-06): close reports the value the config has at that moment", async (t) => {
    // One closable run started under "auto"; each case closes its own copy.
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const token = startRun(repoRoot, planRelDir);
    seedClosable(repoRoot, token);
    const copies = makeTempDir(t);
    let n = 0;
    const closeWith = (text, ...flags) => {
      const root = path.join(copies, String(n++));
      fs.cpSync(repoRoot, root, { recursive: true });
      const setConfig = (c) => (c === null ? fs.rmSync(configFile(root)) : fs.writeFileSync(configFile(root), c));
      const close = () => runSwarmCli(["close", "--token", token, ...flags], { cwd: root });
      setConfig(text);
      return { root, setConfig, close, res: close() };
    };

    for (const [name, text, expected] of [
      ["auto", configText({ autonomy: "auto" }), "auto"],
      ["manual, changed after start", configText({ autonomy: "manual" }), "manual"],
      ["no key", configText(), "manual"],
      ["no config", null, "manual"]
    ]) {
      await t.test(`${name} -> ${expected}`, () => {
        const { res } = closeWith(text, "--json");
        assert.equal(res.status, 0, res.stdout || res.stderr);
        assert.equal(res.json.autonomy, expected);
      });
    }

    await t.test("plain text prints it after handover", () => {
      const { res } = closeWith(configText({ autonomy: "auto" }));
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.match(res.stdout, /^handover: .+\nautonomy: auto$/m);
    });

    for (const [name, text] of [["broken JSON", "{"], ["AUTO", configText({ autonomy: "AUTO" })]]) {
      await t.test(`${name} -> E_PLAN_INVALID and the run stays open`, () => {
        const { root, setConfig, close, res } = closeWith(text, "--json");
        assert.notEqual(res.status, 0);
        assert.equal(res.json.code, "E_PLAN_INVALID");
        const runFile = path.join(".swarm", "current", "run.json");
        assert.equal(fs.readFileSync(path.join(root, runFile), "utf8"), fs.readFileSync(path.join(repoRoot, runFile), "utf8"));
        setConfig(configText({ autonomy: "auto" }));
        assert.equal(close().json?.autonomy, "auto", "the same run closes once the config is fixed");
      });
    }
  });

  test("AC-3 (TC-05): close in a linked worktree without a config uses the primary checkout's value", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    const token = startRun(wt, planRelDir);
    seedClosable(wt, token);
    assert.equal(fs.existsSync(configFile(wt)), false);
    const res = runSwarmCli(["close", "--token", token, "--json"], { cwd: wt });
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.equal(res.json.autonomy, "auto");
  });
});
