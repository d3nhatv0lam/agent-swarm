/** `packages` of a plan task (docs/specs/2026-12-25-live-run-fixes, plan 02, contract C-03: TC-01 to TC-10). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as amendCmd from "../../scripts/lib/cmd/amend.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  loadModels,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTestFirstRepo,
  runSwarmCli,
  seedGreen,
  seedRed
} from "./helpers.mjs";

const NPM = ["package.json", "package-lock.json"];
const LIST = ["react", "@types/node", "vite@^7"];

// The keys that 0.7.0 writes for a task that was never started.
const TASK_KEYS_070 = ["attempts", "deps", "globs", "history", "id", "model", "quotaRetries", "role", "state", "weight"];
const BRIEF_KEYS_070 = [
  "acs", "contractNotes", "contracts", "deps", "exitRecord", "globs", "ok", "role", "rules", "state", "task", "testFiles", "weight"
];

const code = (over = {}) => ({
  id: "t-1", role: "code-agent", globs: ["src/**", ...NPM], weight: "normal", deps: [], acs: ["AC-1"], ...over
});
const tester = (over = {}) => ({
  id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"], ...over
});
const planOf = (...tasks) => makePlanObject({ tasks: [tester(), ...tasks] });
const numbered = (n) => Array.from({ length: n }, (_, i) => `pkg-${i + 1}`);

const cli = (repo, ...args) => runSwarmCli([...args, "--json"], { cwd: repo.repoRoot });
const out = (res) => res.stdout || res.stderr;

function writePlan(repo, plan) {
  fs.writeFileSync(path.join(repo.planDir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`, "utf8");
}

function check(repo, plan) {
  writePlan(repo, plan);
  return cli(repo, "plan", "check", repo.planRelDir);
}

function assertAccepted(repo, plan, label) {
  const res = check(repo, plan);
  assert.equal(res.status, 0, `${label}: ${out(res)}`);
  assert.equal(res.json.ok, true, label);
}

/** Refused with exactly these errors, in any order. */
function assertErrors(repo, plan, expected, label) {
  const res = check(repo, plan);
  assert.equal(res.status, 2, `${label}: ${out(res)}`);
  assert.equal(res.json.code, "E_PLAN_INVALID", label);
  const sorted = (list) => [...list].sort((a, b) => (a.kind < b.kind ? -1 : 1));
  assert.deepEqual(sorted(res.json.details.errors), sorted(expected), label);
}

/** Refused by the schema at exactly these paths, and not because `packages` is an unknown key. */
function assertSchemaPaths(repo, packages, paths, label) {
  const res = check(repo, planOf(code({ packages })));
  assert.equal(res.status, 2, `${label}: ${out(res)}`);
  assert.equal(res.json.code, "E_PLAN_INVALID", label);
  const errors = res.json.details.errors;
  for (const e of errors) {
    assert.equal(e.kind, "schema", `${label}: ${JSON.stringify(e)}`);
    assert.equal(e.file, "plan.json", `${label}: ${JSON.stringify(e)}`);
    assert.doesNotMatch(e.message, /Additional property/, label);
  }
  assert.deepEqual([...new Set(errors.map((e) => e.path))].sort(), [...paths].sort(), label);
}

function startRun(t, plan) {
  const repo = makeTestFirstRepo(t, { plan });
  const started = cli(repo, "start", repo.planRelDir, "--as", "claude");
  assert.equal(started.status, 0, out(started));
  const paths = resolveRun(repo.repoRoot);
  return {
    ...repo,
    token: started.json.token,
    runFile: path.join(paths.currentDir, "run.json"),
    snapFile: path.join(paths.currentDir, "plan.snapshot.json"),
    task: (id) => readRun(paths).run.tasks.find((x) => x.id === id),
    run: () => readRun(paths).run
  };
}

function assertRunPackages(repo, plan, label) {
  for (const pt of plan.tasks) {
    const task = repo.task(pt.id);
    assert.ok(task, `${label}: ${pt.id} is in run.json`);
    if (pt.packages) assert.deepEqual(task.packages, pt.packages, `${label}: ${pt.id}`);
    else assert.equal(Object.hasOwn(task, "packages"), false, `${label}: ${pt.id} has no packages key`);
  }
}

describe("AC-1: entries of packages", () => {
  test("AC-1 / TC-01: registry names with an optional version, tag or range pass, also twice", (t) => {
    const repo = makeTestFirstRepo(t);
    assertAccepted(repo, planOf(code({ packages: LIST })), "TC-01");
    const more = [
      "a", "7zip", "lodash.merge", "a_b-c~d", "@scope/a.b", "@types/node@22.1.0", "react@latest", "react@18.2.0-rc.1+build",
      "a@~1.2", "a@>=1", "a@<3", "a@=1", "a@*", "a@^1||^2", "foo.tgz2", "tgz", "tar", "a@1.x", "react", "react"
    ];
    assertAccepted(repo, planOf(code({ packages: more })), "more valid forms");
  });

  test("AC-1 / TC-02: 1 and 50 entries pass; none, 51 and a value that is no list are schema errors", (t) => {
    const repo = makeTestFirstRepo(t);
    assertAccepted(repo, planOf(code({ packages: numbered(1) })), "1 entry");
    assertAccepted(repo, planOf(code({ packages: numbered(50) })), "50 entries");
    for (const [label, value] of [["[]", []], ["51 entries", numbered(51)], ["null", null], ["string", "react"], ["object", { react: "1" }]]) {
      assertSchemaPaths(repo, value, ["$.tasks[1].packages"], label);
    }
  });

  // Each refused entry stands next to valid ones, so every entry has to be judged on its own.
  const REFUSED = {
    "TC-01 range with a space": ["a@>=1 <3"],
    "TC-02 empty and options": ["", "-g", "--prefix"],
    "TC-03 folders, URLs, archives and aliases": [
      "react@.", "react@..", "react@$(id)", "https://x/y.tgz", "git+ssh://x", "user/repo", "./local", "../x", "C:\\x",
      "foo.tgz", "foo@x.TGZ", "a@npm:b", "a@file:b"
    ],
    "more archives and paths": [
      "foo.tar", "foo.tar.gz", "foo@1.TaR.gZ", "@scope/foo.tgz", ".", "..", "/abs", "~/x", "a/../b", "a@../b", "a@user/repo",
      "a@link:b", "a@workspace:*", "a@https://x/y"
    ],
    "shell syntax and white space": [
      "a;id", "a&&id", "a|id", "a`id`", "a@`id`", "a@1;id", "a@1&id", "$HOME", "a@$X", "a'b", 'a"b', "a b", " a", "a ", "a\n", "a@1\n--global", "a@1\t"
    ],
    "incomplete or unusual names": ["react@", "@types", "@types/", "@/node", "@a/b/c", "a@1@2", "a@-g", "React", ".a", "_a", "réact", "a@é"],
    "no string": [null, 7, true, ["react"], { name: "react" }]
  };
  for (const [label, bad] of Object.entries(REFUSED)) {
    test(`AC-1 / TC-01, TC-02, TC-03: schema error for each entry of: ${label}`, (t) => {
      const repo = makeTestFirstRepo(t);
      assertSchemaPaths(repo, ["react", ...bad, "vite@^7"], bad.map((_, i) => `$.tasks[1].packages[${i + 1}]`), label);
    });
  }

  test("AC-1: start refuses a plan with a bad entry and creates no run", (t) => {
    const repo = makeTestFirstRepo(t, { plan: planOf(code({ packages: ["react", "../x"] })) });
    const res = cli(repo, "start", repo.planRelDir, "--as", "claude");
    assert.equal(res.status, 2, out(res));
    assert.equal(res.json.code, "E_PLAN_INVALID");
    assert.match(JSON.stringify(res.json.details.errors), /packages\[1\]/);
    assert.equal(fs.existsSync(resolveRun(repo.repoRoot).currentDir), false);
  });
});

describe("AC-2: files and role of a task with packages", () => {
  test("AC-2 / TC-04: packages-files names the missing manifest, lockfile or both", (t) => {
    const repo = makeTestFirstRepo(t);
    const cases = [
      [["src/**", "package.json"], ["lockfile"]],
      [["src/**", "package-lock.json"], ["package.json"]],
      [["src/**"], ["package.json", "lockfile"]],
      [[], ["package.json", "lockfile"]],
      // Only the files in the repo root count, and only the four lockfiles of C-03.
      [["web/package.json", "web/yarn.lock"], ["package.json", "lockfile"]],
      [["package.json", "bun.lockb", "npm-shrinkwrap.json"], ["lockfile"]]
    ];
    for (const [globs, missing] of cases) {
      const res = check(repo, planOf(code({ globs, packages: LIST })));
      const label = JSON.stringify(globs);
      assert.equal(res.status, 2, `${label}: ${out(res)}`);
      assert.equal(res.json.code, "E_PLAN_INVALID", label);
      const [error, ...rest] = res.json.details.errors;
      assert.deepEqual(rest, [], label);
      assert.deepEqual({ ...error, missing: [...(error.missing ?? [])].sort() }, { kind: "packages-files", task: "t-1", missing: [...missing].sort() }, label);
    }

    const plain = runSwarmCli(["plan", "check", repo.planRelDir], { cwd: repo.repoRoot });
    assert.equal(plain.status, 2);
    assert.match(plain.stdout + plain.stderr, /packages-files.*t-1.*lockfile/);
  });

  test("AC-2 / TC-04: package.json with any one of the four lockfiles passes, also through a wildcard", (t) => {
    const repo = makeTestFirstRepo(t);
    for (const globs of [
      ["package.json", "package-lock.json"],
      ["package.json", "pnpm-lock.yaml"],
      ["package.json", "yarn.lock"],
      ["package.json", "bun.lock"],
      ["*.json", "yarn.lock"],
      ["package*.json"]
    ]) {
      assertAccepted(repo, planOf(code({ globs: ["src/**", ...globs], packages: LIST })), JSON.stringify(globs));
    }
  });

  test("AC-2 / TC-04: each task is checked with its own globs", (t) => {
    const repo = makeTestFirstRepo(t);
    const other = code({ id: "t-2", globs: ["lib/**"], packages: ["zod"] });
    assertErrors(
      repo,
      planOf(code({ packages: LIST }), other),
      [{ kind: "packages-files", task: "t-2", missing: ["package.json", "lockfile"] }],
      "the files of t-1 do not help t-2"
    );
  });

  test("AC-2 / TC-05: packages-role for every role but code-agent and test-agent", (t) => {
    const repo = makeTestFirstRepo(t);
    for (const role of ["docs-agent", "security-agent", "ui-agent"]) {
      assertErrors(
        repo,
        planOf(code({ role, globs: ["docs-out/**", ...NPM], packages: LIST })),
        [{ kind: "packages-role", task: "t-1", role }],
        role
      );
    }
    assertErrors(
      repo,
      planOf(code({ role: "docs-agent", globs: ["docs-out/**", "package.json"], packages: LIST })),
      [
        { kind: "packages-role", task: "t-1", role: "docs-agent" },
        { kind: "packages-files", task: "t-1", missing: ["lockfile"] }
      ],
      "both errors at once"
    );
    assertAccepted(repo, planOf(code({ packages: LIST })), "code-agent");
    assertAccepted(repo, makePlanObject({ tasks: [tester({ globs: ["tests/**", ...NPM], packages: LIST })] }), "test-agent");
  });
});

describe("AC-3: start", () => {
  test("AC-3 / TC-06: start copies the same list, and writes no key for a task without packages", (t) => {
    const list = ["vite@^7", "react", "@types/node", "react"]; // not sorted and with a duplicate
    const repo = startRun(t, planOf(code({ packages: list }), code({ id: "t-2", globs: ["lib/**"] })));
    const raw = JSON.parse(fs.readFileSync(repo.runFile, "utf8"));
    const byId = Object.fromEntries(raw.tasks.map((x) => [x.id, x]));
    assert.deepEqual(byId["t-1"].packages, list);
    assert.deepEqual(Object.keys(byId["t-1"]).sort(), [...TASK_KEYS_070, "packages"].sort());
    assert.deepEqual(Object.keys(byId["t-2"]).sort(), TASK_KEYS_070);
    assert.deepEqual(Object.keys(byId["t-test"]).sort(), TASK_KEYS_070);
  });

  test("AC-3 / TC-06: 50 entries arrive complete in run.json and in the brief", (t) => {
    const repo = startRun(t, planOf(code({ packages: numbered(50) })));
    assert.deepEqual(repo.task("t-1").packages, numbered(50));
    assert.deepEqual(cli(repo, "task", "brief", "t-1").json.packages, numbered(50));
  });
});

describe("AC-4: plan amend", () => {
  const bare = code();
  const full = code({ packages: LIST });
  const lib = code({ id: "t-2", globs: ["lib/**"] });
  const CASES = {
    "adds packages to a task": [planOf(bare), planOf(full)],
    "removes the packages of a task": [planOf(full), planOf(bare)],
    "adds an entry": [planOf(full), planOf(code({ packages: [...LIST, "zod"] }))],
    "removes an entry": [planOf(full), planOf(code({ packages: LIST.slice(0, 2) }))],
    "changes the version of an entry": [planOf(full), planOf(code({ packages: ["react", "@types/node", "vite@^8"] }))],
    "only reorders the entries": [planOf(full), planOf(code({ packages: LIST.toReversed() }))],
    "adds a task with packages": [
      planOf(code({ globs: ["src/**"] })),
      planOf(code({ globs: ["src/**"] }), code({ id: "t-2", globs: ["lib/**", ...NPM], packages: ["zod"] }))
    ],
    "removes a task with packages": [planOf(lib, full), planOf(lib)],
    "moves the packages to another task": [
      planOf(full, lib),
      planOf(code({ globs: ["src/**"] }), code({ id: "t-2", globs: ["lib/**", ...NPM], packages: LIST }))
    ]
  };

  // What the question must show of each case.
  const SHOWN = {
    "adds packages to a task": 'packages.t-1 (none) -> ["react","@types/node","vite@^7"]',
    "changes the version of an entry": 'packages.t-1 ["react","@types/node","vite@^7"] -> ["react","@types/node","vite@^8"]',
    "only reorders the entries": 'packages.t-1 ["react","@types/node","vite@^7"] -> ["vite@^7","@types/node","react"]',
    "removes a task with packages": 'packages.t-1 ["react","@types/node","vite@^7"] -> (none)'
  };

  for (const [label, [before, after]] of Object.entries(CASES)) {
    test(`AC-4 / TC-07: an amend that ${label} needs a human, and writes only after the confirmation`, async (t) => {
      const repo = startRun(t, before);
      assertRunPackages(repo, before, "start");
      const runBytes = fs.readFileSync(repo.runFile);
      const snapBytes = fs.readFileSync(repo.snapFile);
      const assertUntouched = (step) => {
        assert.ok(fs.readFileSync(repo.runFile).equals(runBytes), `${step}: run.json is byte-identical`);
        assert.ok(fs.readFileSync(repo.snapFile).equals(snapBytes), `${step}: plan.snapshot.json is byte-identical`);
      };
      writePlan(repo, after);

      const noTty = cli(repo, "plan", "amend", "--reason", "packages", "--token", repo.token);
      assert.equal(noTty.status, 2, out(noTty));
      assert.equal(noTty.json.code, "E_AMEND_NEEDS_HUMAN");
      assertUntouched("no terminal");
      assert.ok(noTty.json.details.changes.length > 0);
      if (SHOWN[label]) assert.deepEqual(noTty.json.details.changes, [SHOWN[label]]);

      const amendWith = async (answer) => {
        const io = makeMockIo([answer]);
        const res = await amendCmd.amend(["--reason", "packages", "--json"], makeCmdCtx(repo.repoRoot, { io }));
        for (const change of noTty.json.details.changes) assert.ok(io.prompts[0].includes(change), io.prompts[0]);
        return res;
      };
      const wrong = await amendWith("no");
      assert.equal(wrong.exitCode, 2, JSON.stringify(wrong));
      assert.equal(wrong.result.code, "E_AMEND_NEEDS_HUMAN");
      assertUntouched("wrong answer");

      const confirmed = await amendWith("01-demo");
      assert.equal(confirmed.exitCode, 0, JSON.stringify(confirmed));
      assert.equal(confirmed.result.human, true);
      assert.deepEqual(repo.run().tasks.map((x) => x.id), after.tasks.map((x) => x.id));
      assertRunPackages(repo, after, "confirmed");
      assert.equal(repo.run().amendments.at(-1).human, true);
    });
  }

  test("a risky amend names every kind of change, and shows control characters escaped", (t) => {
    const before = { ...planOf(full), invariants: [{ id: "INV-01", text: "old" }] };
    const repo = startRun(t, before);
    const ac = { ...before.acs[0], ears: "THE SYSTEM SHALL \u001b[2K hide." };
    writePlan(repo, { ...before, acs: [ac], invariants: [], reviews: ["spec"], verify: { test: ["node", "-v"] } });
    const args = ["plan", "amend", "--reason", "x", "--token", repo.token];
    const { changes } = cli(repo, ...args).json.details;
    assert.deepEqual(changes, [
      `acs.AC-1.ears ${JSON.stringify(before.acs[0].ears)} -> "THE SYSTEM SHALL \\u001b[2K hide."`,
      'invariants.INV-01.id "INV-01" -> (none)',
      'invariants.INV-01.text "old" -> (none)',
      'reviews ["spec","quality"] -> ["spec"]',
      `verify.test ${before.verify ? JSON.stringify(before.verify.test) : "(none)"} -> ["node","-v"]`
    ]);
    const plain = runSwarmCli(args, { cwd: repo.repoRoot });
    for (const change of changes) assert.ok((plain.stdout + plain.stderr).includes(change), plain.stdout + plain.stderr);
  });

  test("a risky amend hides no entry: repeated ids, a new order, models and a task called constructor", async (t) => {
    const inv = (id, text) => ({ id, text });
    const ac = (id) => ({ id, ears: `THE SYSTEM SHALL do ${id}.` });
    const before = {
      ...planOf(full, code({ id: "constructor", globs: ["lib/**"] })),
      acs: [ac("AC-1"), ac("AC-2")],
      invariants: [inv("INV-01", "never delete")]
    };
    const repo = startRun(t, before);
    const changesOf = (over) => {
      writePlan(repo, { ...before, ...over });
      return cli(repo, "plan", "amend", "--reason", "x", "--token", repo.token).json.details?.changes;
    };
    assert.deepEqual(changesOf({ invariants: [inv("INV-01", "may delete"), inv("INV-01", "never delete")] }), [
      'invariants [{"id":"INV-01","text":"never delete"}] -> [{"id":"INV-01","text":"may delete"},{"id":"INV-01","text":"never delete"}]'
    ]);
    assert.deepEqual(changesOf({ acs: [ac("AC-2"), ac("AC-1")] }), ["acs: order changed"]);
    assert.deepEqual(changesOf({ acs: [ac("AC-2"), { ...ac("AC-1"), ears: "THE SYSTEM SHALL x." }] }), [
      'acs.AC-1.ears "THE SYSTEM SHALL do AC-1." -> "THE SYSTEM SHALL x."',
      "acs: order changed"
    ]);
    const [entry] = loadModels(REPO_ROOT).weights.normal;
    assert.deepEqual(changesOf({ models: { normal: [entry] } }).map((c) => c.split(" ")[0]), ["models.normal"]);
    const moved = planOf(code({ globs: ["src/**"] }), code({ id: "constructor", globs: ["lib/**", ...NPM], packages: ["zod"] }));
    assert.deepEqual(changesOf({ tasks: moved.tasks }), [
      'packages.t-1 ["react","@types/node","vite@^7"] -> (none)',
      'packages.constructor (none) -> ["zod"]'
    ]);
  });

  test("without a usable snapshot the question says so and lists the packages it would allow", (t) => {
    const repo = startRun(t, planOf(full));
    fs.writeFileSync(repo.snapFile, "{}");
    const { changes } = cli(repo, "plan", "amend", "--reason", "x", "--token", repo.token).json.details;
    assert.match(changes[0], /cannot be compared/);
    assert.deepEqual(changes.slice(1), ['packages.t-1 ["react","@types/node","vite@^7"]']);
  });

  test("AC-4 / TC-08: an amend that changes only the title, or a task without packages, needs no human and keeps the list", async (t) => {
    const plan = planOf(full, lib);
    const repo = startRun(t, plan);
    const amendFree = (next, label) => {
      writePlan(repo, next);
      const res = cli(repo, "plan", "amend", "--reason", label, "--token", repo.token);
      assert.equal(res.status, 0, `${label}: ${out(res)}`);
      assert.equal(res.json.human, false, label);
      assertRunPackages(repo, next, label);
    };
    amendFree({ ...plan, title: "Another title" }, "title");
    amendFree(planOf(full, code({ id: "t-2", globs: ["lib/**", "more/**"] })), "globs of a task without packages");

    // The confirmed list is the new base: after it, a title change is free again.
    const changed = planOf(code({ packages: ["zod"] }), lib);
    writePlan(repo, changed);
    const human = await amendCmd.amend(["--reason", "zod", "--json"], makeCmdCtx(repo.repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(human.exitCode, 0, JSON.stringify(human));
    amendFree({ ...changed, title: "Third title" }, "title after a confirmed change");
  });

  test("AC-1, AC-2, AC-4: an amend with invalid packages is refused before any question and writes nothing", async (t) => {
    const repo = startRun(t, planOf(full));
    const runBytes = fs.readFileSync(repo.runFile);
    for (const [kind, task] of [
      ["schema", code({ packages: ["../x"] })],
      ["packages-files", code({ globs: ["src/**", "package.json"], packages: LIST })],
      ["packages-role", code({ role: "docs-agent", packages: LIST })]
    ]) {
      writePlan(repo, planOf(task));
      const io = makeMockIo(["01-demo"]);
      const res = await amendCmd.amend(["--reason", kind, "--json"], makeCmdCtx(repo.repoRoot, { io }));
      assert.equal(res.exitCode, 2, `${kind}: ${JSON.stringify(res)}`);
      assert.equal(res.result.code, "E_PLAN_INVALID", kind);
      assert.deepEqual(res.result.details.errors.map((e) => e.kind), [kind]);
      assert.deepEqual(io.prompts, [], kind);
      assert.ok(fs.readFileSync(repo.runFile).equals(runBytes), `${kind}: run.json is byte-identical`);
    }
  });
});

describe("AC-5: task brief", () => {
  test("AC-5 / TC-09: packages are in the JSON, and in the text directly after ## globs", (t) => {
    const repo = startRun(t, planOf(code({ packages: LIST }), code({ id: "t-2", globs: ["lib/**"] })));
    const json = cli(repo, "task", "brief", "t-1");
    assert.equal(json.status, 0, out(json));
    assert.deepEqual(json.json.packages, LIST);

    const text = runSwarmCli(["task", "brief", "t-1"], { cwd: repo.repoRoot });
    assert.equal(text.status, 0, out(text));
    const lines = text.stdout.split("\n");
    const from = lines.indexOf("## globs");
    const section = lines.slice(from, lines.indexOf("## acs"));
    // C-03 does not say which entry the example names, or whether it keeps the placeholder.
    const example = /npm install "([^"]*)"/.exec(section.join("\n"))?.[1];
    assert.ok([...LIST, "<entry>"].includes(example), `example entry: ${example}\n${text.stdout}`);
    assert.deepEqual(section, [
      "## globs",
      "- src/**",
      "- package.json",
      "- package-lock.json",
      "",
      "## packages",
      "- react",
      "- @types/node",
      "- vite@^7",
      `Install them from the repo root, spelled exactly like this, for example: npm install "${example}". Nothing else may be installed.`,
      ""
    ]);
  });

  test("AC-5, AC-6 / TC-09: a task without packages has no section and no key, also next to a task that has them", (t) => {
    const repo = startRun(t, planOf(code({ packages: LIST }), code({ id: "t-2", globs: ["lib/**"] })));
    assertPlainBrief(repo, "t-2", "- lib/**");
  });
});

function assertPlainBrief(repo, id, globLine) {
  const json = cli(repo, "task", "brief", id);
  assert.equal(json.status, 0, out(json));
  assert.deepEqual(Object.keys(json.json).sort(), BRIEF_KEYS_070);
  const text = runSwarmCli(["task", "brief", id], { cwd: repo.repoRoot });
  assert.equal(text.status, 0, out(text));
  assert.ok(text.stdout.includes(`\n\n## globs\n${globLine}\n\n## acs\n`), text.stdout);
  assert.doesNotMatch(text.stdout, /packages|npm install/);
}

describe("AC-6: plans and runs without packages", () => {
  test("AC-6 / TC-04, TC-05: plan check asks for no files and no role without packages", (t) => {
    const repo = makeTestFirstRepo(t);
    const res = check(repo, planOf(code({ globs: ["src/**"] }), code({ id: "t-2", role: "docs-agent", globs: ["package.json"] })));
    assert.equal(res.status, 0, out(res));
    // The one warning is the usual one of 0.7.0: t-1 does not depend on the test task.
    assert.deepEqual(res.json.warnings, [{ kind: "code-before-tests", task: "t-1", acs: ["AC-1"] }]);
  });

  test("AC-6 / TC-10: a run.json in the form of 0.7.0 works with status, task brief, task done and plan amend", (t) => {
    const plan = planOf(code({ globs: ["src/**"], deps: ["t-test"] }));
    const repo = startRun(t, plan);
    for (const task of JSON.parse(fs.readFileSync(repo.runFile, "utf8")).tasks) {
      assert.deepEqual(Object.keys(task).sort(), TASK_KEYS_070, task.id);
    }

    seedRed(repo.repoRoot, repo.token);
    const model = loadModels(REPO_ROOT).weights.normal[0].model;
    const start = cli(repo, "task", "start", "t-1", "--model", model, "--token", repo.token);
    assert.equal(start.status, 0, out(start));
    assertPlainBrief(repo, "t-1", "- src/**");

    writePlan(repo, { ...plan, title: "Another title" });
    const amended = cli(repo, "plan", "amend", "--reason", "title", "--token", repo.token);
    assert.equal(amended.status, 0, out(amended));
    assert.equal(amended.json.human, false);
    assert.equal(Object.hasOwn(repo.task("t-1"), "packages"), false);

    seedGreen(repo.repoRoot, repo.token);
    const done = cli(repo, "task", "done", "t-1", "--token", repo.token);
    assert.equal(done.status, 0, out(done));
    assert.equal(repo.task("t-1").state, "done");

    const status = cli(repo, "status");
    assert.equal(status.status, 0, out(status));
    assert.equal(status.json.ok, true);
    assert.doesNotMatch(status.stdout, /packages/);
  });
});
