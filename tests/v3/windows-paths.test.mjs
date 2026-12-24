/** Windows has several names for one folder; git gives the long one, the user may be in another. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { run } from "../../scripts/lib/cmd/start.mjs";
import { inspect, withDrivePaths } from "../../scripts/lib/hook-rules.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { cmdLine, runArgv } from "../../scripts/lib/proc.mjs";
import { REPO_ROOT, makeCmdCtx, makeTempDir, makeTestFirstRepo, runSwarmCli, toPosix } from "./helpers.mjs";

const shortName = (dir) => {
  const res = spawnSync("cmd.exe", ["/d", "/s", "/c", `"for %I in ("${dir}") do @echo %~sI"`], { encoding: "utf8", windowsVerbatimArguments: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};

describe("another Windows name of the same folder", { skip: process.platform !== "win32" && "needs Windows file names" }, () => {
  for (const [name, rename] of [["in upper case", (dir) => dir.toUpperCase()], ["as a short name", shortName]]) {
    const setup = (t) => {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t);
      const long = fs.realpathSync.native(repoRoot);
      const cwd = rename(long);
      assert.notEqual(cwd, long, "the fixture must have two names");
      return { long, cwd, planRelDir };
    };

    test(`start works from the repository ${name}`, (t) => {
      const { long, cwd, planRelDir } = setup(t);
      const res = runSwarmCli(["start", path.join(cwd, planRelDir), "--as", "claude", "--json"], { cwd });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      const state = JSON.parse(fs.readFileSync(path.join(long, ".swarm", "current", "run.json"), "utf8"));
      assert.equal(state.planDir, planRelDir);
    });

    test(`start refuses a bundle in the repository ${name}`, async (t) => {
      const { long, cwd, planRelDir } = setup(t);
      const inside = [".swarm", "bundle"];
      fs.cpSync(path.join(REPO_ROOT, "scripts", "schemas"), path.join(long, ...inside, "scripts", "schemas"), { recursive: true });
      const { result } = await run([planRelDir, "--as", "claude", "--json"], makeCmdCtx(long, { bundleRoot: path.join(cwd, ...inside) }));
      assert.equal(result.code, "E_BUNDLE_WRITE", JSON.stringify(result));
    });

    test(`update ends in the repository ${name}`, (t) => {
      const { cwd } = setup(t);
      const home = makeTempDir(t);
      const res = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "swarm.mjs"), "update", "--json"], {
        cwd,
        encoding: "utf8",
        timeout: 20_000,
        env: { ...process.env, HOME: home, USERPROFILE: home }
      });
      assert.equal(res.error, undefined, "update did not end");
      assert.match(JSON.parse(res.stdout).message, /No agent-swarm installation found/);
    });
  }
});

describe("shell commands with Windows paths, read on any system", () => {
  // As the guard passes them on Windows: lower case, with backslashes.
  const opts = { repoRoot: "c:\\w\\repo", protectedRoots: ["D:\\tools\\bundle"], cwd: "c:\\w\\repo\\src" };
  const groups = (command, cwd = opts.cwd) => inspect(withDrivePaths(command), { ...opts, cwd }).hits.map((h) => h.group);

  for (const [command, group] of [
    ["rm -rf ../.swarm", "state"],
    ["rm -rf ..\\.swarm\\current", "state"],
    ['echo x > "C:\\w\\repo\\.swarm\\current\\run.json"', "state"],
    ["echo x > /c/w/repo/.swarm/current/run.json", "state"],
    ["Set-Content C:\\w\\repo\\.claude\\settings.json x", "hookConfig"],
    ["echo x > ../.claude/settings.json", "hookConfig"],
    ["echo x > D:\\tools\\bundle\\scripts\\swarm.mjs", "bundle"],
    ['echo x > "D:\\tools\\bundle\\scripts\\swarm.mjs"', "bundle"],
    ["echo x > /d/tools/bundle/scripts/swarm.mjs", "bundle"],
    ["cd ../.claude && echo x > d:/tools/bundle/a", "bundle"],
    ["Set-Content 'D:\\tools\\bundle\\Đức\\a' x", "bundle"],
    ["Set-Content D:\\tools\\bundle\\@x\\a x", "bundle"],
    ["Remove-Item C:\\w\\repo\\.swarm\\ -Recurse -Force", "state"],
    ["Remove-Item ..\\.swarm\\current\\", "state"],
    ["cd ../.SWARM; rm -rf current", "state"],
    ['git commit -m "docs: \\$(rm -rf .swarm/current) is blocked"', "history"],
    ["rm -rf ../../../../d/tools", null],
    ["rm -rf ../../x/.swarm", null],
    ["echo x > ../README.md", null],
    ["grep -r '\\.swarm\\/current' . > out.txt", null],
    ["sed -i 's/\\.swarm\\/current/x/' README.md", null]
  ]) {
    test(`${command} -> ${group}`, () => assert.deepEqual(groups(command), group ? [group] : []));
  }

  test("a bundle below a folder with a non-ASCII name", () => {
    const { hits } = inspect(withDrivePaths("echo x > 'C:\\Users\\Đức\\b\\a.mjs'"), { repoRoot: "c:\\w", protectedRoots: ["C:\\Users\\Đức\\b"], cwd: "c:\\w" });
    assert.deepEqual(hits.map((h) => h.group), ["bundle"]);
  });

  test("a repository at the root of a drive", () => {
    assert.deepEqual(inspect("rm -rf ../.swarm", { repoRoot: "d:\\", cwd: "d:\\src" }).hits.map((h) => h.group), ["state"]);
  });

  test("elsewhere, a backslash and a drive are ordinary names", () => {
    const state = (command, repoRoot, cwd) => assert.deepEqual(inspect(command, { repoRoot, cwd }).hits.map((h) => h.group), ["state"], command);
    state("rm -rf ../.swarm", "/w/re\\po", "/w/re\\po/src");
    state("cd .swarm && rm -rf x:/../current", "/w/repo", "/w/repo");
  });

  test("a command line for cmd.exe keeps every argument whole, or is refused", () => {
    assert.equal(cmdLine(["npm.cmd", "run", "x"]), 'npm.cmd run x');
    assert.equal(cmdLine(["./node_modules/.bin/x.cmd", "a b"]), '".\\node_modules\\.bin\\x.cmd" "a b"');
    assert.equal(cmdLine(["x.cmd", "C:\\my dir\\", "n"]), 'x.cmd "C:\\my dir\\\\" n');
    assert.equal(cmdLine(["x.cmd", 'x\\"y z']), 'x.cmd "x\\\\""y z"');
    for (const bad of ["a\nb", "%PATH%"]) assert.throws(() => cmdLine(["x.cmd", bad]), { code: "E_PLAN_INVALID" });
  });
});

describe("on Windows", { skip: process.platform !== "win32" && "needs Windows" }, () => {
  test("the hook refuses writes to the run state and the bundle in every spelling", (t) => {
    const { repoRoot } = makeTestFirstRepo(t);
    fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
    const verdict = (command, cwd = repoRoot) =>
      decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd, tool_name: "Bash", tool_input: { command } }), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT }).verdict;
    const gitBash = (p) => toPosix(p).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    for (const file of [path.join(repoRoot, ".swarm", "current", "run.json"), path.join(REPO_ROOT, "scripts", "swarm.mjs")]) {
      for (const spelling of [file, `"${file}"`, `'${file}'`, toPosix(file), gitBash(file)]) assert.equal(verdict(`echo x > ${spelling}`), "deny", spelling);
    }
    assert.equal(verdict("rm -rf ../.swarm", path.join(repoRoot, "src")), "deny");
    for (const command of [`echo x > "${path.join(repoRoot, "src", "a.js")}"`, "echo x > ../README.md", "npm test"]) assert.equal(verdict(command, path.join(repoRoot, "src")), "pass", command);
  });

  test("npm runs, with its exit code and arguments", async (t) => {
    const cwd = makeTempDir(t);
    const out = path.join(cwd, "args.json");
    const args = ["a b", "c&d", "C:\\my dir\\", "n"];
    fs.writeFileSync(path.join(cwd, "x.cjs"), "require('fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2))); process.exit(3);");
    fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ scripts: { x: "node x.cjs" } }));
    assert.deepEqual(await runArgv(["npm", "run", "x", "--", ...args], { cwd, timeoutMs: 60_000 }), { exit: 3, timedOut: false });
    fs.mkdirSync(path.join(cwd, "my bin"));
    fs.writeFileSync(path.join(cwd, "my bin", "x.cmd"), "@exit /b 4\r\n");
    assert.equal((await runArgv(["./my bin/x.cmd"], { cwd, timeoutMs: 60_000 })).exit, 4);
    assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), args);
  });
});
