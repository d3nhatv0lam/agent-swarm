/**
 * What `verify`, `close`, `task done` and every refusal show without --json
 * (docs/specs/2026-12-27-project-init/contracts.md, C-02 and C-03). Plan 01-root-fixes: TC-07 to TC-14.
 * Every text is copied from the contracts; the --json objects of TC-14 are written by hand from the version before.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import { REPO_ROOT, gitRun, loadModels, makeTempDir, makeTestFirstRepo, runSwarmCli, seedRed } from "./helpers.mjs";

const load = () => import("../../scripts/lib/explain.mjs");
const WIN = process.platform === "win32";
const PLAN = "docs/specs/2026-12-20-demo/plans/01-demo";
const LOG = ".swarm/current/orchestrator/verify-green.log";
const MODEL = loadModels(REPO_ROOT).weights.normal[0].model;

const ignoreLine = (exclude) =>
  `hint: if the tests or tools generated these files: during the run, a human adds a pattern to ${exclude}; after close, add it to .gitignore. A change of .gitignore during the run is out of scope unless a task owns it. If a done task recorded such a file, then also run task reopen <id> and finish that task again. If a worker wrote them, remove them or amend the plan`;
const SNAPSHOT_LINE =
  "hint: the test command changes tracked files, such as snapshots: the task that owns them must bring them up to date first, or a human changes the test command with plan amend";
const excludeOf = (cwd) => gitRun(cwd, ["rev-parse", "--git-path", "info/exclude"]).stdout.trim();

const linesOf = (text) => text.replace(/\n$/, "").split("\n");
const write = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const setConfig = (root, over = {}) =>
  write(root, ".swarm/config.json", JSON.stringify({ schema: "d3n-swarm/config@1", verify: { test: [process.execPath, ".swarm/t.mjs"], timeoutSec: 60 }, ...over }));

/** A started run whose test command runs the body that `script` stored last. */
function started(t, { config, extraFiles, root } = {}) {
  const repo = root ?? makeTestFirstRepo(t, { config: null, extraFiles }).repoRoot;
  setConfig(repo, config);
  const res = runSwarmCli(["start", PLAN, "--as", "claude", "--json"], { cwd: repo });
  assert.equal(res.status, 0, res.stdout || res.stderr);
  const token = res.json.token;
  const cli = (args, cwd = repo) => runSwarmCli(args, { cwd });
  const r = {
    root: repo,
    token,
    script: (body) => write(repo, ".swarm/t.mjs", `import fs from "node:fs";\n${body}\n`),
    verify: (cwd) => cli(["verify", "--token", token], cwd),
    verifyJson: () => cli(["verify", "--token", token, "--json"]).json,
    close: (...flags) => cli(["close", "--token", token, ...flags]),
    closeCodes: () => cli(["close", "--token", token, "--json"]).json.details.failures,
    task: (verb, id, ...args) => cli(["task", verb, id, ...args, "--token", token]),
    run: () => readRun(resolveRun(repo)).run
  };
  r.script("");
  return r;
}

const head = (exit, pass = false) => ["mode: green", `pass: ${pass}`, `exit: ${exit}`, `log: ${LOG}`];
const printing = (lines, exit = 1) => `process.stdout.write(${JSON.stringify(lines.map((l) => `${l}\n`).join(""))}); process.exitCode = ${exit};`;
const numbered = (n, prefix = "line ") => Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`);
const CHANGE = `fs.writeFileSync("new.txt", "n"); fs.appendFileSync("src/app.js", "// x\\n"); fs.rmSync("README.md");`;

describe("AC-4 (TC-07): verify names the files that the tests changed", () => {
  test("added, modified and deleted, in the plain output and in --json", (t) => {
    const r = started(t);
    r.script(CHANGE);
    const plain = r.verify();
    assert.equal(plain.status, 1, plain.stderr);
    assert.deepEqual(linesOf(plain.stdout), [
      ...head(0),
      "reason: the tests changed files",
      "  deleted README.md",
      "  added new.txt",
      "  modified src/app.js",
      ignoreLine(excludeOf(r.root))
    ]);

    gitRun(r.root, ["checkout", "--", "."]);
    fs.rmSync(path.join(r.root, "new.txt"));
    const json = r.verifyJson();
    assert.equal(json.treeChanged, true);
    assert.equal(json.changedCount, 3);
    assert.deepEqual(json.changedFiles, [
      { path: "README.md", change: "deleted" },
      { path: "new.txt", change: "added" },
      { path: "src/app.js", change: "modified" }
    ]);
    assert.equal("startError" in json, false);
    assert.equal(r.run().verify.ok, false);
  });

  for (const n of [20, 25]) {
    test(`${n} added files: 20 entries, and a count of the rest only above 20`, (t) => {
      const r = started(t);
      const names = numbered(n, "gen-").map((s) => `${s}.txt`);
      r.script(`for (const f of ${JSON.stringify(names)}) fs.writeFileSync(f, "x");`);
      assert.deepEqual(linesOf(r.verify().stdout).slice(4, -1), [
        "reason: the tests changed files",
        ...names.slice(0, 20).map((f) => `  added ${f}`),
        ...(n > 20 ? ["  +5 more"] : [])
      ]);
      for (const f of names) fs.rmSync(path.join(r.root, f));
      const json = r.verifyJson();
      assert.equal(json.changedCount, n);
      assert.deepEqual(json.changedFiles, names.slice(0, 20).map((f) => ({ path: f, change: "added" })));
    });
  }

  test("a passing run prints exactly the lines of before, and --json has no new field", (t) => {
    const r = started(t);
    r.script(`console.log("all good");`);
    assert.equal(r.verify().stdout, `${head(0, true).join("\n")}\n`);
    assert.deepEqual(Object.keys(r.verifyJson()).sort(), ["contentFp", "exit", "log", "mode", "ok", "pass", "timedOut", "treeChanged"]);
  });

  test("the hint looks at every changed file, not only the 20 shown", (t) => {
    const tracked = numbered(20, "a-");
    const r = started(t, { extraFiles: Object.fromEntries(tracked.map((f) => [f, ""])) });
    r.script(`for (const f of ${JSON.stringify(tracked)}) fs.appendFileSync(f, "x"); fs.writeFileSync("z.txt", "x");`);
    assert.equal(linesOf(r.verify().stdout).at(-1), ignoreLine(excludeOf(r.root)));
  });

  test("a file name with a line break stays on one line", { skip: WIN && "Windows forbids such names" }, (t) => {
    const r = started(t);
    r.script(`fs.writeFileSync("bad\\nname\\x1b[31m.txt", "x");`);
    assert.ok(linesOf(r.verify().stdout).includes("  added bad name [31m.txt"));
  });
});

describe("AC-5 (TC-08): the last lines of the log of a failing test", () => {
  const tail = (r, exit = 1, cwd) => {
    const res = r.verify(cwd);
    assert.equal(res.status, 1, res.stderr);
    const lines = linesOf(res.stdout);
    assert.deepEqual(lines.slice(0, 4), head(exit), res.stdout);
    return lines.slice(4);
  };

  test("the last 10 non-empty of 30 lines, also from a subfolder, and the failure is recorded", (t) => {
    const r = started(t);
    const lines = numbered(30);
    r.script(printing([...lines.slice(0, 25), "", "", ...lines.slice(25), ""]));
    const expected = ["last lines of the log:", ...lines.slice(20)];
    assert.deepEqual(tail(r), expected);
    assert.deepEqual(tail(r, 1, path.join(r.root, "src")), expected);
    const { ok, exit } = r.run().verify;
    assert.deepEqual([ok, exit], [false, 1]);
  });

  test("a line is cut at 300 characters", (t) => {
    const r = started(t);
    r.script(printing(["a".repeat(300), "b".repeat(301)]));
    assert.deepEqual(tail(r), ["last lines of the log:", "a".repeat(300), "b".repeat(300)]);
  });

  test("a log over 64 KB ends with its own last lines", (t) => {
    const r = started(t);
    r.script(printing([...numbered(3000, `${"x".repeat(40)} `), ...numbered(10, "end ")]));
    assert.deepEqual(tail(r), ["last lines of the log:", ...numbered(10, "end ")]);
  });

  test("only the last 64 KB are read", (t) => {
    const r = started(t);
    // 10 lines of 10,000 bytes: at most 6 whole ones and one cut one fit into 65,536 bytes.
    r.script(printing(numbered(10, "row ").map((l) => l.padEnd(10000, "."))));
    const lines = tail(r).slice(1);
    assert.ok(lines.length === 6 || lines.length === 7, `${lines.length} lines`);
    assert.ok(lines.at(-1).startsWith("row 10"));
    assert.equal(lines.some((l) => /^row 0[123]/.test(l)), false);
  });

  test("escape sequences and other control characters do not reach the terminal", (t) => {
    const r = started(t);
    r.script(printing(["\x1b[31mred\x1b[0m\x07\x07 end\u2028next"]));
    assert.deepEqual(tail(r), ["last lines of the log:", " [31mred [0m  end next"]);
  });

  test("an empty log gives no line and no reason", (t) => {
    const r = started(t);
    r.script("process.exitCode = 1;");
    assert.deepEqual(tail(r), []);
  });

  test("CRLF lines carry no trailing space", (t) => {
    const r = started(t);
    r.script(printing(["one\r", "two\r"]));
    assert.deepEqual(tail(r), ["last lines of the log:", "one", "two"]);
  });

  test("tests that exit 0 but change a file show no log lines", (t) => {
    const r = started(t);
    r.script(`console.log("all good"); fs.appendFileSync("README.md", "x\\n");`);
    // From a subfolder too: README.md is still known as tracked.
    assert.deepEqual(linesOf(r.verify(path.join(r.root, "src")).stdout), [...head(0), "reason: the tests changed files", "  modified README.md", SNAPSHOT_LINE]);
  });

  test("a timeout shows the log", (t) => {
    const r = started(t, { config: { verify: { test: [process.execPath, ".swarm/t.mjs"], timeoutSec: 3 } } });
    r.script(`console.log("before the hang"); setInterval(() => {}, 1000);`);
    assert.deepEqual(tail(r, 124), ["last lines of the log:", "before the hang"]);
    assert.equal(r.run().verify.timedOut, true);
  });

  test("failing tests that change a tracked file: files, the snapshot hint, then the log", (t) => {
    const r = started(t);
    r.script(`fs.appendFileSync("README.md", "snapshot\\n"); ${printing(["boom"])}`);
    assert.deepEqual(tail(r), ["reason: the tests changed files", "  modified README.md", SNAPSHOT_LINE, "last lines of the log:", "boom"]);
  });
});

describe("AC-5 (TC-09): a test command that cannot start", () => {
  const startFails = (t, program, exit, startError, prepare = () => {}) => {
    const r = started(t, { config: { verify: { test: [program] } } });
    prepare(r.root);
    const plain = r.verify();
    assert.equal(plain.status, 1, plain.stderr);
    assert.deepEqual(linesOf(plain.stdout), [...head(exit), `reason: ${startError}`]);
    const json = r.verifyJson();
    assert.deepEqual([json.exit, json.pass, json.startError], [exit, false, startError]);
    const { ok, exit: recorded } = r.run().verify;
    assert.deepEqual([ok, recorded], [false, exit]);
  };

  test("a missing program: exit 127 and program not found", (t) => {
    startFails(t, "./no-such-runner", 127, "program not found: ./no-such-runner");
  });

  test("a file without the executable bit: exit 126 and cannot start", { skip: WIN && "executable bits" }, (t) => {
    startFails(t, ".swarm/noexec", 126, "cannot start .swarm/noexec: EACCES", (root) => fs.writeFileSync(path.join(root, ".swarm/noexec"), "#!/bin/sh\n", { mode: 0o644 }));
  });

  test("a command that ends with 127 and writes a log has no startError", (t) => {
    const r = started(t);
    r.script(printing(["sh: foo: command not found"], 127));
    assert.deepEqual(linesOf(r.verify().stdout), [...head(127), "last lines of the log:", "sh: foo: command not found"]);
    assert.equal("startError" in r.verifyJson(), false);
  });
});

/** The exclude file that the hint of `verify` names, as a user reads it. */
function followHint(res, cwd, pattern) {
  const named = /a human adds a pattern to (.+?); after close/.exec(res.stdout + res.stderr)?.[1];
  assert.ok(named, res.stdout + res.stderr);
  const file = path.resolve(cwd, named);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${pattern}\n`);
}
const scopeOf = (r) => r.closeCodes().filter((f) => f.code === "E_OUT_OF_SCOPE");
const GENERATE = `fs.mkdirSync("gen", { recursive: true }); fs.writeFileSync("gen/out.txt", String(Date.now()));`;

describe("AC-6 (TC-10): the way out for generated files", () => {
  const wayOut = (r) => {
    r.script(GENERATE);
    const failed = r.verify();
    assert.ok(linesOf(failed.stdout).includes("pass: false"), failed.stdout);
    assert.deepEqual(scopeOf(r).flatMap((f) => f.paths.map((p) => p.path)), ["gen/out.txt"]);
    followHint(failed, r.root, "gen/");
    assert.deepEqual(linesOf(r.verify().stdout), head(0, true));
    assert.deepEqual(scopeOf(r), []);
  };

  test("the pattern in the named exclude file makes verify pass and close stop naming the file", (t) => {
    wayOut(started(t));
  });

  test("the same in a linked worktree", (t) => {
    const main = makeTestFirstRepo(t, { config: null }).repoRoot;
    const root = path.join(makeTempDir(t), "linked");
    gitRun(main, ["worktree", "add", "-q", "-b", "feat/linked", root]);
    wayOut(started(t, { root }));
  });

  test("a file that a done task recorded also needs task reopen and finishing again", (t) => {
    const r = started(t);
    seedRed(r.root, r.token);
    const finish = () => {
      for (const res of [r.task("start", "t-1", "--model", MODEL), r.task("done", "t-1")]) assert.equal(res.status, 0, res.stderr);
    };
    assert.equal(r.task("start", "t-1", "--model", MODEL).status, 0);
    write(r.root, "src/gen.txt", "by the worker's tools\n");
    assert.equal(r.task("done", "t-1").status, 0);

    r.script(`fs.writeFileSync("src/gen.txt", String(Date.now()));`);
    followHint(r.verify(), r.root, "src/gen.txt");
    assert.deepEqual(linesOf(r.verify().stdout), head(0, true));
    const refused = r.close();
    const lines = linesOf(refused.stderr);
    assert.ok(lines.includes("E_OUT_OF_SCOPE: src/gen.txt (done-task-changed)"), refused.stderr);
    assert.equal(lines.at(-1), ignoreLine(excludeOf(r.root)));

    assert.equal(r.task("reopen", "t-1").status, 0);
    finish();
    assert.deepEqual(scopeOf(r), []);
  });
});

/** `close` with every gate failing: a wrong token, a paused run, a moved HEAD, a changed plan and two stray files. */
function everything(t, names = ["README.md", "new.txt"]) {
  const r = started(t);
  gitRun(r.root, ["commit", "-q", "--allow-empty", "-m", "moved"]);
  fs.appendFileSync(path.join(r.root, PLAN, "plan.md"), "changed\n");
  for (const name of names) fs.appendFileSync(path.join(r.root, name), "x\n");
  const paths = resolveRun(r.root);
  const { run } = readRun(paths);
  writeRun(paths, { ...run, status: "PAUSED" }, run.rev);
  const close = (...flags) => runSwarmCli(["close", "--token", "wrong", ...flags], { cwd: r.root });
  return { r, close };
}
const CODES = ["E_NOT_OWNER", "E_PAUSED", "E_TASKS_OPEN", "E_HEAD_MOVED", "E_PLAN_CHANGED", "E_OUT_OF_SCOPE", "E_REVIEW_INVALID", "E_REVIEW_INVALID", "E_NO_EVIDENCE", "E_NO_LESSONS"];
const MESSAGE = `close refused: ${CODES.join(", ")}`;

describe("AC-7 (TC-13): close and task done name each failure and file", () => {
  test("one line per failure and per file, then the hint for untracked files", (t) => {
    const { r, close } = everything(t);
    const res = close();
    assert.equal(res.status, 2);
    const lines = linesOf(res.stderr);
    assert.match(lines[0], /^E_NOT_OWNER \(R-025\): /);
    assert.equal(lines[1], `reason: ${MESSAGE}`);
    assert.equal(lines.length, 2 + 11 + 1, res.stderr);
    assert.deepEqual(lines.filter((l) => l.endsWith(" ")), []);
    assert.match(lines[2], /^E_NOT_OWNER:?\s*$/);
    assert.match(lines[3], /^E_PAUSED:?\s*$/);
    assert.match(lines[4], /^E_TASKS_OPEN: .*\bt-test\b.*\bt-1\b/);
    assert.match(lines[5], /^E_HEAD_MOVED:?\s*$/);
    assert.match(lines[6], /^E_PLAN_CHANGED:?\s*$/);
    assert.deepEqual(lines.slice(7), [
      "E_OUT_OF_SCOPE: README.md (unowned)",
      "E_OUT_OF_SCOPE: new.txt (unowned)",
      "E_REVIEW_INVALID: spec MISSING",
      "E_REVIEW_INVALID: quality MISSING",
      "E_NO_EVIDENCE: MISSING",
      "E_NO_LESSONS: NO_HANDOVER",
      ignoreLine(excludeOf(r.root))
    ]);
  });

  test("TC-14: --json of that refusal is what it was, without a hint", (t) => {
    const { close } = everything(t);
    const res = close("--json");
    assert.equal(linesOf(res.stdout).length, 1);
    const open = ["t-test", "t-1"];
    assert.deepEqual(JSON.parse(res.stdout), {
      ok: false,
      code: "E_NOT_OWNER",
      rule: "R-025",
      message: MESSAGE,
      details: {
        failures: [
          { code: "E_NOT_OWNER", rule: "R-025" },
          { code: "E_PAUSED", rule: "R-035" },
          { code: "E_TASKS_OPEN", rule: "R-008", open },
          { code: "E_HEAD_MOVED", rule: "R-011" },
          { code: "E_PLAN_CHANGED", rule: "R-032" },
          { code: "E_OUT_OF_SCOPE", rule: "R-020", paths: [{ path: "README.md", reason: "unowned" }, { path: "new.txt", reason: "unowned" }] },
          { code: "E_REVIEW_INVALID", rule: "R-005", kind: "spec", reason: "MISSING" },
          { code: "E_REVIEW_INVALID", rule: "R-005", kind: "quality", reason: "MISSING" },
          { code: "E_NO_EVIDENCE", rule: "R-001", reason: "MISSING" },
          { code: "E_NO_LESSONS", rule: "R-009", reason: "NO_HANDOVER" }
        ],
        open
      }
    });
  });

  test("a file name with a line break and an escape sequence stays on one line", { skip: WIN && "Windows forbids such names" }, (t) => {
    const r = started(t);
    write(r.root, "bad\nname\x1b[31m.txt", "x");
    const res = r.close();
    assert.ok(linesOf(res.stderr).includes("E_OUT_OF_SCOPE: bad name [31m.txt (unowned)"), res.stderr);
    assert.equal(res.stderr.includes("\x1b"), false);
  });

  test("tracked files only, in close: no hint", (t) => {
    const r = started(t);
    fs.appendFileSync(path.join(r.root, "README.md"), "x\n");
    const lines = linesOf(r.close().stderr);
    assert.ok(lines.includes("E_OUT_OF_SCOPE: README.md (unowned)"), lines.join("\n"));
    assert.equal(lines.some((l) => l.startsWith("hint:")), false);
  });

  for (const [n, extra] of [[20, []], [21, ["E_OUT_OF_SCOPE: +1 more"]]]) {
    test(`task done with ${n} stray files: at most 20 lines, the reason and the hint`, (t) => {
      const r = started(t);
      assert.equal(r.task("start", "t-test", "--model", MODEL).status, 0);
      const names = numbered(n, "stray-").map((s) => `${s}.txt`);
      for (const name of names) write(r.root, name, "x");
      const res = r.task("done", "t-test");
      assert.equal(res.status, 2);
      const lines = linesOf(res.stderr);
      assert.match(lines[0], /^E_OUT_OF_SCOPE \(R-020\): /);
      assert.deepEqual(lines.slice(1), [
        "reason: Out-of-scope or tampered paths detected",
        ...names.slice(0, 20).map((f) => `E_OUT_OF_SCOPE: ${f} (unowned)`),
        ...extra,
        ignoreLine(excludeOf(r.root))
      ]);
      assert.deepEqual(JSON.parse(r.task("done", "t-test", "--json").stdout), {
        ok: false,
        code: "E_OUT_OF_SCOPE",
        rule: "R-020",
        message: "Out-of-scope or tampered paths detected",
        details: { paths: names.map((f) => ({ path: f, reason: "unowned" })) }
      });
    });
  }

  test("task done with tracked strays only: no hint", (t) => {
    const r = started(t);
    assert.equal(r.task("start", "t-test", "--model", MODEL).status, 0);
    fs.appendFileSync(path.join(r.root, "README.md"), "x\n");
    const lines = linesOf(r.task("done", "t-test").stderr);
    assert.deepEqual(lines.slice(2), ["E_OUT_OF_SCOPE: README.md (unowned)"]);
  });
});

describe("AC-7 (TC-12, TC-14): the message of every refusal", () => {
  const COMMANDS = "start|status|close|resume|pause|takeover|abort|task|review|plan|spec|halt|escalate|park|settle|finish|auto|verify|try|update|init";
  const repo = (t, config = null) => makeTestFirstRepo(t, { config, withSpecJson: true }).repoRoot;
  const cli = (root, ...args) => runSwarmCli(args, { cwd: root });
  const START = ["start", PLAN, "--as", "claude"];

  /** Two lines: what was there, then the reason. --json is one document, with the fields of before. */
  function reasonLine(root, args, expected) {
    const json = cli(root, ...args, "--json");
    assert.equal(linesOf(json.stdout).length, 1, json.stdout);
    assert.deepEqual(json.json, expected);
    const plain = cli(root, ...args);
    assert.equal(plain.status, json.status);
    const lines = linesOf(plain.stderr);
    assert.equal(lines.length, 2, plain.stderr);
    assert.ok(lines[0].startsWith(`${expected.code} (${expected.rule ?? "none"}): `), plain.stderr);
    assert.equal(lines[1], `reason: ${expected.message}`);
  }

  test("E_BAD_BASE: a dirty tree and the branch main have different reasons", (t) => {
    const root = repo(t);
    write(root, "stray.txt", "x");
    reasonLine(root, START, { ok: false, code: "E_BAD_BASE", rule: "R-034", message: "Working tree has uncommitted changes", details: { reason: "dirty working tree" } });
    fs.rmSync(path.join(root, "stray.txt"));
    gitRun(root, ["checkout", "-q", "main"]);
    reasonLine(root, START, {
      ok: false,
      code: "E_BAD_BASE",
      rule: "R-034",
      message: 'Cannot start a run on protected branch "main"',
      details: { reason: "protected branch", branch: "main", protected: ["main", "master"] }
    });
  });

  test("an unknown command and a missing command", (t) => {
    const root = repo(t);
    // The contracts fix no place for init in the list: the same names in any order.
    const listed = linesOf(cli(root, "bogus").stderr)[1].split("Expected: ")[1];
    assert.deepEqual(listed.split("|").sort(), COMMANDS.split("|").sort());
    for (const [args, command, message] of [
      [["bogus"], "bogus", `Unknown command "bogus". Expected: ${listed}`],
      [[], null, `Missing command. Expected: ${listed}`]
    ]) {
      const expected = { ok: false, code: "E_USAGE", rule: null, message, details: { command } };
      // Without a command, --json is the only argument, so it becomes the command.
      if (command === null) {
        const lines = linesOf(cli(root, ...args).stderr);
        assert.deepEqual(lines.slice(1), [`reason: ${message}`]);
      } else {
        reasonLine(root, args, expected);
      }
    }
  });

  test("E_USAGE with a specDir: the message stands once", (t) => {
    const root = repo(t);
    reasonLine(root, ["settle", "nowhere"], { ok: false, code: "E_USAGE", rule: null, message: "Not a spec folder: nowhere", details: { specDir: "nowhere" } });
  });

  test("every command that refuses shows the message of its error", (t) => {
    const root = repo(t);
    for (const args of [
      ["verify", "--token", "x"],
      ["close", "--token", "x"],
      ["task", "done", "t-1", "--token", "x"],
      ["task", "nope"],
      ["review", "nope"],
      ["plan", "nope"],
      ["abort"],
      ["pause"],
      ["start"]
    ]) {
      const { code, message } = cli(root, ...args, "--json").json;
      const res = cli(root, ...args);
      const lines = linesOf(res.stderr);
      const shown = message === code || lines[0].includes(message);
      assert.equal(lines.filter((l) => l === `reason: ${message}`).length, shown ? 0 : 1, `${args.join(" ")}: ${res.stderr}`);
      assert.ok(shown || lines[1] === `reason: ${message}`, res.stderr);
    }
  });

  test("control characters in a first line from details.hint, and in a halt reason, do not reach the terminal", { skip: WIN && "Windows forbids such names" }, (t) => {
    const root = repo(t, { autonomy: "full" });
    const spec = "docs/specs/demo\x1b[31mx";
    fs.cpSync(path.join(root, "docs/specs/2026-12-20-demo"), path.join(root, spec), { recursive: true });
    gitRun(root, ["add", "-A"]);
    gitRun(root, ["commit", "-qm", "odd name"]);
    const res = cli(root, "finish", spec);
    assert.match(res.stderr, /^E_BASELINE_CHANGED .*docs\/specs\/demo \[31mx/);
    assert.equal(res.stderr.includes("\x1b"), false, res.stderr);

    assert.equal(cli(root, "halt", "docs/specs/2026-12-20-demo", "--reason", "a\x1b[31mb").status, 0);
    assert.deepEqual(linesOf(cli(root, ...START).stderr).slice(1), ["reason: a [31mb"]);
  });

  test("update refused by a run in a folder with an escape sequence prints no control character", { skip: WIN && "Windows forbids such names" }, (t) => {
    const root = path.join(makeTempDir(t), "odd\x1b[31m");
    fs.renameSync(repo(t, {}), root);
    started(t, { root });
    const res = cli(root, "update");
    assert.match(res.stderr, /^E_RUN_EXISTS /);
    assert.doesNotMatch(res.stderr, /[^\P{Cc}\n]/u, JSON.stringify(res.stderr));
    assert.ok(linesOf(res.stderr).includes(`the run is in ${root.replace("\x1b", " ")}`), JSON.stringify(res.stderr));
  });

  test("no line twice when the first line or the details already hold the reason", (t) => {
    const root = repo(t, { autonomy: "full" });
    const finish = linesOf(cli(root, "finish", "docs/specs/2026-12-20-demo").stderr); // E_BASELINE_CHANGED: its hint is "stop: <message>"
    assert.equal(finish.length, 1, finish.join("\n"));
    assert.equal(cli(root, "halt", "docs/specs/2026-12-20-demo", "--reason", "ask a human").status, 0);
    const halted = linesOf(cli(root, ...START).stderr);
    assert.match(halted[0], /^E_SPEC_HALTED /);
    assert.deepEqual(halted.slice(1), ["reason: ask a human"]);
  });
});

describe("AC-6, AC-7: the helpers of scripts/lib/explain.mjs", () => {
  test("clean replaces each run of control and separator characters with one space", async () => {
    const { clean } = await load();
    assert.equal(clean("a\r\n\x1b\x07b\u2028\u2029c\u0000d\u202ee é"), "a b c d e é");
  });

  test("ignoreHint gives none when git cannot answer", async (t) => {
    const { ignoreHint } = await load();
    assert.equal(ignoreHint(makeTempDir(t), ["a.txt"], { verify: true }), null);
  });
});
