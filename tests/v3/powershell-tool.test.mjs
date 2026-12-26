/** Commands of the Claude `PowerShell` tool get the verdict that the same act gets through `Bash` (contracts C-01, C-02). */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as guard from "../../scripts/lib/guard-v3.mjs"; // `inspectEntry` may be missing: only its own tests fail then
import { decide } from "../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, budget, loadModels, makePlanObject, makeTempRepo, makeTestFirstRepo, runSwarmCli } from "./helpers.mjs";

const WIN = process.platform === "win32";
const STATE = "E_STATE_WRITE", BUNDLE = "E_BUNDLE_WRITE", PUBLISH = "E_PUBLISH_BLOCKED", HISTORY = "E_HEAD_MOVED", LANE = "E_OUT_OF_SCOPE";

/** "pass", or the error code of the refusal, so that a refusal by the wrong rule is seen too. */
function judge(repoRoot, command, { tool = "PowerShell", role = null, cwd = repoRoot, bundleRoot = REPO_ROOT } = {}) {
  const payload = { hook_event_name: "PreToolUse", session_id: "s", ...(role ? { agent_id: "a", agent_type: role } : {}), cwd, tool_name: tool, tool_input: { command } };
  const res = decide("claude", JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot });
  return res.verdict === "deny" ? /\[(E_\w+)\]/.exec(res.reason)[1] : res.verdict;
}

/** A repo with a run in which a code-agent works in `lane`. */
function startLane(lane) {
  const { repoRoot, planRelDir } = makeTempRepo({ after }, { plan: makePlanObject({ tasks: [{ id: "t-1", role: "code-agent", globs: [lane], weight: "normal", deps: [], acs: ["AC-1"] }] }) });
  const cli = (...args) => {
    const res = runSwarmCli([...args, "--json"], { cwd: repoRoot });
    assert.equal(res.status, 0, res.stdout || res.stderr);
    return res.json;
  };
  const { token } = cli("start", planRelDir, "--as", "claude");
  cli("task", "start", "t-1", "--model", loadModels(REPO_ROOT).weights.normal[0].model, "--token", token);
  return repoRoot;
}

const idle = makeTempRepo({ after }).repoRoot;
fs.mkdirSync(path.join(idle, ".swarm", "archive"), { recursive: true });
const run = startLane("src/**");
const narrow = startLane("src/lib/**");

/** Rows of [command, expected verdict]. */
const table = (rows, repo, opts) => {
  for (const [command, expected] of rows) test(`${JSON.stringify(command)} -> ${expected}`, () => assert.equal(judge(repo(), command, opts), expected));
};
const outside = () => idle, during = () => run;
const worker = { role: "code-agent" };

describe("AC-3 / TC-03: the PowerShell tool gets the verdict of Bash", () => {
  for (const [powershell, bash, expected, repo = outside] of [
    ["Remove-Item .swarm\\archive -Recurse", "rm -rf .swarm/archive", STATE],
    ["Remove-Item docs\\archive -Recurse", "rm -rf docs/archive", "pass"],
    ["Set-Content .claude\\settings.json x", "echo x > .claude/settings.json", BUNDLE],
    ["Set-Content .vscode\\settings.json x", "echo x > .vscode/settings.json", "pass"],
    ["git push origin main", "git push origin main", PUBLISH],
    ["git push origin feat/x", "git push origin feat/x", "pass"],
    ["$env:AGENT_SWARM_ALLOW_PUBLISH=1", "export AGENT_SWARM_ALLOW_PUBLISH=1", PUBLISH],
    ["$env:OTHER=1", "export OTHER=1", "pass"],
    ["git commit -m x", "git commit -m x", HISTORY, during],
    ["git commit -m x", "git commit -m x", "pass"],
    ["git log -1", "git log -1", "pass", during],
    ["npm install x", "npm install x", PUBLISH, during],
    ["npm install x", "npm install x", "pass"],
    ["npm ci", "npm ci", "pass", during],
    ["d3n-swarm update", "d3n-swarm update", BUNDLE, during],
    ["d3n-swarm status", "d3n-swarm status", "pass", during]
  ]) {
    test(`${powershell} -> ${expected}${repo === during ? " during a run" : ""}`, () => {
      assert.equal(judge(repo(), bash, { tool: "Bash" }), expected, "through Bash");
      assert.equal(judge(repo(), powershell), expected, "through PowerShell");
    });
  }

  // Every place in which PowerShell runs a command, with refused commands and their harmless twins.
  for (const [label, wrap] of [
    ["an assignment", (c) => `$r = ${c}`],
    ["the call operator", (c) => `& ${c}`],
    ["try", (c) => `try { ${c} } catch {}`],
    ["if", (c) => `if ($x) { ${c} }`],
    ["ForEach-Object", (c) => `1..3 | ForEach-Object { ${c} }`],
    ["%", (c) => `1..3 | % { ${c} }`],
    ["Invoke-Expression", (c) => `Invoke-Expression '${c}'`],
    ["iex", (c) => `iex '${c}'`],
    ["iex with double quotes", (c) => `iex "${c}"`],
    ["a block comment before it", (c) => `<# note #> ${c}`],
    ["a block comment of two lines before it", (c) => `<# it's\na "note #>\n${c}`],
    ["a folder that ends in a backslash before it", (c) => `Set-Location "C:\\my dir\\"; ${c}`],
    ["nested pwsh", (c) => `pwsh -Command "${c}"`],
    ["a subexpression in a string", (c) => `Write-Output "$(${c})"`]
  ]) {
    test(`a command in ${label} is judged`, () => {
      assert.equal(judge(idle, wrap("git push origin main")), PUBLISH);
      assert.equal(judge(idle, wrap("git push origin feat/x")), "pass");
      if (label.startsWith("a folder")) return; // the relative path below would be in that folder
      assert.equal(judge(idle, wrap("Remove-Item .swarm\\archive")), STATE);
      assert.equal(judge(idle, wrap("Remove-Item docs\\archive")), "pass");
    });
  }

  table([
    ["npm test | Tee-Object .swarm\\current\\run.json", STATE],
    ["npm test | Tee-Object -FilePath .swarm\\current\\run.json", STATE],
    ["npm test | Tee-Object out.log", "pass"],
    ["npm test > .swarm\\current\\run.json", STATE],
    ["npm test *> .swarm\\current\\run.json", STATE],
    ["npm test > out.log", "pass"],
    ["Push-Location .swarm; Remove-Item current", STATE],
    ["Push-Location docs; Remove-Item current", "pass"],
    ["sl .swarm; Remove-Item current", STATE],
    ["sl docs; Remove-Item current", "pass"],
    ["Set-Location .swarm; Remove-Item current", STATE],
    ["Set-Location docs; Remove-Item current", "pass"],
    ["${env:AGENT_SWARM_ALLOW_PUBLISH}=1", PUBLISH],
    ["${env:OTHER}=1", "pass"],
    ["$env:AGENT_SWARM_ALLOW_PUBLISH = '1'; git push origin feat/x", PUBLISH],
    ["Set-Item Env:AGENT_SWARM_ALLOW_PUBLISH 1", PUBLISH],
    ["Set-Item -Path Env:AGENT_SWARM_ALLOW_PUBLISH -Value 1", PUBLISH],
    ["Set-Item Env:OTHER 1", "pass"],
    ["Remove-Item docs\\a,.swarm\\current", STATE],
    ["Remove-Item docs\\a, .swarm\\current", STATE],
    ["Remove-Item docs\\a,docs\\b", "pass"],
    ['Remove-Item (".swarm\\current")', STATE],
    ['Remove-Item ("docs\\current")', "pass"],
    ["Remove-Item @('docs\\a', '.swarm\\current')", STATE],
    ["Remove-Item @('docs\\a', 'docs\\b')", "pass"],
    ["GIT push origin main", PUBLISH],
    ["GIT push origin feat/x", "pass"],
    ["IEX 'git push origin main'", PUBLISH],
    ["IEX 'git push origin feat/x'", "pass"],
    ["foreach ($x in git push origin main) {}", PUBLISH],
    ["foreach ($x in git push origin feat/x) {}", "pass"],
    [". 'git' push origin main", PUBLISH],
    [". 'git' push origin feat/x", "pass"],
    ["$a, $env:AGENT_SWARM_ALLOW_PUBLISH = 0, 1", PUBLISH],
    ["$a, $env:OTHER = 0, 1", "pass"],
    ["New-Item Env:AGENT_SWARM_ALLOW_PUBLISH -Value 1", PUBLISH],
    ["Remove-Item Env:AGENT_SWARM_ALLOW_PUBLISH", "pass"], // takes the permission away
    ["Set-Location -Path:.swarm; Remove-Item current", STATE],
    ["Set-Location -Path:docs; Remove-Item current", "pass"],
    ["iex 'cd .swarm'; Remove-Item current", STATE],
    ["iex 'cd docs'; Remove-Item current", "pass"],
    ["bash -c 'rm -rf .swarm/current'", STATE],
    ["bash -c 'rm -rf docs/current'", "pass"],
    ["<# git push origin main #> git status", "pass"],
    ["# git push origin main\ngit status", "pass"]
  ], outside);

  test("a bundle under /d on Linux is a folder, not a drive", { skip: WIN && "/d is a drive in Git Bash" }, () => {
    const bundleRoot = "/d/tools/bundle";
    assert.equal(judge(idle, "Set-Content /d/tools/bundle/scripts/swarm.mjs x", { bundleRoot }), BUNDLE);
    assert.equal(judge(idle, "Set-Content /d/tools/other/scripts/swarm.mjs x", { bundleRoot }), "pass");
  });

  test("pwsh text inside Bash on Linux keeps the reading of 0.5.1", { skip: WIN && "Windows reads it as PowerShell" }, () => {
    assert.equal(judge(idle, "pwsh -c 'Remove-Item .swarm\\current'", { tool: "Bash" }), "pass");
    assert.equal(judge(idle, "pwsh -c 'Remove-Item .swarm/current'", { tool: "Bash" }), STATE);
  });
});

describe("AC-3 / TC-04: ordinary PowerShell commands pass", () => {
  const rows = [
    ["Get-Content .swarm\\current\\run.json", "pass"],
    ["npm test; if ($LASTEXITCODE) { exit 1 }", "pass"],
    ["Get-ChildItem src | Select-Object -First 5", "pass"],
    ["npm test 2>$null", "pass"],
    ["npm test 2>&1", "pass"],
    ["npm test > $null", "pass"]
  ];
  table([["git diff HEAD~1 | Out-File out.txt", "pass"], ...rows], outside);
  describe("for a worker during a run", () => table([
    ["git diff HEAD~1 | Out-File src\\out.txt", "pass"],
    ["git diff HEAD~1 | Out-File out.txt", LANE],
    ...rows
  ], during, worker));
});

describe("AC-4 / TC-05: backticks, doubled quotes and here-strings", () => {
  table([
    ['Write-Output "a`n"; Remove-Item .swarm\\current', STATE],
    ['Write-Output "a`n"; Remove-Item docs\\current', "pass"],
    ['Write-Output "a`"; Remove-Item .swarm\\current"', "pass"],
    ['Write-Output "a`""; Remove-Item .swarm\\current', STATE],
    ['Write-Output "a\\"; Remove-Item .swarm\\current', STATE],
    ["Write-Output 'a`'; Remove-Item .swarm\\current", STATE],
    ["Write-Output a`; Remove-Item .swarm\\current", "pass"],
    ["Remove-Item `\n  .swarm\\current", STATE],
    ["Remove-Item `\r\n  .swarm\\current", STATE],
    ["Remove-Item `\n  docs\\current", "pass"],
    ["git push `\n  origin `\n  main", PUBLISH],
    ["git push `\n  origin `\n  feat/x", "pass"],
    ['Write-Output "say ""hi"""', "pass"],
    ['Write-Output "say ""; Remove-Item .swarm\\current; """', "pass"],
    ['Write-Output "say ""hi"""; Remove-Item .swarm\\current', STATE],
    ["Write-Output 'it''s; Remove-Item .swarm\\current'", "pass"],
    ["Write-Output 'it''s'; Remove-Item .swarm\\current", STATE],
    ['Write-Output @"\nRemove-Item .swarm\\current\n"@', "pass"],
    ['Write-Output @"\nsay "hi"; Remove-Item .swarm\\current\n"@', "pass"],
    ["Write-Output @'\nit's\nRemove-Item .swarm\\current\n'@", "pass"],
    ['Write-Output @"\r\nRemove-Item .swarm\\current\r\n"@', "pass"],
    ['Write-Output @"\nsay "hi\n"@; Remove-Item .swarm\\current', STATE],
    ['Write-Output @"\nsay "hi\n"@\nRemove-Item .swarm\\current', STATE],
    ['Write-Output @"\r\nsay "hi\r\n"@\r\nRemove-Item .swarm\\current', STATE],
    ["Write-Output @'\nit's\n'@; Remove-Item .swarm\\current", STATE],
    ["Write-Output @'\nit's\n'@; Remove-Item docs\\current", "pass"],
    ['Set-Content -Value @"\nit\'s\n"@ -Path .swarm\\config.json', STATE],
    ['Set-Content -Value @"\n.swarm\\config.json\n"@ -Path notes.json', "pass"],
    // PowerShell runs a subexpression in an expandable here-string, not in a literal one.
    ['Write-Output @"\n$(Remove-Item .swarm\\current)\n"@', STATE],
    ['Write-Output @"\n$(Remove-Item docs\\current)\n"@', "pass"],
    ["Write-Output @'\n$(Remove-Item .swarm\\current)\n'@", "pass"],
    // Typographic quotes are quotes in PowerShell; the apostrophe inside opens nothing.
    ["Write-Output “it's”; Remove-Item .swarm\\current", STATE],
    ["Write-Output “it's”; Remove-Item docs\\current", "pass"],
    ["Write-Output “it's; Remove-Item .swarm\\current”", "pass"]
  ], outside);
});

describe("AC-4: a comment starts wherever a word may start", () => {
  // Read as text, each of these would open a string or a block, and hide what follows.
  const COMMENTS = ["# it's", '# say "hi', "# ( [ {", "# ) ] }", "# @'", "# a `", "#", "<# it's ( \" #>", "<# two\nlines, it's #>"];
  for (const [label, frame] of [
    ["at the start", (c, cmd) => `${c}\n${cmd}`],
    ["after a word", (c, cmd) => `Get-Date ${c}\n${cmd}`],
    ["after ;", (c, cmd) => `Get-Date;${c}\n${cmd}`],
    ["after |", (c, cmd) => `Get-Date |${c}\n${cmd}`],
    ["after | and a space", (c, cmd) => `Get-Date | ${c}\n${cmd}`],
    ["after {", (c, cmd) => `if ($x) {${c}\n${cmd} }`],
    ["after }", (c, cmd) => `if ($x) { Get-Date }${c}\n${cmd}`],
    ["after the condition of if", (c, cmd) => `if ($x)${c}\n{ ${cmd} }`],
    ["after $(", (c, cmd) => `Write-Output $(${c}\n${cmd})`],
    ["after @(", (c, cmd) => `$a = @(${c}\n${cmd})`],
    ["after (", (c, cmd) => `$a = (${c}\n${cmd})`],
    ["after )", (c, cmd) => `$d = (Get-Date)${c}\n${cmd}`],
    ["after ) of an argument", (c, cmd) => `Write-Output (Get-Date)${c}\n${cmd}`],
    ["after ) and a space", (c, cmd) => `$d = (Get-Date) ${c}\n${cmd}`],
    ["after =", (c, cmd) => `$x =${c}\n5\n${cmd}`],
    ["after = and a space", (c, cmd) => `$x = ${c}\n5\n${cmd}`],
    ["after a string", (c, cmd) => `$x = "a"${c}\n${cmd}`],
    ["after a here-string", (c, cmd) => `$x = @'\na\n'@${c}\n${cmd}`],
    ["after a comma", (c, cmd) => `$x = 1,${c}\n2\n${cmd}`],
    ["after a comma and a space", (c, cmd) => `$f = @(\n "a",  ${c}\n "b"\n)\n${cmd}`],
    ["after two commas", (c, cmd) => `$f = "a", ${c}\n "b", ${c}\n "c"\n${cmd}`],
    ["after [", (c, cmd) => `$x = $a[${c}\n0]\n${cmd}`],
    ["after ]", (c, cmd) => `$x = $a[0]${c}\n${cmd}`],
    ["after @{", (c, cmd) => `$h = @{${c}\na = 1 }\n${cmd}`],
    ["after a value in @{", (c, cmd) => `$h = @{ a = "1"${c}\n}\n${cmd}`],
    ["in the arguments of a method", (c, cmd) => `[Math]::Max(1,${c}\n2)\n${cmd}`],
    ["after a line that a backtick continues", (c, cmd) => `Get-Date \`\n${c}\n${cmd}`]
  ]) {
    test(label, () => {
      for (const comment of COMMENTS) {
        assert.equal(judge(idle, frame(comment, "git push origin main")), PUBLISH, JSON.stringify(frame(comment, "git push origin main")));
        assert.equal(judge(idle, frame(comment, "git push origin feat/x")), "pass", JSON.stringify(frame(comment, "git push origin feat/x")));
      }
    });
  }

  table([
    ["Remove-Item docs\\a, # it's\n .swarm\\current", STATE],
    ["Remove-Item docs\\a, # it's\n docs\\b", "pass"],
    ["Remove-Item docs\\a,# it's\n .swarm\\current", STATE],
    ["Remove-Item docs\\a, # it's\n # don't\n\n .swarm\\current", STATE],
    ["Remove-Item docs\\a, <# it's #> .swarm\\current", STATE],
    ["Remove-Item docs\\a,<# it's #>.swarm\\current", STATE],
    ["Remove-Item docs\\a, <# it's #> docs\\b", "pass"],
    ["Remove-Item @(\n 'docs\\a', # it's\n '.swarm\\current'\n)", STATE],
    ["Remove-Item @(\n 'docs\\a', # it's\n 'docs\\b'\n)", "pass"],
    ["Remove-Item docs\\a # .swarm\\current", "pass"],
    ["Remove-Item docs\\a, docs\\b # , .swarm\\current", "pass"],
    // Here `#` is text, so the command after it on the same line runs.
    ["Write-Output a#b; git push origin main", PUBLISH],
    ["Write-Output a#b; git push origin feat/x", "pass"],
    ["Write-Output '#'; git push origin main", PUBLISH],
    ['Write-Output "#"; git push origin main', PUBLISH],
    ["Write-Output `#; git push origin main", PUBLISH],
    ["Write-Output a, '#'; git push origin main", PUBLISH],
    ["Write-Output '#'; git push origin feat/x", "pass"],
    ["Remove-Item a#b, .swarm\\current", STATE],
    ["Remove-Item a#b, docs\\current", "pass"]
  ], outside);
});

describe("AC-4: a lone CR ends a line, as LF does", () => {
  table([
    ["Get-Date\rgit push origin main", PUBLISH],
    ["Get-Date\rgit push origin feat/x", "pass"],
    ["Get-Date\rRemove-Item .swarm\\current", STATE],
    ["Get-Date # it's\rgit push origin main", PUBLISH],
    ["Get-Date # it's\rgit push origin feat/x", "pass"],
    ["Get-Date # git push origin main\rGet-Date", "pass"],
    ["Remove-Item docs\\a, # it's\r .swarm\\current", STATE],
    ["Remove-Item docs\\a,\r .swarm\\current", STATE],
    ["Remove-Item docs\\a,\r docs\\b", "pass"],
    ["Remove-Item `\r .swarm\\current", STATE],
    ["Remove-Item `\r docs\\current", "pass"],
    ["$x = @\"\rit's\r\"@\rgit push origin main", PUBLISH],
    ["$x = @\"\rit's\r\"@\rgit push origin feat/x", "pass"],
    ["$x = @'\rgit push origin main\r'@", "pass"],
    ['Write-Output "a\rgit push origin main"', "pass"]
  ], outside);
  describe("for a role with a list", () => table([
    ["git status\rgit log", "pass"],
    ["git status\rRemove-Item src/a.js", LANE],
    ["git status\r\ngit log", "pass"]
  ], during, { role: "spec-reviewer" }));
});

describe("AC-5, AC-6 / TC-06, TC-07: readings on Windows, seen on every system", () => {
  const LONG = { "c:/repo/swarm~1": ".swarm", "c:/repo/swarm-~1": "swarm-docs" };
  const read = (shell, command, { windows = true, cwd = "C:/repo", repoRoot = "C:/repo" } = {}) => {
    const res = guard.inspectEntry(command, { shell, windows, repoRoot, cwd, protectedRoots: ["D:/tools/bundle"], wrappers: [], longName: (p) => LONG[p.toLowerCase()] ?? null });
    const unique = (list) => [...new Set(list)].sort(); // both readings may name the same file
    return { hits: unique(res.hits.map((h) => h.group)), writes: unique(res.writes), entries: unique(res.writeEntries.map((e) => e.target)) };
  };

  for (const [command, group, opts] of [
    ["echo x > /c/repo/.swarm/current/run.json", "state"],
    ["echo x > /c/repo/src/run.json", null],
    ['echo x > "C:\\repo\\.swarm\\current\\run.json"', "state"],
    ['echo x > "C:\\repo\\src\\run.json"', null],
    ["rm -rf SWARM~1/current", "state"],
    ["rm -rf SWARM-~1/current", null],
    ["rm -rf ..\\.swarm\\current", "state", { cwd: "C:/repo/src" }],
    ["rm -rf ..\\docs\\current", null, { cwd: "C:/repo/src" }],
    ["Remove-Item -Path:.swarm\\current", "state"],
    ["Remove-Item -Path:docs\\current", null],
    ['powershell -Command "Remove-Item a,.swarm\\current"', "state"],
    ['powershell -Command "Remove-Item a,docs\\current"', null],
    ['cmd /c "del a,.swarm\\current"', "state"],
    ['cmd /c "del a,docs\\current"', null],
    // Without quotes the words after -Command are the text for PowerShell, and it splits the list.
    ["powershell -Command Remove-Item a,.swarm/current", "state"],
    ["powershell -Command Remove-Item a,docs/current", null],
    ["pwsh -c Remove-Item a,.swarm/current", "state"],
    ["pwsh -c Remove-Item a,docs/current", null],
    ["cmd /c del a,.swarm/current", "state"],
    ["cmd /c del a,docs/current", null],
    ["Set-Content .claude\\settings.json x", "hookConfig"],
    ["Set-Content .vscode\\settings.json x", null],
    ["echo x > D:\\tools\\bundle\\a", "bundle"],
    ["echo x > D:\\tools\\other\\a", null],
    ["git push origin main", "publish"]
  ]) {
    test(`AC-5: Bash: ${command} -> ${group}`, () => assert.deepEqual(read("bash", command, opts).hits, group ? [group] : []));
  }

  test("AC-5: Bash does not split at commas or drop parentheses", () => {
    assert.deepEqual(read("bash", "rm src/a,b.txt"), { hits: [], writes: ["src/a,b.txt"], entries: ["C:/repo/src/a,b.txt"] });
    assert.deepEqual(read("bash", "rm docs/a,.swarm/current").hits, []);
    assert.deepEqual(read("bash", 'Remove-Item (".swarm\\current")'), { hits: [], writes: [], entries: [] });
  });

  test("AC-3: PowerShell has one reading, on Windows and elsewhere", () => {
    for (const [windows, root] of [[true, "C:/repo"], [false, "/repo"]]) {
      const opts = { windows, cwd: root, repoRoot: root };
      assert.deepEqual(read("powershell", "rm src\\a,b.txt", opts), { hits: [], writes: ["b.txt", "src/a"], entries: [`${root}/b.txt`, `${root}/src/a`] });
      assert.deepEqual(read("powershell", "Remove-Item a,.swarm\\current", opts).hits, ["state"]);
      assert.deepEqual(read("powershell", "git push origin main", opts).hits, ["publish"]);
    }
    assert.deepEqual(read("powershell", 'cmd /c "del a,.swarm\\current"').hits, ["state"]);
  });

  test("AC-3: in PowerShell on Windows, a path that starts with a backslash is on the drive of the current folder", () => {
    assert.deepEqual(read("powershell", "Remove-Item \\repo\\.swarm\\current"), { hits: ["state"], writes: ["C:/repo/.swarm/current"], entries: ["C:/repo/.swarm/current"] });
    assert.deepEqual(read("powershell", "Remove-Item \\repo\\docs\\current"), { hits: [], writes: ["C:/repo/docs/current"], entries: ["C:/repo/docs/current"] });
  });

  // What 0.5.1 returned, recorded from it.
  for (const [command, hits, writes] of [
    ["rm src/a,b.txt", [], ["b.txt", "src/a", "src/a,b.txt"]],
    ['Remove-Item (".swarm\\current")', ["state"], [".swarm/current"]],
    ["Remove-Item docs\\a,.swarm\\current", ["state"], [".swarm/current", "docs/a", "docsa,.swarmcurrent"]],
    ["Remove-Item src\\a.js", [], ["src/a.js", "srca.js"]],
    ["echo x > /d/tools/bundle/a", ["bundle"], ["/d/tools/bundle/a", "d:/tools/bundle/a"]],
    ["git push origin main", ["publish"], []],
    ["ri .swarm\\current", [], []]
  ]) {
    test(`AC-6: no shell on Windows: ${command}`, () => {
      const res = read(undefined, command);
      assert.deepEqual([res.hits, res.writes], [hits, writes]);
    });
  }

  test("AC-6: elsewhere a backslash is no separator, with Bash or without a shell", () => {
    for (const shell of ["bash", undefined]) {
      const opts = { windows: false, repoRoot: "/repo", cwd: "/repo" };
      assert.deepEqual(read(shell, "Remove-Item docs\\a,.swarm\\current", opts), { hits: [], writes: ["docsa,.swarmcurrent"], entries: ["/repo/docsa,.swarmcurrent"] });
      assert.deepEqual(read(shell, "rm -rf .swarm/current", opts).hits, ["state"]);
    }
  });

  test("AC-7: without a shell, content is no target either", () => {
    assert.deepEqual(read(undefined, "Set-Content notes.md x -Encoding utf8"), { hits: [], writes: ["notes.md"], entries: ["C:/repo/notes.md"] });
  });

  test("AC-7: a block writes only the file named in it", () => {
    assert.deepEqual(read("powershell", "if ($x) { Remove-Item src\\a.js }"), { hits: [], writes: ["src/a.js"], entries: ["C:/repo/src/a.js"] });
  });

  test("AC-7: Copy-Item writes its destination, Move-Item both", () => {
    assert.deepEqual(read("powershell", "Copy-Item src\\a.js out.js").writes, ["out.js"]);
    assert.deepEqual(read("powershell", "Copy-Item -Destination out.js -Path src\\a.js -Filter x").writes, ["out.js"]);
    assert.deepEqual(read("powershell", "Move-Item src\\a.js out.js").writes, ["out.js", "src/a.js"]);
    assert.deepEqual(read("powershell", "Move-Item -Destination out.js -Path src\\a.js").writes, ["out.js", "src/a.js"]);
  });

  test("AC-5: through the hook on Windows", { skip: !WIN && "needs Windows" }, () => {
    const bash = (command, cwd = run) => judge(run, command, { ...worker, tool: "Bash", cwd });
    assert.equal(bash("rm src/a,b.txt"), "pass");
    assert.equal(bash("rm docs/a,b.txt"), LANE);
    const file = path.join(run, ".swarm", "current", "run.json");
    const gitBash = file.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    for (const command of [`echo x > "${file}"`, `echo x > ${gitBash}`, "Remove-Item -Path:.swarm\\current", 'powershell -Command "Remove-Item a,.swarm\\current"']) assert.equal(bash(command), STATE, command);
    assert.equal(bash("rm -rf ..\\.swarm\\current", path.join(run, "src")), STATE);
  });
});

describe("AC-7 / TC-08: only the paths of a cmdlet are targets", () => {
  // [command, path in the lane, path outside it]: the path alone decides.
  for (const command of [
    "Set-Content PATH x",
    "Set-Content PATH docs\\content.js",
    "Set-Content -Value x -Path PATH",
    "Set-Content -Value docs\\content.js PATH",
    "Set-Content -Value:docs\\content.js -LiteralPath PATH",
    "Set-Content PATH -Value 'x' -Encoding utf8 -Force",
    "Add-Content PATH x",
    "Out-File -FilePath PATH -Encoding utf8",
    "Out-File -Enc utf8 PATH",
    "Out-File -Encoding:utf8 PATH",
    "Remove-Item PATH -ErrorAction SilentlyContinue",
    "Remove-Item PATH -ea SilentlyContinue",
    "Remove-Item -Recurse -Force PATH",
    "Remove-Item PATH -Include *.js -Exclude docs -Filter a*",
    "rm PATH -ErrorAction SilentlyContinue",
    "Clear-Content PATH",
    "Copy-Item docs\\from.js PATH",
    "Copy-Item docs\\from.js -Destination PATH -Force",
    "Move-Item src\\from.js PATH",
    "Move-Item PATH src\\to.js",
    "Set-Content src\\first.js, PATH x"
  ]) {
    test(`${command}`, () => {
      assert.equal(judge(run, command.replace("PATH", "src\\a.js"), worker), "pass", "in the lane");
      assert.equal(judge(run, command.replace("PATH", "docs\\a.js"), worker), LANE, "outside the lane");
    });
  }

  test("a folder made by New-Item", () => {
    assert.equal(judge(run, "New-Item src\\a -ItemType Directory", worker), "pass");
    assert.equal(judge(run, "New-Item docs\\a.js -ItemType Directory", worker), LANE);
    assert.equal(judge(run, "New-Item src\\a.js -ItemType File -Value docs\\a.js", worker), "pass");
  });

  test("the new name of Rename-Item is in the folder of the item", () => {
    assert.equal(judge(run, "Rename-Item src\\a.js b.js", worker), "pass");
    assert.equal(judge(run, "Rename-Item docs\\a.js b.js", worker), LANE);
  });

  test("New-Item joins the path and the name", () => {
    assert.equal(judge(narrow, "New-Item -Path src -Name a.js", worker), LANE);
    assert.equal(judge(narrow, "New-Item -Name a.js -Path src", worker), LANE);
    assert.equal(judge(narrow, "New-Item -Path src/lib -Name a.js", worker), "pass");
  });

  test("a small product of paths and names is judged exactly", () => {
    const make = (paths, names = "x.js,y.js,z.js") => judge(run, `New-Item -Path ${paths} -Name ${names}`, worker);
    assert.equal(make("src\\a,src\\b,src\\c"), "pass");
    assert.equal(make("src\\a,src\\b,docs\\c"), LANE);
    assert.equal(make("src\\a,src\\b,src\\c", "x.js,y.js,..\\..\\z.js"), LANE);
    const { writes } = guard.inspectEntry("New-Item -Path src\\a,src\\b,src\\c -Name x.js,y.js,z.js", { shell: "powershell", windows: false, repoRoot: "/repo", cwd: "/repo", protectedRoots: [] });
    assert.deepEqual(writes.sort(), ["src/a/x.js", "src/a/y.js", "src/a/z.js", "src/b/x.js", "src/b/y.js", "src/b/z.js", "src/c/x.js", "src/c/y.js", "src/c/z.js"]);
  });

  test("a small product of sources and hook folders is judged by the resulting files", () => {
    for (const cmdlet of ["Copy-Item", "Move-Item"]) {
      assert.equal(judge(idle, `${cmdlet} -Path a.json,settings.json,c.json -Destination docs,.codex,.claude`), BUNDLE, cmdlet);
      assert.equal(judge(idle, `${cmdlet} -Path a.json,b.json,c.json -Destination docs,.codex,.claude`), "pass", cmdlet);
    }
  });

  test("Bash has the same rule", () => {
    const bash = (command) => judge(run, command, { ...worker, tool: "Bash" });
    assert.equal(bash("Set-Content src/a.js x"), "pass");
    assert.equal(bash("Set-Content docs/a.js x"), LANE);
    assert.equal(bash("Remove-Item src/a.js -ErrorAction SilentlyContinue"), "pass");
    assert.equal(bash("Remove-Item docs/a.js -ErrorAction SilentlyContinue"), LANE);
    assert.equal(judge(idle, 'Set-Content notes.md ".swarm/current"', { tool: "Bash" }), "pass");
    assert.equal(judge(idle, 'Set-Content .swarm/current "notes.md"', { tool: "Bash" }), STATE);
  });

  table([["if ($x) { Remove-Item src\\a.js }", "pass"], ["if ($x) { Remove-Item docs\\a.js }", LANE]], during, worker);

  table([
    ['Set-Content notes.md ".swarm\\current"', "pass"],
    ['Set-Content .swarm\\current "notes.md"', STATE],
    ["Remove-Item -Recurse -Force .swarm\\current", STATE],
    ["Remove-Item -Recurse -Force docs\\current", "pass"],
    ["Remove-Item -Unknown .swarm\\current", STATE],
    ["Remove-Item -Filter .swarm\\current docs\\a", "pass"],
    ["New-Item -Path . -Name .swarm/config.json", STATE],
    ["New-Item -Path . -Name docs/config.json", "pass"],
    ["New-Item -Name .swarm/config.json", STATE],
    ["New-Item -Name docs/config.json", "pass"],
    ["Set-Content -Zz 1 .swarm\\current\\x", STATE],
    ["Set-Content -Zz 1 docs\\current\\x", "pass"],
    ["cd .swarm/current; Copy-Item ..\\..\\run.json", STATE], // into the current folder
    ["cd docs/current; Copy-Item ..\\..\\run.json", "pass"],
    ["New-Item -Path .swarm -Name config.json", STATE],
    ["New-Item -Path docs -Name config.json", "pass"],
    ["New-Item -ItemType SymbolicLink -Path src/x -Value .swarm/current", STATE],
    ["New-Item -ItemType SymbolicLink -Path src/x -Target .swarm/current", STATE],
    ["New-Item -ItemType Junction -Path src/x -Target .swarm/current", STATE],
    ["New-Item -ItemType SymbolicLink -Path src/x -Value src/y", "pass"],
    ["New-Item -Type SymbolicLink -Path src/x -Target .swarm/current", STATE],
    ["New-Item -Type SymbolicLink -Path src/x -Target src/y", "pass"],
    ["New-Item -Path src/x -Ty SymbolicLink -Target .swarm/current", STATE],
    ["New-Item -Path src/x -Ty SymbolicLink -Value .swarm/current", STATE],
    ["New-Item -Path src/x -Ty SymbolicLink -Target src/y", "pass"],
    ["New-Item -Path src/x -Ty File -Value .swarm/current", "pass"],
    ["New-Item -Path src/x -It SymbolicLink -Target .swarm/current", STATE],
    ["New-Item -ItemType File -Path src/x -Value .swarm/current", "pass"],
    ["Rename-Item a.json .swarm\\config.json", STATE],
    ["Rename-Item -NewName .swarm\\config.json -Path a.json", STATE],
    ["Rename-Item -NewName b.json -Path .swarm\\config.json", STATE],
    ["Rename-Item a.json b.json", "pass"],
    ["Copy-Item .swarm\\current\\run.json out.json", "pass"],
    ["Copy-Item out.json .swarm\\current\\run.json", STATE],
    ["Move-Item .swarm\\current\\run.json out.json", STATE],
    ["Move-Item out.json docs\\run.json", "pass"]
  ], outside);
});

describe("AC-7: an expression in parentheses as a path", () => {
  describe("for a worker during a run", () => table([
    // `+` joins, so this is judged like "$p.bak".
    ["Set-Content ($p + '.bak') x", "pass"],
    ['Set-Content "$p.bak" x', "pass"],
    ["Remove-Item ($env:TEMP + '\\x.log')", "pass"],
    ['Remove-Item ($dir + "\\a.js") -Force', "pass"],
    ["Set-Content ('src\\a' + '.js') x", "pass"],
    ["Set-Content ('docs\\a' + '.js') x", LANE],
    ["Set-Content ('src\\a'+'.js') x", "pass"],
    ["Set-Content ('docs\\a'+'.js') x", LANE],
    ["Set-Content -Path ('src\\' + 'a' + '.js') -Value x", "pass"],
    ["Set-Content -Path ('docs\\' + 'a' + '.js') -Value x", LANE],
    // With any other operator only the left operand is the path.
    ["Set-Content ('src\\a' -replace 'a','b') x", "pass"],
    ["Set-Content ('docs\\a' -replace 'a','b') x", LANE],
    ["Set-Content ('src\\a' -replace 'a','docs\\b') x", "pass"],
    ["Set-Content ('src\\{0}.js' -f 'a') x", "pass"],
    ["Set-Content ('docs\\{0}.js' -f 'a') x", LANE]
  ], during, worker));
  table([
    ["Set-Content ('.swarm\\current' + '\\run.json') x", STATE],
    ["Set-Content ('docs\\current' + '\\run.json') x", "pass"],
    ["Set-Content ('.swa' + 'rm\\current\\run.json') x", STATE],
    ["Remove-Item ('.swarm\\current' -replace 'x','y')", STATE],
    ["Remove-Item ('docs\\current' -replace 'x','y')", "pass"]
  ], outside);
});

describe("AC-8: a name with .exe is the program, not the alias", () => {
  table([
    ["sc .swarm\\current x", STATE],
    ["rm.exe .swarm/current", STATE],
    ["rm.exe docs/current", "pass"],
    ["cp.exe a.json .swarm/current/run.json", STATE],
    ["cp.exe .swarm/current/run.json a.json", "pass"]
  ], outside);
  describe("for a worker during a run", () => table([
    ["sc.exe query x", "pass"],
    ["sc.exe stop x", "pass"],
    ["SC.EXE query x", "pass"],
    ["sc query x", LANE],
    ["rm.exe src/a.js", "pass"],
    ["rm.exe docs/a.js", LANE],
    ["cp.exe docs/a.js src/a.js", "pass"],
    ["cp.exe src/a.js docs/a.js", LANE]
  ], during, worker));
});

describe("AC-8 / TC-09: short names of cmdlets", () => {
  for (const [name, args] of [
    ["ri", "PATH"], ["rni", "PATH b"], ["mi", "PATH b"], ["cpi", "b PATH"], ["ni", "PATH"], ["ac", "PATH x"], ["clc", "PATH"], ["sc", "PATH x"]
  ]) {
    test(`${name} is a cmdlet in PowerShell only`, () => {
      const command = (p) => `${name} ${args.replace("PATH", p)}`;
      assert.equal(judge(idle, command(".swarm\\current")), STATE);
      assert.equal(judge(idle, command("docs\\current")), "pass");
      assert.equal(judge(idle, command(".swarm/current"), { tool: "Bash" }), "pass");
    });
  }

  test("ni react and ri String pass as Bash, also for a worker during a run", () => {
    for (const command of ["ni react", "ri String"]) {
      assert.equal(judge(idle, command, { tool: "Bash" }), "pass", command);
      assert.equal(judge(run, command, { ...worker, tool: "Bash" }), "pass", command);
    }
  });

  test("a config with the wrapper ni stays valid", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { commands: { wrappers: ["ni"] } } });
    // An invalid config would give no wrappers, and the push behind this one would pass.
    assert.equal(judge(repoRoot, "ni git push origin main", { tool: "Bash" }), PUBLISH);
    assert.equal(judge(repoRoot, "ni git push origin feat/x", { tool: "Bash" }), "pass");
    assert.equal(judge(idle, "ni git push origin main", { tool: "Bash" }), "pass", "not a wrapper without the config");
  });
});

describe("AC-9 / TC-10: command lists and read-only roles", () => {
  describe("spec-reviewer has a list", () => table([
    ["git diff", "pass"],
    ["git status; git log", "pass"],
    ["cat .swarm/current/orchestrator/verify-green.log", "pass"],
    ["Set-Content x y", LANE],
    ["git diff | Out-File x", LANE],
    ["git diff > x", LANE],
    ["git diff $(Remove-Item x)", LANE],
    ["git diff (Remove-Item x)", LANE],
    ['git diff "$(Remove-Item x)"', LANE],
    ["git status; Get-ChildItem src", "pass"],
    ['git diff ("src/a.js")', "pass"],
    // A method can write, also when all its arguments are plain values.
    ['git status ([IO.File]::WriteAllText("src/a.js","x"))', LANE],
    ['git status ([IO.Directory]::Delete(".swarm/current",$true))', LANE],
    ['git status (([IO.File]::Delete("src/a.js")))', LANE],
    ['git status @([IO.File]::Delete("src/a.js"))', LANE],
    ['git status ("a", [IO.File]::Delete("src/a.js"))', LANE],
    ['git status ($f.Delete("src/a.js"))', LANE],
    ['git status ($f.Delete())', LANE],
    ['git status $f.Delete("src/a.js")', LANE],
    ["git status \"$([IO.File]::Delete('src/a.js'))\"", LANE],
    ['git status; [IO.File]::Delete("src/a.js")', LANE],
    ["npm test", LANE],
    // Bash would take the backslash for an escape and see one `git log` here.
    ['git log "a\\"; Remove-Item x; "b"', LANE],
    ['git log "a`"; Remove-Item x; `"b"', "pass"]
  ], during, { role: "spec-reviewer" }));

  describe("security-agent has a list with PowerShell reads", () => table([
    ["Get-Content src\\app.js", "pass"],
    ['Get-Content ("src/a.js")', "pass"],
    ['Get-Content ("src/a.js", "src/b.js")', "pass"],
    ['Get-Content x ([IO.File]::Delete("src/a.js"))', LANE],
    ['Get-Content ([IO.File]::WriteAllText("src/a.js","x"))', LANE],
    ["Get-ChildItem src | Select-String app", "pass"],
    ["Get-ChildItem src | Select-Object -First 5", LANE], // not in its list, as through Bash
    ["Set-Content src\\app.js x", LANE],
    ["ri src\\app.js", LANE],
    ["Get-Content src\\app.js | Out-File x", LANE],
    ["Write-Output $(Remove-Item x)", LANE],
    ["find . -delete", LANE]
  ], during, { role: "security-agent" }));
});

describe("AC-4 / TC-11: 100 KB of any PowerShell is read within the budget of rules.test.mjs", () => {
  const fill = (part) => part.repeat(Math.ceil(100_000 / part.length));
  for (const part of ["`", '"', "'", ",", "(", ")", '@"', '@"\n', "@'\n", '"@\n', "<#", "{", "$(", "${", "a,", '("a",', '`"', "`\n", " -Path:", "\\", "iex '"]) {
    test(`${JSON.stringify(part)} runs in <= 100 ms (best of 3)`, () => {
      const command = `Remove-Item .swarm\\current; Write-Output ${fill(part)}`;
      let best = Infinity;
      for (let round = 0; round < 3; round++) {
        const start = performance.now();
        const verdict = judge(idle, command);
        best = Math.min(best, performance.now() - start);
        assert.equal(verdict, STATE, "the command before it is judged");
      }
      assert.ok(best <= budget(100), `${best.toFixed(1)} ms`);
    });
  }
});

describe("AC-4, INV-03 / TC-11: 100 KB that a careless reading multiplies", () => {
  // A child process, because such a reading may hang or run out of memory. The hook would then end without a verdict, and the command would run.
  const CHILD = `
    import fs from "node:fs";
    import { performance } from "node:perf_hooks";
    const { hook, rules, jobs } = JSON.parse(fs.readFileSync(0, "utf8"));
    const { decide } = await import(hook), { inspectEntry } = await import(rules);
    const out = jobs.map((job) => {
      let verdict, ms = Infinity;
      for (let round = 0; round < (job.once ? 1 : 3) && !(ms > 500 && ms < Infinity); round++) {
        const start = performance.now();
        if (job.entry) verdict = inspectEntry(job.command, { ...job.entry, longName: () => null }).hits.map((h) => h.group);
        else { const res = decide(job.harness, JSON.stringify(job.payload), { env: { CLAUDE_PROJECT_DIR: job.payload.cwd }, bundleRoot: job.bundleRoot }); verdict = res.verdict === "deny" ? /\\[(E_\\w+)\\]/.exec(res.reason)[1] : res.verdict; }
        ms = Math.min(ms, performance.now() - start);
      }
      return { verdict, ms };
    });
    process.stdout.write(JSON.stringify(out));`;
  const inChild = (jobs) => {
    const url = (name) => new URL(`../../scripts/lib/${name}`, import.meta.url).href;
    const res = spawnSync(process.execPath, ["--max-old-space-size=300", "--input-type=module", "-e", CHILD], { input: JSON.stringify({ hook: url("run-hook.mjs"), rules: url("guard-v3.mjs"), jobs }), encoding: "utf8", timeout: budget(2000), killSignal: "SIGKILL" });
    assert.equal(res.status, 0, `the hook gave no verdict: ${res.error?.code ?? res.signal} ${/heap out of memory/.exec(res.stderr) ?? res.stderr.slice(0, 300)}`);
    return JSON.parse(res.stdout);
  };
  const viaClaude = (tool) => (command) => ({ harness: "claude", bundleRoot: REPO_ROOT, payload: { hook_event_name: "PreToolUse", session_id: "s", cwd: idle, tool_name: tool, tool_input: { command } } });
  const viaAgy = (command) => ({ harness: "agy", bundleRoot: REPO_ROOT, payload: { hookEventName: "PreToolUse", conversationId: "c", cwd: idle, workspacePaths: [idle], toolCall: { name: "run_command", args: { CommandLine: command } } } });
  const onWindows = (shell) => (command) => ({ command, entry: { shell, windows: true, repoRoot: "C:/repo", cwd: "C:/repo", protectedRoots: [], wrappers: [] } });

  const rep = (part, size = 100_000) => part.repeat(Math.ceil(size / part.length));
  /** Different names, about `size` characters with the separator. */
  const names = (prefix, sep, size = 50_000) => Array.from({ length: Math.floor(size / (prefix.length + sep.length + 5)) }, (_, i) => `${prefix}${10_000 + i}`).join(sep);
  const long = "a".repeat(50_000);

  const lists = {
    "New-Item, paths and names": `New-Item -Path ${names("p", ",")} -Name ${names("n", ",")}`,
    "Copy-Item, sources and hook folders": `Copy-Item -Path ${names("p", ",")} -Destination ${names("d", "/.claude,")}/.claude`,
    "Move-Item, sources and hook folders": `Move-Item -Path ${names("p", ",")} -Destination ${names("d", "/.claude,")}/.claude`
  };
  // The same products for a shell without lists.
  const repeated = {
    "New-Item, repeated -Path and -Name": `New-Item -Path ${names("p", " -Path ")} -Name ${names("n", " -Name ")}`,
    "Copy-Item, repeated -Path and -Destination": `Copy-Item -Path ${names("p", " -Path ")} -Destination ${names("d", "/.claude -Destination ")}/.claude`,
    "Move-Item, repeated -Path and -Destination": `Move-Item -Path ${names("p", " -Path ")} -Destination ${names("d", "/.claude -Destination ")}/.claude`
  };
  const FRONT = "Remove-Item .swarm/archive; ";
  const readings = 2; // on Windows a command is read twice, and the budget is for one reading

  const check = (label, command, via, { alone = false, expected = STATE, limit = budget(100) } = {}) => test(label, () => {
    // A busy machine only adds time, so a slow hook misses the limit in each of the three tries.
    const tries = [];
    do {
      const [front, only] = inChild([via(FRONT + command), ...(alone ? [via(command)] : [])]);
      assert.deepEqual(front.verdict, expected, "the command before it is judged");
      if (alone) assert.match(only.verdict, /^E_/, "too large to expand: refused, not passed");
      tries.push(Math.max(front.ms, only?.ms ?? 0));
    } while (tries.at(-1) > limit && tries.length < 3);
    assert.ok(tries.at(-1) <= limit, `${tries.map((ms) => ms.toFixed(1)).join(", ")} ms`);
  });

  for (const [label, command] of Object.entries(lists)) {
    check(`PowerShell: ${label}`, command, viaClaude("PowerShell"), { alone: true });
    check(`Bash: ${label}`, command, viaClaude("Bash"));
    check(`no shell: ${label}`, command, viaAgy);
    check(`no shell on Windows: ${label}`, command, onWindows(undefined), { expected: ["state"], limit: readings * budget(100) });
  }
  for (const [label, command] of Object.entries(repeated)) {
    check(`PowerShell: ${label}`, command, viaClaude("PowerShell"), { alone: true });
    check(`Bash: ${label}`, command, viaClaude("Bash"), { alone: true });
    check(`no shell: ${label}`, command, viaAgy, { alone: true });
  }

  for (const [label, command] of Object.entries({
    // products with one long part
    "New-Item, a long path and many names": `New-Item -Path ${long} -Name ${names("n", ",")}`,
    "Rename-Item, a long folder and many names": `Rename-Item ${long}/x ${names("n", ",")}`,
    "many writes below a long folder": `Set-Location .swarm/${long}; ${rep("rm b;", 50_000)}`,
    "Copy-Item, many words after an unknown parameter": `Copy-Item -Unknown a ${names("p", " ", 100_000)}`,
    "many Set-Location": rep("cd a;"),
    // runs that a regex may try again from every position
    "operators before = in a hashtable": `@{ ${rep("-")}x= 1 }`,
    "operators before = after a variable": `$x ${rep("-")}a= 1`,
    "mixed operators before =": `$x ${rep("+*/%?")}a= 1`,
    "operators without =": `$x ${rep("-")}a`,
    "slashes in a target": `Remove-Item ${rep("/")}x`,
    "backslashes in a target": `Remove-Item ${rep("\\")}x`,
    "/* in a target": `Remove-Item ${rep("/*")}x`,
    "spaces after @\"": `Write-Output @"${rep(" ")}x`,
    "tabs after @'": `Write-Output @'${rep("\t")}x`,
    "spaces before a comma": `Remove-Item a${rep(" ")},b`,
    "spaces after a comma": `Remove-Item a,${rep(" ")}b`,
    "commas between spaces": `Remove-Item a${rep(" ,")} b`,
    "a long parameter name": `Remove-Item -${rep("a")} b`,
    "a long value after a colon": `Remove-Item -Path:${rep(":")} b`,
    "parameters": `Remove-Item ${rep("-a ")}b`,
    "$home/x in a list": `Remove-Item ${rep("$home/x,")}a`,
    "$home/ in one word": `Remove-Item ${rep("$home/")}a`,
    "a list in parentheses": `Remove-Item (${rep("'a',")}'b')`,
    "nested lists in parentheses": `Remove-Item ${rep("(('a','b'),")}'c'`,
    "a list of variables that gets a value": `${rep("$a[0],")}$b = 1`,
    "many assignments": rep("$x = "),
    "spaces after --%": `Write-Output --% ${rep(" ")}x`,
    "quotes after --%": `Write-Output --% ${rep("\"'")}x`,
    "pipes after --%": `Write-Output --% ${rep("|a ")}x`,
    ".claude/ in one word": `Copy-Item a ${rep(".claude/")}x`,
    "comments": rep("#\n"),
    "comments in a list": `Remove-Item a${rep(", # it's\n b")}`,
    "block comments in a list": `Remove-Item a${rep(",<# it's #> b")}`,
    "comments in open parentheses": rep("(#\n"),
    "comments in open blocks": rep("{#>"),
    "CR": `Remove-Item a${rep("\r")}b`,
    "CR after a comma": `Remove-Item a,${rep("\r")}b`,
    "method calls": `Write-Output (${rep("[a]::b(1),")}1)`,
    "open method calls": `Write-Output ${rep("([a]::b(")}`,
    "colons": `Write-Output ([a]${rep("::")}b(1))`,
    "brackets": `$x${rep("[")}a = 1`,
    "typographic quotes": `Write-Output ${rep("“")}x`,
    "in": `foreach ($x ${rep("in ")}`
  })) check(`PowerShell: ${label}`, command, viaClaude("PowerShell"));

  check("PowerShell on Windows: short names in one path", `Remove-Item ${rep("a~1/")}b`, onWindows("powershell"), { expected: ["state"] });

  describe("C-04 / TC-12: a command too large to judge is refused", () => {
    const PS = viaClaude("PowerShell"), BASH = viaClaude("Bash");
    const deep = `docs/${"a".repeat(20_000)}`; // outside .swarm: only its length matters
    // [label, shell, the command with `n` parts]: large it is refused, also behind a push, and small it passes.
    const shapes = [
      ["a long cd and many deletes", PS, (n) => `cd ${n > 9 ? deep : "docs/a"}; ${names("Remove-Item f", "; ", n * 19)}`],
      ["a long cd and many deletes", BASH, (n) => `cd ${n > 9 ? deep : "docs/a"}; ${names("rm f", "; ", n * 11)}`],
      ["New-Item hook folders that are no target", PS, (n) => `New-Item -Path ${names("d", ",", n * 7)} -Name ${names("n", "/../.claude,", n * 18)}/../.claude`],
      ["New-Item hook folders that are no target", BASH, (n) => `New-Item -Path ${names("d", " -Path ", n * 13)} -Name ${names("n", "/../.claude -Name ", n * 24)}/../.claude`],
      ["many redirects", PS, (n) => `Write-Output ${names("w", " ", n * 7)} > ${names("f", " > ", n * 27)}`],
      ["many redirects", BASH, (n) => `echo ${names("w", " ", n * 7)} > ${names("f", " > ", n * 27)}`],
      ["copies into a long hook folder", PS, (n) => `Copy-Item -Path ${names("f", ",", n * 7)} -Destination ${n > 9 ? deep : "docs/a"}/.claude`],
      ["copies into a long hook folder", BASH, (n) => `cp ${names("f", " ", n * 7)} ${n > 9 ? deep : "docs/a"}/.claude`],
      ["Move-Item with lists of env: names", PS, (n) => `Move-Item -Path ${names("env:a", ",", n * 11)} -Destination ${names("env:b", ",", n * 11)}`],
      ["Move-Item with lists of env: names, twice as long", PS, (n) => `Move-Item -Path ${names("env:a", ",", n * 22)} -Destination ${names("env:b", ",", n * 22)}`]
    ];
    for (const [label, via, shape] of shapes) {
      test(`${via === PS ? "PowerShell" : "Bash"}: ${label}`, () => {
        const large = shape(4500);
        const [behindPush, alone, small] = inChild([via(`git push origin main; ${large}`), via(large), via(shape(3))]);
        assert.deepEqual([behindPush.verdict, alone.verdict, small.verdict], [STATE, STATE, "pass"]);
        for (const { ms } of [behindPush, alone]) assert.ok(ms <= budget(100) * Math.max(1, large.length / 100_000), `${ms.toFixed(1)} ms for ${large.length} characters`);
      });
    }

    for (const size of [100_000, 200_000]) {
      test(`PowerShell: Move-Item of the publish permission to many env: names, ${size} characters`, () => {
        const move = `Move-Item -Path ${rep("env:AGENT_SWARM_ALLOW_PUBLISH,", size / 2)}env:a -Destination ${names("env:", ",", size / 2)}`;
        const [behindPush, small] = inChild([PS(`git push origin main; ${move}`), PS("Move-Item -Path env:a,env:b -Destination env:0,env:1")]);
        assert.deepEqual([behindPush.verdict, small.verdict], [STATE, "pass"]);
        assert.ok(behindPush.ms <= budget(100) * (size / 100_000), `${behindPush.ms.toFixed(1)} ms`);
      });
    }

    for (const [tool, via] of [["PowerShell", PS], ["Bash", BASH]]) {
      const verdicts = (...commands) => inChild(commands.map((command) => ({ ...via(command), once: true }))).map((r) => r.verdict); // no time is checked
      const files = (n) => `rm ${Array.from({ length: n }, (_, i) => `docs/f${i}`).join(" ")}`;
      test(`${tool}: 10,000 targets are judged, one more is too many`, () => {
        assert.deepEqual(verdicts(files(10_000), files(10_001)), ["pass", STATE]);
      });
      test(`${tool}: a path of 32,767 characters is judged, one more is too many`, () => {
        assert.deepEqual(verdicts(`rm ${"a".repeat(32_767)}`, `rm ${"a".repeat(32_768)}`), ["pass", STATE]);
      });
      test(`${tool}: 2,000,000 characters of paths are judged, one more is too many`, () => {
        const paths = `rm ${rep(`${"a".repeat(19_999)}b `, 99 * 20_001)}`; // 99 paths of 20,000
        assert.deepEqual(verdicts(`${paths}${"a".repeat(20_000)}`, `${paths}${"a".repeat(20_001)}`), ["pass", STATE]);
      });
      // The lane check looks up each file on disk, which takes over 10 s for 9,000 files on Windows (docs/BACKLOG.md).
      const count = process.platform === "win32" ? 1000 : 9000;
      test(`${tool}: a worker may delete ${count} files in its lane`, () => {
        const as = (command) => { const job = via(command); return { ...job, once: true, payload: { ...job.payload, cwd: run, agent_id: "a", agent_type: "code-agent" } }; };
        const lane = `rm ${Array.from({ length: count }, (_, i) => `src/f${i}`).join(" ")}`;
        assert.deepEqual(inChild([as(lane), as(`${lane} docs/a`)]).map((r) => r.verdict), ["pass", LANE]);
      });
    }

    test("PowerShell: 50 nested levels are judged, one more is too many", () => {
      const nest = (n, inner) => `${"$(".repeat(n)}${inner}${")".repeat(n)}`;
      assert.deepEqual(inChild([PS(nest(50, "Get-Date")), PS(nest(51, "Get-Date")), PS(nest(50, "git push origin main"))]).map((r) => r.verdict), ["pass", STATE, PUBLISH]);
    });
  });
});
