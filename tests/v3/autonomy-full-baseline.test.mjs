/**
 * Baseline, halt and `spec approve` with `autonomy: "full"` (docs/specs/2026-12-25-autonomy-full, plan 01).
 * Every oracle comes from contracts.md, C-01 to C-04.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { FIX_HINTS, RULE_OF, SwarmError, formatRefusal } from "../../scripts/lib/cmd/common.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT, commitFile, gitRun, listFilesRecursive, makeCmdCtx, makeMockIo, makePlanObject, makeSpecObject, makeTempDir, makeTestFirstRepo, runSwarmCli, toPosix
} from "./helpers.mjs";

// Loaded inside the tests, so that a missing module fails each test and not the whole file.
const BASELINE_URL = pathToFileURL(path.join(REPO_ROOT, "scripts", "lib", "baseline.mjs")).href;
const lib = () => import(BASELINE_URL);
const approveCmd = async (args, ctx) => (await import("../../scripts/lib/cmd/spec-control.mjs")).approve(args, ctx);

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const HEX40 = /^[0-9a-f]{40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const CLOSED = "Outcome: closed\n\n# Handover\n";

const planFile = (id, name = "plan.json") => `plans/${id}/${name}`;
const planObject = (id, over = {}) =>
  makePlanObject({
    id,
    tasks: [
      { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
      { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] }
    ],
    ...over
  });
const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const specObject = (over = {}) =>
  makeSpecObject({ id: SPEC, plans: [{ id: "01-base" }, { id: "02-next", deps: ["01-base"] }, { id: "03-last", deps: ["02-next"] }], ...over });

/** Three plans in a row; 01-base is closed and committed. `files` are relative to the spec folder. */
function makeRepo(t, { config = { autonomy: "full" }, files = {}, spec = specObject(), ...rest } = {}) {
  return makeTestFirstRepo(t, {
    specId: SPEC,
    planId: "02-next",
    plan: planObject("02-next", { contracts: ["contracts.md"] }),
    withSpecJson: spec,
    config,
    contracts: {
      "design.md": "# Design\n\nFirst line.\n",
      "contracts.md": "# Contracts\n\nC-01\n",
      [planFile("01-base")]: asText(planObject("01-base")),
      [planFile("01-base", "plan.md")]: "# Base\n",
      [planFile("01-base", "handover.md")]: CLOSED,
      [planFile("03-last")]: asText(planObject("03-last")),
      [planFile("03-last", "plan.md")]: "# Last\n",
      ...files
    },
    ...rest
  });
}

const autoDir = (root) => path.join(root, ".swarm", "auto");
const keyDir = (root, key = SPEC) => path.join(autoDir(root), key);
const baselineFile = (root) => path.join(keyDir(root), "baseline.json");
const haltFile = (root) => path.join(keyDir(root), "halt.json");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const specFile = (root, rel) => path.join(root, SPEC_REL, rel);
const headOf = (root) => gitRun(root, ["rev-parse", "HEAD"]).stdout.trim();
const start = (cwd, planId = "02-next", flags = ["--json"]) => runSwarmCli(["start", `${SPEC_REL}/plans/${planId}`, "--as", "claude", ...flags], { cwd });
const halt = (cwd, reason, ...flags) => runSwarmCli(["halt", SPEC_REL, "--reason", reason, ...flags], { cwd });
const dropRun = (root) => fs.rmSync(path.join(root, ".swarm", "current"), { recursive: true, force: true });
const hasRun = (root) => fs.existsSync(path.join(root, ".swarm", "current"));
const writeConfig = (root, config) => {
  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(path.join(root, ".swarm", "config.json"), typeof config === "string" ? config : asText({ schema: "d3n-swarm/config@1", ...config }));
};
const commitAll = (root, message = "side commit") => {
  gitRun(root, ["add", "-A"]);
  gitRun(root, ["commit", "-q", "--allow-empty", "-m", message]);
  return headOf(root);
};
const writeSpecFile = (root, rel, text) => {
  fs.mkdirSync(path.dirname(specFile(root, rel)), { recursive: true });
  fs.writeFileSync(specFile(root, rel), text);
};
const append = (root, rel, text) => fs.appendFileSync(specFile(root, rel), text);

/** Independent oracle for a file hash: sha256 over the text with LF line ends. */
const sha = (text) => `sha256:${crypto.createHash("sha256").update(text.replaceAll("\r\n", "\n"), "utf8").digest("hex")}`;
const shaOf = (root, rel) => sha(fs.readFileSync(specFile(root, rel), "utf8"));

/** Name and bytes of every file in .swarm/auto. */
const snapshot = (root) => Object.fromEntries(listFilesRecursive(autoDir(root)).sort().map((f) => [toPosix(path.relative(root, f)), fs.readFileSync(f, "utf8")]));

const ctxOf = (cwd, over = {}) => ({
  paths: resolveRun(cwd),
  bundleRoot: REPO_ROOT,
  fs,
  gitOpts: {},
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  ...over
});
const changesOf = async (root, opts) => {
  const { baselineChanges, readBaseline } = await lib();
  const ctx = ctxOf(root);
  return baselineChanges(ctx, await readBaseline(ctx, path.join(root, SPEC_REL)), opts);
};

function started(res) {
  assert.equal(res.status, 0, res.stdout || res.stderr);
  assert.equal(res.json.ok, true);
}
function refused(res, code, status = 2) {
  assert.equal(res.json?.code, code, res.stdout || res.stderr);
  assert.equal(res.status, status);
}
/** A repo whose baseline exists and that has no run. */
function makeStarted(t, opts) {
  const { repoRoot } = makeRepo(t, opts);
  started(start(repoRoot));
  dropRun(repoRoot);
  assert.ok(fs.existsSync(baselineFile(repoRoot)), "start with full stores a baseline");
  return repoRoot;
}
/** Copies of one repo, so that each case starts from the same state. */
function copier(t, repoRoot) {
  const copies = makeTempDir(t);
  let n = 0;
  return () => {
    const root = path.join(copies, String(n++));
    fs.cpSync(repoRoot, root, { recursive: true });
    return root;
  };
}

describe("C-01, C-02: value and errors", () => {
  test("AC-1: isFull is true only for full", async () => {
    const { isFull } = await lib();
    assert.equal(isFull({ schema: "d3n-swarm/config@1", autonomy: "full" }), true);
    for (const config of [null, undefined, {}, { schema: "d3n-swarm/config@1" }, { autonomy: "auto" }, { autonomy: "manual" }, { autonomy: "FULL" }, { autonomy: true }]) {
      assert.equal(isFull(config), false, JSON.stringify(config));
    }
  });

  test("AC-4, AC-5: the new errors have a rule and a hint, and details.hint wins over the general hint", () => {
    for (const [code, rule] of Object.entries({ E_BASELINE_CHANGED: "R-043", E_SPEC_HALTED: "R-044", E_PLAN_PARKED: "R-045", E_UNATTENDED_BLOCKED: "R-046" })) {
      assert.equal(RULE_OF[code], rule);
      assert.ok(FIX_HINTS[code]?.length > 0, `${code} needs a hint`);
      assert.equal(formatRefusal(new SwarmError(code, {}, "msg")), `${code} (${rule}): ${FIX_HINTS[code]}`);
      assert.equal(formatRefusal(new SwarmError(code, { hint: "do this" }, "msg")), `${code} (${rule}): do this`);
      assert.equal(formatRefusal(new SwarmError(code, { hint: 7 }, "msg")), `${code} (${rule}): ${FIX_HINTS[code]}`);
    }
  });
});

describe("AC-2: the first start stores a baseline", () => {
  test("AC-2 (TC-02): fields of C-03, from the primary checkout", (t) => {
    const { repoRoot } = makeRepo(t, { files: { "contracts.md": "# Contracts\r\n\r\nC-01\r\n" } });
    started(start(repoRoot));
    const { createdAt, config, ...b } = readJson(baselineFile(repoRoot));
    assert.match(createdAt, ISO);
    assert.match(config, /^sha256:[0-9a-f]{64}$/);
    const names = ["spec.json", "design.md", "contracts.md", ...["01-base", "02-next", "03-last"].flatMap((id) => [planFile(id), planFile(id, "plan.md")])];
    assert.deepEqual(b, {
      schema: "d3n-swarm/baseline@1",
      specDir: SPEC_REL,
      startCommit: headOf(repoRoot),
      files: Object.fromEntries(names.map((n) => [n, shaOf(repoRoot, n)])),
      ledger: [],
      amendments: [],
      settled: ["01-base"],
      parked: {},
      merging: null,
      opening: []
    });
    assert.equal(b.files["contracts.md"], sha("# Contracts\n\nC-01\n"), "hashes are over LF text");
    assert.equal(fs.existsSync(haltFile(repoRoot)), false);
  });

  test("AC-2 (TC-02): a start in a linked worktree stores the only baseline in the primary checkout", (t) => {
    const { repoRoot } = makeRepo(t);
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    started(start(wt));
    assert.equal(fs.existsSync(autoDir(wt)), false);
    assert.deepEqual(fs.readdirSync(autoDir(repoRoot)), [SPEC]);
    const b = readJson(baselineFile(repoRoot));
    assert.equal(b.startCommit, headOf(wt));
    assert.equal(b.specDir, SPEC_REL);
    assert.equal(b.files["design.md"], shaOf(wt, "design.md"));
  });

  test("AC-2: the folder name of the spec is the key, not the id in spec.json", (t) => {
    const { repoRoot } = makeRepo(t, { spec: specObject({ id: "2026-12-21-other" }) });
    started(start(repoRoot));
    assert.deepEqual(fs.readdirSync(autoDir(repoRoot)), [SPEC]);
  });

  test("AC-2: a missing file of another plan is stored as null, also for a spec of 10 plans", (t) => {
    const more = ["04", "05", "06", "07", "08", "09", "10"].map((n) => `${n}-more`);
    const files = Object.fromEntries(more.map((id) => [planFile(id), asText(planObject(id))]));
    const spec = specObject();
    spec.plans.push(...more.map((id) => ({ id })));
    const { repoRoot } = makeRepo(t, { files, spec });
    started(start(repoRoot));
    const stored = readJson(baselineFile(repoRoot)).files;
    assert.equal(Object.keys(stored).length, 23, "spec.json, design.md, contracts.md and two files for each of 10 plans");
    for (const id of more) {
      assert.equal(stored[planFile(id)], shaOf(repoRoot, planFile(id)));
      assert.equal(stored[planFile(id, "plan.md")], null);
    }
  });

  test("INV-01: without full, start stores nothing", (t) => {
    for (const config of [{ autonomy: "auto" }, { autonomy: "manual" }, {}, null]) {
      const { repoRoot } = makeRepo(t, { config });
      started(start(repoRoot));
      assert.equal(fs.existsSync(autoDir(repoRoot)), false, JSON.stringify(config));
    }
  });

  test("AC-1, AC-2: an invalid config never counts as full", (t) => {
    const { repoRoot } = makeRepo(t, { config: { autonomy: "full", bogus: 1 } });
    refused(start(repoRoot), "E_PLAN_INVALID");
    assert.equal(fs.existsSync(autoDir(repoRoot)), false);
  });

  test("AC-2: a dirty tree or a spec that is not committed gives E_BAD_BASE and no baseline", async (t) => {
    const { ensureBaseline } = await lib();
    const cases = {
      dirty: (() => {
        const { repoRoot } = makeRepo(t);
        append(repoRoot, "design.md", "more\n");
        return repoRoot;
      })(),
      // Ignored by git, so the tree looks clean.
      uncommitted: makeRepo(t, { extraFiles: { ".gitignore": ".swarm/\ndocs/\n" } }).repoRoot
    };
    for (const [name, root] of Object.entries(cases)) {
      await assert.rejects(async () => ensureBaseline(ctxOf(root), path.join(root, SPEC_REL)), { code: "E_BAD_BASE" }, name);
      refused(start(root), "E_BAD_BASE");
      assert.equal(fs.existsSync(baselineFile(root)), false, name);
      assert.equal(hasRun(root), false, name);
    }
  });

  test("AC-2 (TC-13): without spec.json one plan folder works, several are refused with full only", (t) => {
    const lone = (config, extraFiles) => makeTestFirstRepo(t, { specId: SPEC, planId: "02-next", config, extraFiles }).repoRoot;
    const second = { [`${SPEC_REL}/${planFile("03-last")}`]: asText(planObject("03-last")), [`${SPEC_REL}/${planFile("03-last", "plan.md")}`]: "# Last\n" };

    const one = lone({ autonomy: "full" });
    started(start(one));
    const { files } = readJson(baselineFile(one));
    assert.equal(files["spec.json"], null);
    assert.equal(files[planFile("02-next")], shaOf(one, planFile("02-next")));

    const several = lone({ autonomy: "full" }, second);
    refused(start(several), "E_PLAN_INVALID");
    assert.equal(hasRun(several), false);
    assert.equal(fs.existsSync(baselineFile(several)), false);

    started(start(lone({ autonomy: "auto" }, second)));
  });

  test("AC-2 (TC-05): a damaged baseline is E_STATE_CORRUPT and is never replaced", async (t) => {
    const { readBaseline } = await lib();
    const repoRoot = makeStarted(t);
    const good = fs.readFileSync(baselineFile(repoRoot), "utf8");
    const edit = (o) => asText({ ...JSON.parse(good), ...o });
    const rows = {
      empty: "",
      truncated: good.slice(0, good.length >> 1),
      "no object": "[]",
      "no fields": "{}",
      "other schema": edit({ schema: "d3n-swarm/baseline@2" }),
      "files is a list": edit({ files: [] }),
      "ledger is missing": edit({ ledger: undefined }),
      "startCommit is no commit": edit({ startCommit: "HEAD" })
    };
    for (const [name, text] of Object.entries(rows)) {
      await t.test(name, async () => {
        fs.writeFileSync(baselineFile(repoRoot), text);
        await assert.rejects(async () => readBaseline(ctxOf(repoRoot), path.join(repoRoot, SPEC_REL)), { code: "E_STATE_CORRUPT" });
        const res = start(repoRoot);
        refused(res, "E_STATE_CORRUPT");
        assert.match(res.json.details.hint, /spec approve/);
        assert.equal(fs.readFileSync(baselineFile(repoRoot), "utf8"), text);
        assert.equal(hasRun(repoRoot), false);
      });
    }
    await t.test("unreadable: a folder in its place", () => {
      fs.rmSync(baselineFile(repoRoot));
      fs.mkdirSync(baselineFile(repoRoot));
      const res = start(repoRoot, "02-next", []);
      assert.equal(res.status, 2);
      assert.match(res.stderr, /E_STATE_CORRUPT.*spec approve/);
      assert.ok(fs.statSync(baselineFile(repoRoot)).isDirectory());
    });
  });

  test("AC-2, AC-4: a baseline is refused for a spec folder of the same name elsewhere in the repo", async (t) => {
    const { readBaseline } = await lib();
    const root = makeStarted(t);
    const copyRel = `docs/other/${SPEC}`;
    fs.cpSync(path.join(root, SPEC_REL), path.join(root, copyRel), { recursive: true });
    commitAll(root);
    const before = snapshot(root);
    await assert.rejects(async () => readBaseline(ctxOf(root), path.join(root, copyRel)), { code: "E_STATE_CORRUPT" });
    refused(runSwarmCli(["start", `${copyRel}/plans/02-next`, "--as", "claude", "--json"], { cwd: root }), "E_STATE_CORRUPT");
    assert.equal(hasRun(root), false);
    assert.deepEqual(snapshot(root), before);
    assert.equal((await readBaseline(ctxOf(root), path.join(root, SPEC_REL))).specDir, SPEC_REL, "the original still has it");
  });

  test("AC-2: readBaseline gives null when there is none", async (t) => {
    const { readBaseline, readHalt } = await lib();
    const { repoRoot } = makeRepo(t);
    assert.equal(await readBaseline(ctxOf(repoRoot), path.join(repoRoot, SPEC_REL)), null);
    assert.equal(await readHalt(ctxOf(repoRoot), path.join(repoRoot, SPEC_REL)), null);
    assert.equal(fs.existsSync(autoDir(repoRoot)), false);
  });
});

describe("AC-3: an existing baseline stays", () => {
  test("AC-3 (TC-03): a later start after a commit and a config change leaves every byte", (t) => {
    const repoRoot = makeStarted(t);
    const first = headOf(repoRoot);
    const before = snapshot(repoRoot);
    assert.notEqual(commitFile(repoRoot, "src/more.js", "export {};\n"), first);
    writeConfig(repoRoot, { autonomy: "full", uiGlobs: ["web/**"] });
    started(start(repoRoot));
    assert.deepEqual(snapshot(repoRoot), before);
    assert.equal(readJson(baselineFile(repoRoot)).startCommit, first);
    dropRun(repoRoot);

    const wt = path.join(makeTempDir(t), "wt");
    gitRun(repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    started(start(wt));
    assert.deepEqual(snapshot(repoRoot), before, "from a linked worktree");
    assert.equal(fs.existsSync(autoDir(wt)), false);
  });

  test("AC-3: the next plan starts when the plan before it is in settled", async (t) => {
    const { updateBaseline } = await lib();
    const repoRoot = makeStarted(t);
    writeSpecFile(repoRoot, planFile("02-next", "handover.md"), CLOSED);
    commitAll(repoRoot);
    await updateBaseline(ctxOf(repoRoot), path.join(repoRoot, SPEC_REL), (b) => {
      b.settled.push("02-next");
      return b;
    });
    const before = readJson(baselineFile(repoRoot));
    assert.deepEqual(before.settled, ["01-base", "02-next"]);
    started(start(repoRoot, "03-last"));
    assert.deepEqual(readJson(baselineFile(repoRoot)), before);
  });

  test("AC-3 (TC-08): two processes that update at once lose nothing", async (t) => {
    const repoRoot = makeStarted(t);
    const EACH = 15;
    const script = path.join(makeTempDir(t), "writer.mjs");
    fs.writeFileSync(
      script,
      `import fs from "node:fs";
import { updateBaseline } from ${JSON.stringify(BASELINE_URL)};
import { resolveRun } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, "scripts/lib/run.mjs")).href)};
const [root, specDir, name] = process.argv.slice(2);
const sleep = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const ctx = { paths: resolveRun(root), bundleRoot: ${JSON.stringify(REPO_ROOT)}, fs, gitOpts: {}, now: () => new Date(), sleep };
console.log("ready");
await new Promise((r) => process.stdin.once("data", r));
for (let i = 0; i < ${EACH}; i++) {
  await updateBaseline(ctx, specDir, (b) => { b.amendments.push({ planId: "02-next", newFp: "sha256:" + "0".repeat(64), reason: name + i }); return b; });
}
process.exit(0);
`
    );
    const writers = ["a", "b"].map((name) => {
      const child = spawn(process.execPath, [script, repoRoot, path.join(repoRoot, SPEC_REL), name], { stdio: ["pipe", "pipe", "pipe"] });
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      const ready = new Promise((resolve) => {
        child.stdout.once("data", resolve);
        child.once("exit", resolve);
      });
      const done = new Promise((resolve) => child.once("exit", (code) => resolve({ code, err })));
      child.stdin.on("error", () => {}); // it may have died already; `done` reports that
      return { child, ready, done };
    });
    await Promise.all(writers.map((w) => w.ready));
    for (const w of writers) w.child.stdin.write("go\n");
    for (const w of writers) {
      const { code, err } = await w.done;
      assert.equal(code, 0, err);
    }
    const reasons = readJson(baselineFile(repoRoot)).amendments.map((a) => a.reason);
    const all = ["a", "b"].flatMap((n) => Array.from({ length: EACH }, (_, i) => n + i));
    assert.deepEqual([...reasons].sort(), all.sort());
    assert.equal(fs.existsSync(path.join(keyDir(repoRoot), "baseline.lock")), false, "the lock is released");
  });

  test("AC-3 (TC-08): a held lock is waited for up to 10 seconds, then E_LOCK_BUSY", async (t) => {
    const { updateBaseline } = await lib();
    const repoRoot = makeStarted(t);
    const lock = path.join(keyDir(repoRoot), "baseline.lock");
    const before = fs.readFileSync(baselineFile(repoRoot), "utf8");
    const update = async (freeAfter) => {
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), token: "other", at: new Date().toISOString() }));
      let clock = Date.now();
      const from = clock;
      const ctx = ctxOf(repoRoot, {
        now: () => new Date(clock),
        sleep: async (ms) => {
          assert.ok(ms > 0, "a wait of 0 ms never ends");
          clock += ms;
          if (clock - from >= freeAfter) fs.rmSync(lock, { force: true });
        }
      });
      const call = async () => updateBaseline(ctx, path.join(repoRoot, SPEC_REL), (b) => {
        b.opening.push("02-next");
        return b;
      });
      return { call, waited: () => clock - from };
    };

    const held = await update(Infinity);
    await assert.rejects(held.call, { code: "E_LOCK_BUSY" });
    assert.ok(held.waited() >= 9000 && held.waited() <= 11000, `waited ${held.waited()} ms`);
    assert.equal(fs.readFileSync(baselineFile(repoRoot), "utf8"), before);

    const freed = await update(8000);
    const result = await freed.call();
    assert.deepEqual(result.opening, ["02-next"]);
    assert.deepEqual(readJson(baselineFile(repoRoot)).opening, ["02-next"]);
  });
});

describe("AC-4: a change halts the spec", () => {
  const edited = (root, rel, change) => {
    const obj = readJson(specFile(root, rel));
    change(obj);
    writeSpecFile(root, rel, asText(obj));
  };
  // [name, plan to start, change, expected lines]
  const ROWS = [
    ["a criterion of a plan that has not started", "03-last", (r) => edited(r, planFile("03-last"), (p) => (p.acs[0].ears = "WHEN started THE SYSTEM SHALL do less.")), [`file ${planFile("03-last")}`]],
    ["deps in spec.json", "03-last", (r) => edited(r, "spec.json", (s) => (s.plans[2].deps = [])), ["file spec.json"]],
    ["id in spec.json", "02-next", (r) => edited(r, "spec.json", (s) => (s.id = "2026-12-21-other")), ["file spec.json"]],
    ["design.md", "02-next", (r) => append(r, "design.md", "More.\n"), ["file design.md"]],
    ["a deleted design.md", "02-next", (r) => fs.rmSync(specFile(r, "design.md")), ["file design.md"]],
    ["a contract", "02-next", (r) => append(r, "contracts.md", "C-02\n"), ["file contracts.md"]],
    ["a deleted plan.md", "02-next", (r) => fs.rmSync(specFile(r, planFile("02-next", "plan.md"))), [`file ${planFile("02-next", "plan.md")}`]],
    ["an unreadable plan.json", "02-next", (r) => writeSpecFile(r, planFile("02-next"), "{"), [`file ${planFile("02-next")}`]],
    ["an invalid spec.json", "02-next", (r) => writeSpecFile(r, "spec.json", "{"), ["file spec.json"]],
    ["a deleted spec.json", "02-next", (r) => fs.rmSync(specFile(r, "spec.json")), ["file spec.json"]],
    ["a handover by hand for the plan", "02-next", (r) => writeSpecFile(r, planFile("02-next", "handover.md"), CLOSED), ["outcome 02-next"]],
    ["a handover by hand for one of its deps", "03-last", (r) => writeSpecFile(r, planFile("02-next", "handover.md"), CLOSED), ["outcome 02-next"]],
    [
      "several at once, sorted",
      "02-next",
      (r) => {
        edited(r, "spec.json", (s) => (s.title = "Other"));
        append(r, planFile("02-next", "plan.md"), "More.\n");
        append(r, "design.md", "More.\n");
        writeSpecFile(r, planFile("02-next", "handover.md"), CLOSED);
      },
      ["file design.md", `file ${planFile("02-next", "plan.md")}`, "file spec.json", "outcome 02-next"]
    ]
  ];

  test("AC-4 (TC-04): each change is refused by name, before the plan is validated, and stored as a halt", async (t) => {
    const copy = copier(t, makeStarted(t));
    for (const [name, planId, change, expected] of ROWS) {
      await t.test(name, () => {
        const root = copy();
        const baseline = fs.readFileSync(baselineFile(root), "utf8");
        const good = headOf(root);
        change(root);
        commitAll(root, name);

        const res = start(root, planId);
        refused(res, "E_BASELINE_CHANGED");
        assert.equal(res.json.rule, "R-043");
        assert.deepEqual(res.json.details.changes, expected);
        assert.equal(hasRun(root), false);
        assert.equal(fs.readFileSync(baselineFile(root), "utf8"), baseline);

        const stored = readJson(haltFile(root));
        assert.deepEqual(Object.keys(stored).sort(), ["at", "reason"]);
        assert.match(stored.at, ISO);
        assert.ok(stored.reason.trim().length > 0);

        // Taking the change back does not lift the halt.
        gitRun(root, ["reset", "-q", "--hard", good]);
        const again = start(root, planId);
        refused(again, "E_SPEC_HALTED");
        assert.equal(again.json.details.reason, stored.reason);
      });
    }
  });

  test("AC-4: the plain output names each change", (t) => {
    const root = makeStarted(t);
    append(root, "design.md", "More.\n");
    append(root, "contracts.md", "More.\n");
    commitAll(root);
    const res = start(root, "02-next", []);
    assert.equal(res.status, 2);
    for (const text of ["E_BASELINE_CHANGED", "file design.md", "file contracts.md"]) assert.ok(res.stderr.includes(text), res.stderr);
  });

  test("AC-4 (TC-04): only CRLF instead of LF is no change", async (t) => {
    const root = makeStarted(t);
    for (const rel of ["spec.json", "design.md", "contracts.md", planFile("02-next"), planFile("02-next", "plan.md")]) {
      const text = fs.readFileSync(specFile(root, rel), "utf8");
      writeSpecFile(root, rel, text.replace(/\r?\n/g, "\r\n"));
    }
    commitAll(root);
    assert.deepEqual(await changesOf(root, { planId: "02-next" }), []);
    started(start(root));
    assert.equal(fs.existsSync(haltFile(root)), false);
  });

  test("AC-4: a change of another plan does not stop this one, but the comparison of the whole spec shows it", async (t) => {
    const root = makeStarted(t);
    append(root, planFile("03-last", "plan.md"), "More.\n");
    writeSpecFile(root, planFile("03-last", "handover.md"), CLOSED);
    const commit = commitAll(root);
    assert.deepEqual(await changesOf(root, { planId: "02-next" }), []);
    assert.deepEqual(await changesOf(root), [`commit ${commit}`, `file ${planFile("03-last", "plan.md")}`, "outcome 03-last"]);
    started(start(root));
    assert.equal(fs.existsSync(haltFile(root)), false);
  });

  test("AC-4: config is compared by its values, not its format", async (t) => {
    const root = makeStarted(t, { config: { autonomy: "full", uiGlobs: ["web/**"] } });
    const now = readJson(path.join(root, ".swarm", "config.json"));
    writeConfig(root, JSON.stringify(Object.fromEntries(Object.entries(now).reverse())));
    assert.deepEqual(await changesOf(root), [], "other spaces and order of keys");
    writeConfig(root, { ...now, uiGlobs: ["app/**"] });
    assert.deepEqual(await changesOf(root), ["config"]);
    assert.deepEqual(await changesOf(root, { planId: "02-next" }), []);
  });

  test("AC-4: a commit in the ledger is no change", async (t) => {
    const { updateBaseline } = await lib();
    const root = makeStarted(t);
    const known = commitFile(root, "src/a.js", "export {};\n");
    const unknown = commitFile(root, "src/b.js", "export {};\n");
    assert.deepEqual(await changesOf(root), [`commit ${known}`, `commit ${unknown}`].sort());
    await updateBaseline(ctxOf(root), path.join(root, SPEC_REL), (b) => {
      b.ledger.push({ commit: known, kind: "settle", planId: "02-next" });
      return b;
    });
    assert.deepEqual(await changesOf(root), [`commit ${unknown}`]);
  });

  test("AC-4: a change in a linked worktree halts the spec in the primary checkout", (t) => {
    const root = makeStarted(t);
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(root, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    append(wt, "design.md", "More.\n");
    commitAll(wt);
    const res = start(wt);
    refused(res, "E_BASELINE_CHANGED");
    assert.deepEqual(res.json.details.changes, ["file design.md"]);
    assert.ok(fs.existsSync(haltFile(root)));
    assert.equal(fs.existsSync(autoDir(wt)), false);
    refused(start(root), "E_SPEC_HALTED");
  });

  test("C-03: a parked plan is refused, whatever its handover says", async (t) => {
    const { updateBaseline } = await lib();
    const root = makeStarted(t);
    const branch = `swarm-parked/${SPEC}/02-next-20261225T000000Z`;
    await updateBaseline(ctxOf(root), path.join(root, SPEC_REL), (b) => {
      b.parked["02-next"] = { branch, reason: "stuck" };
      return b;
    });
    const res = start(root);
    refused(res, "E_PLAN_PARKED");
    assert.equal(res.json.details.planId, "02-next");
    assert.equal(res.json.details.branch, branch);
    assert.equal(hasRun(root), false);
  });
});

describe("AC-5: halt", () => {
  test("AC-5 (TC-06): works before the first start, and start then shows the reason", (t) => {
    const { repoRoot } = makeRepo(t);
    const res = halt(repoRoot, "contracts clash", "--json");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.deepEqual(res.json, { ok: true, specDir: SPEC_REL, halted: true, reason: "contracts clash" });
    assert.equal(fs.existsSync(baselineFile(repoRoot)), false);
    const stored = readJson(haltFile(repoRoot));
    assert.equal(stored.reason, "contracts clash");
    assert.match(stored.at, ISO);

    const json = start(repoRoot);
    refused(json, "E_SPEC_HALTED");
    assert.deepEqual([json.json.rule, json.json.details.reason, json.json.details.at], ["R-044", "contracts clash", stored.at]);
    assert.equal(hasRun(repoRoot), false);
    const plain = start(repoRoot, "02-next", []);
    assert.equal(plain.status, 2);
    assert.match(plain.stderr, /E_SPEC_HALTED/);
    assert.match(plain.stderr, /contracts clash/);
  });

  test("AC-5 (TC-06): a second halt keeps and returns the first reason", (t) => {
    const root = makeStarted(t);
    assert.equal(halt(root, "first").status, 0);
    const before = snapshot(root);
    const res = halt(root, "second", "--json");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.equal(res.json.reason, "first");
    assert.deepEqual(snapshot(root), before);
    refused(start(root), "E_SPEC_HALTED");
  });

  test("AC-5: halt works with a damaged baseline and leaves it as it is", (t) => {
    const root = makeStarted(t);
    fs.writeFileSync(baselineFile(root), "{");
    assert.equal(halt(root, "broken").status, 0);
    assert.equal(readJson(haltFile(root)).reason, "broken");
    assert.equal(fs.readFileSync(baselineFile(root), "utf8"), "{");
  });

  test("AC-5: halt in a linked worktree halts the spec for every checkout", (t) => {
    const { repoRoot } = makeRepo(t);
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    assert.equal(halt(wt, "stop all").status, 0);
    assert.equal(readJson(haltFile(repoRoot)).reason, "stop all");
    assert.equal(fs.existsSync(autoDir(wt)), false);
    for (const cwd of [repoRoot, wt]) refused(start(cwd), "E_SPEC_HALTED");
  });

  test("AC-5 (TC-06): any other autonomy is refused and changes nothing", (t) => {
    for (const config of [{ autonomy: "auto" }, { autonomy: "manual" }, null]) {
      const { repoRoot } = makeRepo(t, { config });
      refused(halt(repoRoot, "x", "--json"), "E_HUMAN_REQUIRED");
      assert.equal(fs.existsSync(autoDir(repoRoot)), false, JSON.stringify(config));
    }
  });

  test("AC-5: a missing or empty reason is a usage error", (t) => {
    const { repoRoot } = makeRepo(t);
    for (const args of [["halt", SPEC_REL], ["halt", SPEC_REL, "--reason", ""], ["halt", "--reason", "x"]]) {
      refused(runSwarmCli([...args, "--json"], { cwd: repoRoot }), "E_USAGE", 64);
    }
    assert.equal(fs.existsSync(autoDir(repoRoot)), false);
  });

  test("INV-01: with auto, a stored halt or change does not stop start", (t) => {
    const root = makeStarted(t);
    assert.equal(halt(root, "stop").status, 0);
    append(root, "design.md", "More.\n");
    commitAll(root);
    writeConfig(root, { autonomy: "auto" });
    const before = snapshot(root);
    started(start(root));
    assert.deepEqual(snapshot(root), before);
  });
});

describe("AC-6: spec approve", () => {
  /** What the human saw: the text that was written, then the question. */
  const shown = (io) => [...io.output, ...io.prompts].join("\n");
  const lines = (io) => shown(io).split(/\r?\n/).map((l) => l.trim());
  const approve = async (root, io) => approveCmd([SPEC_REL], makeCmdCtx(root, { io }));

  /** A halted spec with one difference of each kind. */
  function makeChanged(t) {
    const root = makeStarted(t);
    append(root, "design.md", "More.\n");
    writeSpecFile(root, planFile("02-next", "handover.md"), CLOSED);
    const commit = commitAll(root);
    writeConfig(root, { autonomy: "full", uiGlobs: ["web/**"] });
    assert.equal(halt(root, "needs a look").status, 0);
    return { root, commit, changes: [`commit ${commit}`, "config", "file design.md", "outcome 02-next"] };
  }

  test("AC-6 (TC-07): the typed folder name accepts what was listed, clears the halt and keeps startCommit", async (t) => {
    const { root, commit, changes } = makeChanged(t);
    const before = readJson(baselineFile(root));
    assert.deepEqual(await changesOf(root), changes);

    const io = makeMockIo([SPEC]);
    const { exitCode, result } = await approve(root, io);
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.deepEqual(result, { ok: true, specDir: SPEC_REL, accepted: changes, retried: null });
    assert.equal(io.prompts.length, 1);
    for (const change of changes) assert.ok(lines(io).some((l) => l.includes(change)), `${change} is missing in:\n${shown(io)}`);
    assert.ok(shown(io).includes("needs a look"), "the halt is shown");

    assert.equal(fs.existsSync(haltFile(root)), false);
    const after = readJson(baselineFile(root));
    assert.equal(after.startCommit, before.startCommit);
    assert.deepEqual(after.files, { ...before.files, "design.md": shaOf(root, "design.md") });
    assert.notEqual(after.config, before.config);
    assert.deepEqual(after.ledger.map((e) => [e.commit, e.kind]), [[commit, "approve"]]);
    assert.deepEqual([...after.settled].sort(), ["01-base", "02-next"]);
    assert.deepEqual(await changesOf(root), []);
    started(start(root, "03-last"));
  });

  test("AC-6 (TC-07): a wrong text changes nothing", async (t) => {
    const { root } = makeChanged(t);
    const before = snapshot(root);
    for (const answer of ["", "yes", `${SPEC} `, SPEC.toUpperCase(), SPEC_REL]) {
      const { exitCode, result } = await approve(root, makeMockIo([answer]));
      assert.equal(result.code, "E_HUMAN_REQUIRED", JSON.stringify(answer));
      assert.equal(exitCode, 2);
      assert.deepEqual(snapshot(root), before, JSON.stringify(answer));
    }
  });

  test("AC-6 (TC-07): without a terminal it is refused and changes nothing", async (t) => {
    const { root } = makeChanged(t);
    const before = snapshot(root);
    refused(runSwarmCli(["spec", "approve", SPEC_REL, "--json"], { cwd: root, input: `${SPEC}\n` }), "E_HUMAN_REQUIRED");
    const io = makeMockIo([SPEC], { isTTY: false });
    assert.equal((await approve(root, io)).result.code, "E_HUMAN_REQUIRED");
    assert.deepEqual(snapshot(root), before);

    // Neither is a missing or damaged baseline replaced.
    fs.writeFileSync(baselineFile(root), "{");
    refused(runSwarmCli(["spec", "approve", SPEC_REL, "--json"], { cwd: root }), "E_HUMAN_REQUIRED");
    assert.equal(fs.readFileSync(baselineFile(root), "utf8"), "{");
    fs.rmSync(baselineFile(root));
    refused(runSwarmCli(["spec", "approve", SPEC_REL, "--json"], { cwd: root }), "E_HUMAN_REQUIRED");
    assert.equal(fs.existsSync(baselineFile(root)), false);
    assert.equal(readJson(haltFile(root)).reason, "needs a look");
  });

  test("AC-6: the folder name is typed also when the id in spec.json differs", async (t) => {
    const root = makeStarted(t);
    writeSpecFile(root, "spec.json", asText(specObject({ id: "2026-12-21-other" })));
    commitAll(root);
    const other = await approve(root, makeMockIo(["2026-12-21-other"]));
    assert.equal(other.result.code, "E_HUMAN_REQUIRED");
    assert.equal((await approve(root, makeMockIo([SPEC]))).exitCode, 0);
    assert.deepEqual(await changesOf(root), []);
  });

  test("AC-6 (TC-07): what changes while the question is open is not accepted", async (t) => {
    const root = makeStarted(t);
    append(root, "design.md", "Seen.\n");
    const seen = commitAll(root);
    const seenHash = shaOf(root, "design.md");
    let unseen;
    const io = makeMockIo();
    io.readLine = async (prompt) => {
      io.prompts.push(prompt);
      append(root, "design.md", "Not seen.\n");
      append(root, "contracts.md", "Not seen.\n");
      writeSpecFile(root, planFile("02-next", "handover.md"), CLOSED);
      unseen = commitAll(root);
      writeConfig(root, { autonomy: "full", uiGlobs: ["web/**"] });
      return SPEC;
    };
    const { exitCode, result } = await approve(root, io);
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.deepEqual(result.accepted, [`commit ${seen}`, "file design.md"]);
    assert.equal(readJson(baselineFile(root)).files["design.md"], seenHash);
    assert.deepEqual(await changesOf(root), [`commit ${unseen}`, "config", "file contracts.md", "file design.md", "outcome 02-next"]);
    refused(start(root), "E_BASELINE_CHANGED");
  });

  /** Types the right name, after `meanwhile` ran with the question open. */
  const answerAfter = (meanwhile) => {
    const io = makeMockIo();
    io.readLine = async (prompt) => {
      io.prompts.push(prompt);
      await meanwhile();
      return SPEC;
    };
    return io;
  };

  test("AC-6 (TC-07): a halt that comes while the question is open stays", async (t) => {
    const root = makeStarted(t);
    append(root, "design.md", "Seen.\n");
    commitAll(root);
    const io = answerAfter(() => assert.equal(halt(root, "came later").status, 0));
    const { exitCode, result } = await approve(root, io);
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.equal(io.prompts.length, 1);
    assert.deepEqual(await changesOf(root), [], "the listed differences are accepted");
    assert.equal(readJson(haltFile(root)).reason, "came later");
    const res = start(root);
    refused(res, "E_SPEC_HALTED");
    assert.equal(res.json.details.reason, "came later");
  });

  test("AC-6 (TC-07): a baseline that is updated while the question is open is not overwritten", async (t) => {
    const { updateBaseline } = await lib();
    const { root } = makeChanged(t);
    let updated;
    const io = answerAfter(async () => {
      await updateBaseline(ctxOf(root), path.join(root, SPEC_REL), (b) => {
        b.opening.push("03-last");
        return b;
      });
      updated = snapshot(root);
    });
    const { exitCode, result } = await approve(root, io);
    assert.equal(result.code, "E_STALE_REV", JSON.stringify(result));
    assert.equal(exitCode, 2);
    assert.deepEqual(readJson(baselineFile(root)).opening, ["03-last"]);
    assert.equal(readJson(haltFile(root)).reason, "needs a look");
    assert.deepEqual(snapshot(root), updated);
  });

  test("AC-6 (TC-07): a missing or damaged baseline is replaced only after the confirmation", async (t) => {
    // Three commits: main <- base <- HEAD.
    const { repoRoot } = makeRepo(t);
    const main = headOf(repoRoot);
    const base = commitFile(repoRoot, "src/a.js", "export {};\n");
    gitRun(repoRoot, ["branch", "trunk"]);
    commitFile(repoRoot, "src/b.js", "export {};\n");
    const copy = copier(t, repoRoot);
    const rows = [
      ["missing", null, {}, main],
      ["damaged", "{", {}, main],
      ["default branch from the config", null, { defaultBranch: "trunk" }, base],
      ["no default branch: HEAD", null, { defaultBranch: "nowhere" }, headOf(repoRoot)]
    ];
    for (const [name, text, config, startCommit] of rows) {
      await t.test(name, async () => {
        const root = copy();
        writeConfig(root, { autonomy: "full", ...config });
        assert.equal(halt(root, "look here").status, 0);
        if (text !== null) fs.writeFileSync(baselineFile(root), text);
        const before = snapshot(root);
        assert.equal((await approve(root, makeMockIo(["no"]))).result.code, "E_HUMAN_REQUIRED");
        assert.deepEqual(snapshot(root), before);

        const io = makeMockIo([SPEC]);
        const { exitCode, result } = await approve(root, io);
        assert.equal(exitCode, 0, JSON.stringify(result));
        assert.match(shown(io), text === null ? /\b(missing|no)\b[^\n]*baseline|baseline[^\n]*\b(missing|not)\b/i : /damaged|corrupt|invalid|unreadable/i);
        assert.ok(shown(io).includes("look here"));
        const b = readJson(baselineFile(root));
        assert.match(b.startCommit, HEX40);
        assert.equal(b.startCommit, startCommit);
        assert.equal(b.files["design.md"], shaOf(root, "design.md"));
        assert.deepEqual(b.settled, ["01-base"]);
        assert.equal(fs.existsSync(haltFile(root)), false);
        started(start(root));
        assert.deepEqual(readJson(baselineFile(root)), b);
      });
    }
  });
});

describe("AC-10: verify-merge with full", () => {
  test("AC-10 (TC-12): without a policy it merges; a manual policy still asks", async (t) => {
    const group = (groups) => specObject({ plans: [{ id: "02-next", group: "g" }, { id: "03-last", group: "g" }], ...(groups ? { groups } : {}) });
    const { repoRoot } = makeRepo(t, { spec: group() });
    // The merge commits with the identity of the repo, which a CI machine does not have.
    for (const [k, v] of [["user.name", "Swarm Test"], ["user.email", "test@example.com"]]) gitRun(repoRoot, ["config", k, v]);
    for (const id of ["02-next", "03-last"]) {
      gitRun(repoRoot, ["checkout", "-q", "-b", `swarm/${SPEC}/${id}`, "feat/test"]);
      fs.writeFileSync(path.join(repoRoot, "src", `${id}.js`), "export {};\n");
      writeSpecFile(repoRoot, planFile(id, "handover.md"), CLOSED);
      commitAll(repoRoot, id);
    }
    gitRun(repoRoot, ["checkout", "-q", "feat/test"]);
    const copy = copier(t, repoRoot);
    for (const [name, groups, autonomy, merges] of [
      ["no policy", undefined, "full", true],
      ["a group without merge", { g: {} }, "full", true],
      ["manual policy", { g: { merge: "manual" } }, "full", false],
      ["control: no policy with manual", undefined, "manual", false]
    ]) {
      await t.test(name, () => {
        const root = copy();
        writeConfig(root, { autonomy, verify: { test: [process.execPath, "-e", ""] } });
        writeSpecFile(root, "spec.json", asText(group(groups)));
        const before = commitAll(root);
        const res = runSwarmCli(["spec", "worktree", "verify-merge", SPEC_REL, "--group", "g", "--apply", "--json"], { cwd: root });
        if (merges) {
          assert.equal(res.status, 0, res.stdout || res.stderr);
          assert.deepEqual([res.json.applied, res.json.mergePolicy], [true, "auto"]);
        } else {
          refused(res, "E_HUMAN_REQUIRED");
          assert.equal(headOf(root), before);
        }
        for (const id of ["02-next", "03-last"]) assert.equal(fs.existsSync(path.join(root, "src", `${id}.js`)), merges, id);
      });
    }
  });
});
