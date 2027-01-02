/** `d3n-swarm try` runs a command in a throwaway copy, and the hook lets reviewers use it and nothing else. */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inspect } from "../../scripts/lib/hook-rules.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, makeTestFirstRepo, runSwarmCli } from "./helpers.mjs";

const { repoRoot, planRelDir } = makeTestFirstRepo({ after }, {
  extraFiles: { "package.json": "{}\n", "data.txt": "real\n", "gone.txt": "x\n", ".gitignore": "node_modules\nsecret.env\n.swarm/\n" }
});
fs.rmSync(path.join(repoRoot, "gone.txt"));
fs.writeFileSync(path.join(repoRoot, "new.txt"), "untracked\n");
fs.writeFileSync(path.join(repoRoot, "secret.env"), "KEY=1\n");
fs.mkdirSync(path.join(repoRoot, "node_modules/dep"), { recursive: true });
fs.writeFileSync(path.join(repoRoot, "node_modules/dep/index.js"), "module.exports = 'dep';\n");

const tryRun = (args, opts = {}) => spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts/swarm.mjs"), "try", ...args], { cwd: repoRoot, encoding: "utf8", ...opts });
const node = (code, opts) => {
  const res = tryRun(["--json", "--", process.execPath, "-e", code], opts);
  return { status: res.status, ...JSON.parse(res.stdout) };
};

describe("try: the copy", () => {
  test("holds tracked and new files and installed packages, but no ignored or deleted file and no run state", () => {
    fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
    const res = node("const fs=require('fs');console.log(JSON.stringify([process.cwd(),require('dep'),fs.readFileSync('new.txt','utf8'),...['secret.env','gone.txt','.swarm','.git'].map(f=>fs.existsSync(f))]))");
    const [cwd, ...rest] = JSON.parse(res.output);
    assert.deepEqual(rest, ["dep", "untracked\n", false, false, false, false]);
    assert.notEqual(fs.realpathSync(os.tmpdir()), cwd);
    assert.equal(fs.existsSync(cwd), false, "the copy is gone");
  });

  test("a write stays in the copy; one through an absolute path is reported", () => {
    const own = node("require('fs').writeFileSync('data.txt','changed')");
    assert.deepEqual([own.status, own.repoChanged], [0, false]);
    assert.equal(fs.readFileSync(path.join(repoRoot, "data.txt"), "utf8"), "real\n");
    const real = path.join(repoRoot, "data.txt");
    const outside = node(`require('fs').writeFileSync(${JSON.stringify(real)},'changed')`);
    fs.writeFileSync(real, "real\n");
    assert.deepEqual([outside.status, outside.exit, outside.repoChanged], [1, 0, true]);
  });

  test("passes stdin, the exit code and a `--json` of the command itself", () => {
    const res = tryRun(["--", process.execPath, "-", "--json"], { input: "console.log(process.argv[2]); process.exit(3)" });
    assert.equal(res.status, 3);
    assert.equal(res.stdout, "--json\nexit: 3\n");
  });

  test("a program that does not exist, and a wrong call", () => {
    const res = tryRun(["--", "no-such-program-x"]);
    assert.equal(res.status, 127);
    assert.match(res.stdout, /program not found: no-such-program-x/);
    for (const args of [[], ["--"], ["node", "-v"], ["--x", "--", "node"]]) assert.equal(tryRun(args).status, 64, args.join(" "));
  });

  test("keeps its own rules for the reviewers: they may run the program only through try", () => {
    for (const role of ["spec-reviewer", "quality-reviewer", "security-agent"]) {
      const text = fs.readFileSync(path.join(REPO_ROOT, `agents/${role}.md`), "utf8");
      assert.match(text, /`d3n-swarm try -- <program> \[args\]`/, role);
      assert.doesNotMatch(text, /You cannot run tests/, role);
    }
  });

  test("stops a server that the command left running", { skip: process.platform === "win32" }, async () => {
    const res = node("const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{stdio:'ignore'});c.unref();console.log(c.pid)");
    const pid = Number(res.output);
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(pid, 0);
        // a zombie that nobody has collected yet has ended too
        if (process.platform === "linux" && /^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"))) return;
      } catch {
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    process.kill(pid);
    assert.fail("the server still runs");
  });
});

describe("try: the hook", () => {
  const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: makeStartable() });
  function makeStartable() {
    const git = (...a) => spawnSync("git", a, { cwd: repoRoot });
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x");
    return repoRoot;
  }
  const judge = (command, role) => decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", agent_id: "a", agent_type: role, cwd: repoRoot, tool_name: "Bash", tool_input: { command } }), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT });
  const ROLES = ["spec-reviewer", "quality-reviewer", "security-agent"];

  test("the run started", () => assert.equal(started.status, 0, started.stdout || started.stderr));

  for (const command of [
    "d3n-swarm try -- npm test", "d3n-swarm try -- node -e 'require(\"fs\").writeFileSync(\"a\", \"$(x)\"); f()'", "d3n-swarm try -- sh -c 'echo x > src/b; rm -rf data; node a.js'",
    "d3n-swarm try -- node --input-type=module - <<'EOF'\nimport fs from 'node:fs';\nfs.writeFileSync('a', `${1}`); // $(x) > b\nEOF"
  ]) test(`passes: ${command.split("\n")[0]}`, () => {
    for (const role of ROLES) {
      const res = judge(command, role);
      assert.equal(res.verdict, "pass", `${role}: ${res.reason}`);
    }
  });

  for (const command of [
    "d3n-swarm try -- npm publish", "d3n-swarm try -- sh -c 'git push origin main'", `d3n-swarm try -- sh -c 'echo x > ${repoRoot}/src/b'`, "d3n-swarm try -- node a.js > src/b",
    `d3n-swarm try -- rm -rf ${repoRoot}/.swarm/current`, "d3n-swarm try node a.js", "node a.js", "npm test", "d3n-swarm try -- node a.js; rm b", "PATH=. d3n-swarm try -- node a.js", "d3n-swarm close --token x"
  ]) test(`refused: ${command.replace(repoRoot, "<repo>")}`, () => {
    for (const role of ROLES) assert.equal(judge(command, role).verdict, "deny", role);
  });

  test("a relative write in the copy is none in the repo, and the hits of the command stay", () => {
    assert.deepEqual(inspect("d3n-swarm try -- sh -c 'echo x > a; cd b && rm c'", { repoRoot: "/r", cwd: "/r" }).writes, []);
    assert.deepEqual(inspect("d3n-swarm try -- sh -c 'rm ../../r/a'", { repoRoot: "/r", cwd: "/r" }).writes.length, 1);
    assert.deepEqual(inspect("d3n-swarm try -- npm publish", { repoRoot: "/r", cwd: "/r" }).hits.map((h) => h.group), ["publish"]);
  });
});
