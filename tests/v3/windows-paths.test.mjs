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

  // Short (8.3) names, as Windows would resolve them; the guard asks the file system.
  const SHORT = { "c:/w/repo/swarm~1": ".swarm", "c:/w/repo/claude~1": ".claude", "c:/w/repo/.claude/settin~1.jso": "settings.json", "c:/w/repo/swarm-~1": "swarm-docs", "d:/tools/bundle~1": "bundle" };
  const longName = (p) => SHORT[p.toLowerCase()] ?? null;
  const read = (command) => inspect(withDrivePaths(command), { ...opts, cwd: "c:\\w\\repo", longName });

  for (const [command, group] of [
    ["rm -rf SWARM~1/current", "state"],
    ["rm -rf swarm~1", "state"],
    ["Remove-Item SWARM~1\\current -Recurse", "state"],
    ["rm -rf src/../SWARM~1/current", "state"],
    ["rm -rf $PWD/SWARM~1/current", "state"],
    ["rm -rf C:\\w\\repo\\SWARM~1\\current", "state"],
    ["rm -rf /c/w/repo/SWARM~1/current", "state"],
    ["cd SWARM~1 && rm -rf current", "state"],
    ["cd src; rm -rf ../SWARM~1/current", "state"],
    ["echo x > SWARM~1/current/run.json", "state"],
    ["dd if=a of=SWARM~1/current/run.json", "state"],
    ["echo x > .claude/SETTIN~1.JSO", "hookConfig"],
    ["cp settings.json CLAUDE~1/", "hookConfig"],
    ["rm -rf D:\\tools\\BUNDLE~1", "bundle"],
    ["Remove-Item .swarm\\current,.swarm\\archive", "state"],
    ["Remove-Item docs\\a,SWARM~1\\current", "state"],
    ["rm docs\\a,.swarm\\current", "state"],
    ["Remove-Item 'docs\\a','.swarm\\current'", "state"],
    ["Remove-Item -Path:.swarm\\current", "state"],
    ["Remove-Item -LiteralPath:'.swarm\\current' -Force:$true", "state"],
    ["Remove-Item -Path:docs\\a,.swarm\\current", "state"],
    ["Set-Content -Path:.claude\\settings.json x", "hookConfig"],
    ["Copy-Item -Destination:.swarm\\current\\run.json -Path:a.json", "state"],
    ["Copy-Item -Destination .swarm\\current\\run.json -Path a.json", "state"],
    ['Remove-Item (".swarm\\current")', "state"],
    ['Remove-Item -Path:(".swarm\\current")', "state"],
    ["Remove-Item @('docs\\a', '.swarm\\current')", "state"],
    ['Remove-Item ".swarm\\current\\"', "state"],
    ['powershell -Command "Remove-Item docs\\a,.swarm\\current"', "state"],
    ["pwsh -c \"Remove-Item ('.swarm\\current')\"", "state"],
    ["pwsh -c Remove-Item docs\\a,.swarm\\current", "state"],
    ['cmd /c "del docs\\a,.swarm\\current"', "state"]
  ]) {
    test(`${command} -> ${group}`, () => assert.ok(read(command).hits.some((h) => h.group === group), JSON.stringify(read(command))));
  }

  // [command, what it writes]: a target too many would refuse a worker in its own lane.
  for (const [command, ...writes] of [
    ["rm -rf SWARM-~1/current", "swarm-docs/current"],
    ["rm -rf OTHER~1/current", "OTHER~1/current"],
    ["cp notes.md CLAUDE~1/", ".claude/notes.md"],
    ["git diff HEAD~1 > out.txt", "out.txt"],
    ["cat SWARM~1/current/run.json"],
    ["Get-Content .swarm\\current\\run.json,.swarm\\current\\sessions.json"],
    ["Remove-Item src\\a.js,src\\b.js", "src/a.js", "src/b.js"],
    ["Remove-Item -Path:src\\a.js -Force:$true", "src/a.js"],
    ["Copy-Item -Path:.swarm\\current\\run.json -Destination:out.json", "out.json"],
    ["Copy-Item -Destination:out.json -Path:.swarm\\current\\run.json", "out.json"],
    ["Set-Content out.txt (Get-Content .swarm\\current\\run.json)", "out.txt"],
    ["(rm src/a.js)", "src/a.js"],
    ["echo $(rm src/a.js)", "src/a.js"],
    ["files=(\"a\" \".swarm/current\"); rm src/a.js", "src/a.js"],
    ["sed -i 1,5d src/a.js", "src/a.js"],
    ["chmod u+x,g+x src/a.sh", "src/a.sh"],
    ["chmod 0755 src/a.sh src/755", "src/a.sh", "src/755"],
    ["chmod -R +x src", "src"],
    ["chmod -x src/a.sh", "src/a.sh"],
    ["chmod --reference=src/b.sh src/a.sh", "src/a.sh"],
    ["touch src/a,b.txt", "src/a,b.txt"],
    ["echo x > src/a,b.txt", "src/a,b.txt"],
    ["cp --preserve=mode,timestamps src/a src/b", "src/b"],
    ["rm -rf src/{a,b}", "src/{a,b}"],
    ["rm -rf src/{a,{b,c}}", "src/{a,{b,c}}"],
    ["rm \"src/a,.swarm/current\"", "src/a,.swarm/current"],
    ["rm \"src/a (1).js\"", "src/a (1).js"],
    ["echo \"say \\\"hi\\\" > .swarm/current\""],
    ["echo \"rm (\\\".swarm/current\\\"), done\""]
  ]) {
    test(`${command} is not refused`, () => {
      const res = read(command);
      assert.deepEqual([res.hits, res.writes], [[], writes]);
    });
  }

  test("a long command with open quotes is read well within the hook timeout", () => {
    const start = performance.now();
    read('"\\\\'.repeat(40_000));
    read('"\\'.repeat(40_000));
    assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
  });

  test("a command keeps its commas in the refusal text", () => {
    assert.deepEqual(read("git commit -m a,b").hits.map((h) => h.argv), [["git", "commit", "-m", "a,b"]]);
  });

  test("elsewhere, a short name is an ordinary name", () => {
    assert.deepEqual(inspect("rm -rf SWARM~1/current", { repoRoot: "/w/repo", cwd: "/w/repo", longName: () => ".swarm" }).hits, []);
  });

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

  test("the hook refuses short names and PowerShell lists, and nothing beside them", (t) => {
    const { repoRoot } = makeTestFirstRepo(t);
    const swarm = path.join(repoRoot, ".swarm"), docs = path.join(repoRoot, "swarm-documents");
    for (const dir of [swarm, docs]) fs.mkdirSync(path.join(dir, "current"), { recursive: true });
    const short = path.basename(shortName(swarm)), other = path.basename(shortName(docs));
    assert.match(short, /~\d/, "the drive must make short names");
    assert.match(other, /~\d/);
    const verdict = (command, tool_name = "Bash") =>
      decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: repoRoot, tool_name, tool_input: { command } }), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT }).verdict;
    for (const command of [`rm -rf ${short}/current`, `cd ${short} && rm -rf current`, `Remove-Item ${short}\\current`, "Remove-Item -Path:.swarm\\current"]) assert.equal(verdict(command), "deny", command);
    for (const command of ["Remove-Item docs\\a,.swarm\\current", 'Remove-Item (".swarm\\current")']) assert.equal(verdict(command, "PowerShell"), "deny", command);
    fs.rmSync(path.join(swarm, "current"), { recursive: true }); // no run: only the protected paths are judged
    assert.equal(verdict(`rm -rf ${short}/current`), "deny");
    assert.equal(verdict("Remove-Item docs\\a,.swarm\\current", "PowerShell"), "deny");
    for (const command of [`rm -rf ${other}/current`, "git diff HEAD~1 > out.txt", "Remove-Item -Path:src\\a.js", "sed -i 1,5d src/a.js"]) assert.equal(verdict(command), "pass", command);
    for (const command of ["Remove-Item src\\a.js,src\\b.js", 'Remove-Item ("src\\a.js")']) assert.equal(verdict(command, "PowerShell"), "pass", command);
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
