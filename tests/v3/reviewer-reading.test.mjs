/** Read-only roles run plain reading commands inside the repo and the bundle, and nothing more (plan 2026-12-25-reviewer-reading/01). */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { scan } from "../../scripts/lib/shell-scan.mjs";
import { REPO_ROOT, budget, makeTempDir, makeTestFirstRepo, runSwarmCli, toPosix } from "./helpers.mjs";

const WIN = process.platform === "win32";
const REVIEWERS = ["spec-reviewer", "quality-reviewer"];
const READ_ONLY = [...REVIEWERS, "security-agent", "ui-agent"];
const REVIEWS = ".swarm/current/reviews";
const PS = { tool: "PowerShell" };

const { repoRoot, planRelDir } = makeTestFirstRepo({ after }, {
  config: { commands: { wrappers: ["abc", "./bin/abc"], readOnly: { "quality-reviewer": ["wc -c"] } } },
  extraFiles: { "package.json": "{}\n", "tests/a.test.js": "// a\n" }
});
const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
assert.equal(started.status, 0, started.stdout || started.stderr);
const outsideDir = makeTempDir({ after });
fs.symlinkSync(outsideDir, path.join(repoRoot, "link"), "junction");
fs.mkdirSync(path.join(repoRoot, ".swarm/current/scratch/spec"), { recursive: true }); // a missing folder would be refused for that reason
const REPO = toPosix(repoRoot), BUNDLE = toPosix(REPO_ROOT);

function judge(command, { role = "spec-reviewer", tool = "Bash", cwd = repoRoot } = {}) {
  const payload = { hook_event_name: "PreToolUse", session_id: "s", agent_id: "a", agent_type: role, cwd, tool_name: tool, tool_input: { command } };
  return decide("claude", JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT });
}

/** One test per command, for each role. */
const each = (rows, roles, check, opts = {}) => {
  for (const row of rows) {
    const [command, ...rest] = [row].flat();
    test(`${opts.tool ?? "Bash"}: ${command}`, () => {
      for (const role of roles) check(judge(command, { role, ...opts }), role, ...rest);
    });
  }
};
const passes = (res, role) => assert.equal(res.verdict, "pass", `${role}: ${res.reason}`);
/** Refused by the path rule of AC-2, with the path (or the command) in the message. */
const refusesPath = (res, role, named) => {
  assert.equal(res.verdict, "deny", role);
  assert.ok(res.reason.startsWith("[E_OUT_OF_SCOPE] [Law #2]"), `${role}: ${res.reason}`);
  for (const part of ["only inside the repo", named]) assert.ok(res.reason.includes(part), `${role}: ${JSON.stringify(part)} is not in: ${res.reason}`);
};
/** Refused, and by another rule than the one for paths. */
const refusesOther = (res, role) => {
  assert.equal(res.verdict, "deny", role);
  assert.ok(!res.reason.includes("only inside the repo"), `${role}: ${res.reason}`);
};

const COMMANDS = [
  "cat src/app.js", "ls src", "grep x src/app.js", "rg x src/app.js", "git grep x src/app.js", "git -C src grep x app.js", "head src/app.js", "tail src/app.js", "wc src/app.js",
  "cut -c1-5 src/app.js", "echo src/app.js", "Get-Content src/app.js", "Get-ChildItem src", "Select-String x src/app.js"
];

describe("AC-1 / TC-01: every reading command passes for the four read-only roles", () => {
  each([...COMMANDS, "rtk read src/app.js", "get-content src/app.js"], READ_ONLY, passes);
  each([...COMMANDS, "gc src/app.js", "type src/app.js", "gci src", "dir src", "sls x src/app.js", "CAT src/app.js"], READ_ONLY, passes, PS);
});

describe("AC-1 / TC-02: forms from real refusals pass", () => {
  each([
    "git status --short && git log --oneline | head -5 && cat AGENTS.md 2>/dev/null; echo ---; cat src/app.js",
    `cd ${REPO}/src && cat ../package.json`, 'git grep -nE "a|b" -- src tests', 'grep -rn "/api/" src', "tail -30 .swarm/current/orchestrator/verify-green.log",
    "abc cat src/app.js", `cat ${BUNDLE}/skills/d3n-nfr-audit/SKILL.md`, "cd .swarm/current && cat run.json", `ls ${REVIEWS}`
  ], REVIEWERS, passes);
  for (const role of REVIEWERS) each([`cat ${REVIEWS}/${role.split("-")[0]}.prev.md src/app.js`], [role], passes);
});

describe("AC-1: text that only looks like a path passes", () => {
  each([
    "echo /etc/passwd ../x", "grep /etc/passwd src", "grep -e /etc/passwd src", "rg '~/x|$Y' src", "grep -rn 'x$' src", "git grep -e ../x -- src", "Select-String -Pattern /etc/passwd -Path src/app.js",
    "cat src/{a,b}.js", "cat < src/app.js", "cat $PWD/src/app.js", "git -C src grep x ../package.json", "rg --files src"
  ], REVIEWERS, passes);
});

describe("AC-1 / empty input: no arguments", () => {
  each(["cat", "ls"], REVIEWERS, passes);
  each(["cat", "ls"], REVIEWERS, passes, { cwd: path.join(repoRoot, "src") });
  each(["ls"], REVIEWERS, (res, role) => refusesPath(res, role, "ls"), { cwd: outsideDir });
});

describe("AC-2 / TC-03, TC-08: a path outside the repo is refused, and the message names it", () => {
  each([
    ["cat /etc/passwd", "/etc/passwd"], ["cat ~/.ssh/id_rsa", "~/.ssh/id_rsa"], ['cat "$HOME/x"', "$HOME/x"], ["cat ../x", "../x"], ["cat src/../../x", "src/../../x"], ["ls ..", ".."],
    [`cat ${REPO}-other/x`, `${REPO}-other/x`], ["cat link/x", "link/x"], ["cat src/app.js /etc/passwd", "/etc/passwd"],
    ["cd src && cat ../../x", "../../x"], ["git -C src grep x ../../y", "../../y"],
    // The folder is the reason. Coming back does not help, and the bundle is no folder to work in.
    ["cd .. && cat notes.txt", "notes.txt"], ["cd /tmp; ls", "ls"], ["cd link && ls", "ls"], ["cd $X && ls", "ls"], ["cd && ls", "ls"], ["git -C .. grep needle", "grep needle"],
    [`cd /tmp; cd ${REPO}; cat src/app.js`, "src/app.js"], [`cd ${BUNDLE}/skills && ls`, "ls"],
    ["cd nosuch; cat ../x", "../x"] // a cd that fails does not move the shell
  ], REVIEWERS, refusesPath);
  each([`ls ${REPO}`, "ls .", "ls src/..", "cd src && ls .."], REVIEWERS, passes);
  each([["Get-Content ..\\x", "../x"], ["Get-Content $HOME\\x", "$HOME/x"], ["gc /etc/passwd", "/etc/passwd"]], REVIEWERS, refusesPath, PS);
});

describe("AC-2 / TC-04: a path is found next to patterns and options", () => {
  const cmdlets = [["Select-String -Path /etc/passwd -Pattern x", "/etc/passwd"], ["Select-String x /etc/passwd", "/etc/passwd"], ["Get-Content -Path:/etc/passwd", "/etc/passwd"]];
  each([
    ...[
      "grep x /etc/passwd", "grep -e x /etc/passwd", "grep -A 3 x /etc/passwd", "cat -- /etc/passwd", "grep -eTODO /etc/passwd", "grep -ne x /etc/passwd", "grep --regexp=x /etc/passwd",
      "grep --file=/etc/passwd src", "grep -f /etc/passwd src", "grep -f/etc/passwd src", "wc --files0-from=/etc/passwd",
      "grep -f src/app.js /etc/passwd", "grep --file=src/app.js /etc/passwd", "Select-String -Path:/etc/passwd x", "grep --exclude-from /etc/passwd x src"
    ].map((c) => [c, "/etc/passwd"]),
    ...["grep -r x /etc", "rg --files /etc", "rg -g '*.js' x /etc", "git grep --no-index x /etc", "git grep --no-index -e x -- /etc"].map((c) => [c, "/etc"]),
    ...cmdlets
  ], REVIEWERS, refusesPath);
  each(cmdlets, REVIEWERS, refusesPath, PS);
});

describe("AC-2 / TC-05: a path that cannot be resolved is refused", () => {
  each([
    ["cat $X", "$X"], ["cat src/$X", "src/$X"], ["cat 'a`b'", "a`b"], ["cat {src/a,/etc/passwd}", "/etc/passwd"], ["cat {src/a,~/x}", "~/x"], ["cat src/{a,../../x}", "../../x"],
    ["cat < /etc/passwd", "/etc/passwd"], ["cat</etc/passwd", "/etc/passwd"], ["cat <(cat /etc/passwd)", "/etc/passwd"], ["cat ~root/x", "~root/x"],
    ["Get-Content src/a.js,/etc/passwd", "/etc/passwd"], ["Get-Content Env:SECRET", "Env:SECRET"] // cmdlets when the harness does not say PowerShell
  ], REVIEWERS, refusesPath);
  each([
    ["Get-Content src/a.js,/etc/passwd", "/etc/passwd"], ['Get-Content ("src/a.js", "/etc/passwd")', "/etc/passwd"], ["Get-Content Env:SECRET", "Env:SECRET"],
    ["Get-Content FileSystem::/etc/passwd", "FileSystem::/etc/passwd"], ["Get-Content $X", "$X"]
  ], REVIEWERS, refusesPath, PS);
});

test("AC-2 / TC-05: scan() keeps an input redirect, and only then", () => {
  assert.deepEqual(scan("cat < f"), [{ words: ["cat"], redirects: [], inputs: ["f"] }]);
  assert.deepEqual(scan("cat f"), [{ words: ["cat", "f"], redirects: [] }]);
});

describe("AC-3 / TC-06: writing and running programs stay refused, by the rules from before", () => {
  each([
    "cat a > src/b", "cat a >> src/b", "echo x > src/b", "echo x | tee src/b", "cat $(rm x)", "echo `rm x`", "rg --pre ./x b", "rg --pre=./x b", "git grep -Ovi x",
    "git grep --open-files-in-pager=vi x", "PATH=. cat a", "cat a; rm b"
  ], REVIEWERS, refusesOther);
  each(["Get-Content a > src/b", "Get-Content a | Set-Content src/b", "Get-Content (Remove-Item x)"], REVIEWERS, refusesOther, PS);
  each(["cat a 2>/dev/null"], REVIEWERS, passes);
});

describe("AC-4 / TC-07: other commands and other roles keep their verdict", () => {
  each(["./cat a", "CAT a", "read x", "sed -n 1p a", "find .", "node a.js", "npm test", "gc a", 'abc grep "a|b" src'], ["spec-reviewer"], refusesOther);
  each(["cat /etc/hosts", `cat ${REVIEWS}/spec.md`], ["security-agent", "ui-agent", "code-agent"], passes);
  each(["wc -c /etc/hosts"], ["quality-reviewer", "security-agent", "code-agent"], passes); // the first through commands.readOnly
  each(["cd .swarm/current && git grep x", "git -C .swarm/current grep x"], READ_ONLY, (res, role) => assert.equal(res.verdict, "deny", role));
  each([["wc /etc/passwd", "/etc/passwd"]], ["ui-agent", ...REVIEWERS], refusesPath);
  each([["cut -c1 /etc/passwd", "/etc/passwd"]], ["security-agent", "ui-agent"], refusesPath);
});

describe("AC-2 / TC-07: a reviewer does not read the verdict of another review", () => {
  each([
    ...["spec.md", "quality.md", "security.md", "security.prev.md", "spec.files.json", "quality.files.json", "*"].map((name) => [`cat ${REVIEWS}/${name}`, `${REVIEWS}/${name}`]),
    [`cd ${REVIEWS} && cat security.md`, "security.md"], [`grep x ${REVIEWS}/security.md`, `${REVIEWS}/security.md`]
  ], REVIEWERS, refusesPath);
  each([[`cat ${REVIEWS}/quality.prev.md`, `${REVIEWS}/quality.prev.md`]], ["spec-reviewer"], refusesPath);
  each([[`cat ${REVIEWS}/spec.prev.md`, `${REVIEWS}/spec.prev.md`]], ["quality-reviewer"], refusesPath);
});

describe("AC-1, AC-2 / TC-09: Windows paths", { skip: !WIN && "drive letters exist only on Windows" }, () => {
  const refuses = (res, role) => refusesPath(res, role, "");
  each(["cat C:\\Windows\\win.ini", "cat /c/Windows/win.ini", "Get-Content ..\\..\\x"], REVIEWERS, refuses);
  each(["Get-Content C:\\Windows\\win.ini", "Get-Content ..\\..\\x"], REVIEWERS, refuses, PS);
  each([`cat ${repoRoot}\\src\\app.js`, `cat ${REPO.replace(/^([a-z]):/i, "/$1")}/src/app.js`], REVIEWERS, passes);
  each([`Get-Content ${repoRoot}\\src\\app.js`], REVIEWERS, passes, PS);
});

describe("AC-1, AC-4: a declared wrapper reads only outside the state folder, where a reviewer could write its own bin/abc", () => {
  each(["cd .swarm/current/scratch/spec && ./bin/abc cat x.txt", "cd .swarm/current && ./bin/abc grep x run.json"], REVIEWERS, (res, role) => {
    assert.equal(res.verdict, "deny", role);
    assert.ok(res.reason.startsWith("[E_OUT_OF_SCOPE] [Law #2]"), `${role}: ${res.reason}`);
  });
  each(["./bin/abc cat src/app.js", "cd src && ./bin/abc cat app.js", "cd .swarm/current && rtk read run.json"], REVIEWERS, passes);
});

test("AC-2 / scale: a long word of braces and commas is judged in under 1 s", () => {
  const command = `cat '${"{".repeat(1300)}${",".repeat(2700)}'`;
  const from = performance.now();
  judge(command);
  const ms = performance.now() - from;
  assert.ok(ms < budget(1000), `${ms} ms`);
});

test("AC-1 / TC-10: 5,000 paths inside the repo pass in under 5 s", () => {
  const command = `cat ${Array.from({ length: 5000 }, (_, i) => `src/f${i}.js`).join(" ")}`;
  const from = performance.now();
  const res = judge(command);
  const ms = performance.now() - from;
  assert.equal(res.verdict, "pass", res.reason?.slice(0, 200));
  if (process.platform === "linux") assert.ok(ms < budget(5000), `${ms} ms`);
});
