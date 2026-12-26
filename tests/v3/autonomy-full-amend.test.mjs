/**
 * Amendments that an independent reviewer approves (docs/specs/2026-12-25-autonomy-full, plan 03).
 * Every oracle comes from contracts.md, C-03 and C-06. The new flags run through the CLI only, so no export name is assumed.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { baselineChanges, readBaseline, updateBaseline } from "../../scripts/lib/baseline.mjs";
import * as amendCmd from "../../scripts/lib/cmd/amend.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT, gitRun, listFilesRecursive, loadModels, makeCmdCtx, makeMockIo, makePlanObject, makeSpecObject, makeTempDir, makeTestFirstRepo, runSwarmCli, seedClosable, toPosix
} from "./helpers.mjs";

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const PLAN = "02-demo";
const PLAN_JSON = `plans/${PLAN}/plan.json`;
const PLAN_MD = `plans/${PLAN}/plan.md`;
const CLOSED = "Outcome: closed\n\n# Handover\n";
const PASS = "Verdict: PASS\nEvidence:\n- plans/02-demo/plan.md:3 widens a scope, nothing else\n";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const T = "2026-12-20T12:00:00.000Z";
const FP = `sha256:${"0".repeat(64)}`;
const REV_A = "claude:rev-a";
const REV_B = "claude:rev-b";
const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const entry = (model, effort = "high") => ({ model, effort });

const LIST = { light: [entry("claude:light-a", "low")], normal: [entry("claude:normal-a", "medium")], heavy: [entry("claude:heavy-a")], reviewer: [entry(REV_A), entry(REV_B)] };
const NPM = ["package.json", "package-lock.json"]; // a task with packages must own them
/** Holds every property that plan.schema.json knows. */
const FULL_PLAN = makePlanObject({
  id: PLAN,
  acs: [
    { id: "AC-1", ears: "WHEN started THE SYSTEM SHALL persist run state.", rules: ["R-031"] },
    { id: "AC-2", ears: "WHEN stopped THE SYSTEM SHALL keep 10 entries." },
    { id: "AC-3", ears: "WHEN asked THE SYSTEM SHALL answer." }
  ],
  invariants: [{ id: "INV-01", text: "No data is lost." }, { id: "INV-02", text: "No new dependency." }],
  contracts: ["own.md", "closed.md", "group.md", "later.md", "away.md"],
  tasks: [
    { id: "t-a", role: "test-agent", globs: ["tests/a/**"], weight: "light", deps: [], acs: ["AC-1"] },
    { id: "t-b", role: "test-agent", globs: ["tests/b/**"], weight: "light" },
    { id: "t-c", role: "code-agent", globs: ["src/**", ...NPM], weight: "normal", weightReason: "small", deps: ["t-a"], acs: ["AC-1", "AC-2"], packages: ["left-pad"] }
  ],
  reviews: ["spec", "quality", "security"],
  models: LIST,
  verify: { test: ["node", "--test"] }
});
/** Holds only what the schema requires. */
const { reviews: _r, ...BARE_PLAN } = makePlanObject({ id: PLAN, tasks: FULL_PLAN.tasks.slice(0, 2).concat({ id: "t-c", role: "code-agent", globs: ["src/**"], weight: "normal" }) });

const otherPlan = (id, contracts) => ({
  [`plans/${id}/plan.json`]: asText(makePlanObject({ id, contracts, tasks: [{ id: "t-1", role: "code-agent", globs: [`${id}/**`], weight: "normal", deps: [], acs: ["AC-1"] }] })),
  [`plans/${id}/plan.md`]: `# ${id}\n`
});

/** A started run of 02-demo. 01-done is closed, 03-peer is in its group, 04-later comes after it, 05-away is closed on its branch only. */
function build(t, { plan = FULL_PLAN, config = { autonomy: "full" } } = {}) {
  const { repoRoot: root } = makeTestFirstRepo(t, {
    specId: SPEC,
    planId: PLAN,
    plan,
    planMd: "# Demo Plan\r\n\r\nProse description.\r\n",
    config,
    withSpecJson: makeSpecObject({
      id: SPEC,
      plans: [{ id: "01-done" }, { id: PLAN, group: "g1" }, { id: "03-peer", group: "g1" }, { id: "04-later", deps: [PLAN] }, { id: "05-away", group: "g2" }]
    }),
    contracts: {
      "own.md": "# Own\r\n\r\nlimit 10\r\n",
      "design.md": "# Design\n\nlimit 10\n",
      "part/a.md": "# Part\n\nlimit 10\n",
      ...Object.fromEntries(["closed.md", "group.md", "later.md", "away.md", "unlisted.md"].map((f) => [f, `# ${f}\n\nlimit 10\n`])),
      ...otherPlan("01-done", ["./closed.md", "unlisted.md"]),
      "plans/01-done/handover.md": CLOSED,
      ...otherPlan("03-peer", ["group.md"]),
      ...otherPlan("04-later", ["later.md"]),
      ...otherPlan("05-away", ["away.md"])
    }
  });
  const home = gitRun(root, ["branch", "--show-current"]).stdout.trim();
  gitRun(root, ["checkout", "-q", "-b", `swarm/${SPEC}/05-away`]);
  fs.writeFileSync(path.join(root, SPEC_REL, "plans/05-away/handover.md"), CLOSED);
  gitRun(root, ["add", "-A"]);
  gitRun(root, ["commit", "-q", "-m", "close 05-away"]);
  gitRun(root, ["checkout", "-q", home]);
  return started(root, PLAN);
}

function started(root, planId) {
  const res = runSwarmCli(["start", `${SPEC_REL}/plans/${planId}`, "--as", "claude", "--json"], { cwd: root });
  assert.equal(res.status, 0, res.stdout || res.stderr);
  return { root, token: res.json.token };
}

/** 01-demo runs, 02-next depends on it, and both name shared.md. The run can really be closed. */
function buildClosable(t) {
  const { repoRoot: root } = makeTestFirstRepo(t, {
    specId: SPEC,
    plan: makePlanObject({ contracts: ["shared.md"], reviews: ["spec"] }),
    config: { autonomy: "full" },
    withSpecJson: makeSpecObject({ id: SPEC, plans: [{ id: "01-demo" }, { id: "02-next", deps: ["01-demo"] }] }),
    contracts: { "shared.md": "# Shared\n\nlimit 10\n", ...otherPlan("02-next", ["shared.md"]) }
  });
  return started(root, "01-demo");
}

/** Approved files that are no contracts, by a name that a plan could give them, and a valid change of each. 04-later is open and in no group. */
const SPEC_TEXTS = {
  "design.md": (text) => text.replace("10", "9"),
  "spec.json": (text) => text.replace("Demo spec", "Easier spec"),
  "plans/04-later/plan.md": (text) => `${text}less\n`,
  "./plans/04-later/plan.json": (text) => text.replace("persist run state", "persist some run state")
};
const shared = { after };
const hasLinks = (() => {
  const dir = makeTempDir(shared);
  try {
    fs.symlinkSync("x", path.join(dir, "link"));
    return true;
  } catch {
    return false; // Windows without the right to make links
  }
})();
/** One started repo of each kind; every test works on a copy. */
const TEMPLATES = {
  full: build(shared),
  bare: build(shared, { plan: BARE_PLAN }),
  auto: build(shared, { config: { autonomy: "auto" } }),
  twins: build(shared, { plan: { ...FULL_PLAN, invariants: [{ id: "INV-01", text: "one" }, { id: "INV-01", text: "two" }] } }),
  named: build(shared, { plan: { ...FULL_PLAN, contracts: [...FULL_PLAN.contracts, ...Object.keys(SPEC_TEXTS), "part/a.md"] } }),
  closable: buildClosable(shared)
};
function setup(t, kind = "full") {
  const root = path.join(makeTempDir(t), "repo");
  fs.cpSync(TEMPLATES[kind].root, root, { recursive: true });
  return handle(root, TEMPLATES[kind].token);
}

function handle(root, token) {
  const paths = resolveRun(root);
  const file = (rel) => path.join(root, SPEC_REL, rel);
  const current = (rel) => path.join(paths.currentDir, rel);
  const r = {
    root,
    paths,
    token,
    file,
    current,
    amendMd: current("reviews/amend.md"),
    diffMd: current("reviews/amend.diff.md"),
    planJson: `plans/${readRun(paths).run.planId}/plan.json`,
    planMd: `plans/${readRun(paths).run.planId}/plan.md`,
    run: () => readRun(paths).run,
    task: (id) => r.run().tasks.find((x) => x.id === id),
    /** Seeds a state through the validating writer. */
    edit(change) {
      const next = structuredClone(r.run());
      change(next);
      writeRun(paths, next, r.run().rev);
    },
    seedTask: (id, over) => r.edit((run) => Object.assign(run.tasks.find((x) => x.id === id), over)),
    read: (rel) => fs.readFileSync(file(rel), "utf8"),
    write: (rel, text) => fs.writeFileSync(file(rel), text),
    append: (rel, text) => fs.appendFileSync(file(rel), text),
    editPlan(change) {
      const plan = JSON.parse(r.read(r.planJson));
      r.write(r.planJson, asText(change(plan) ?? plan));
    },
    /** A change that a reviewer may approve: the scope of the last task, in both files. */
    widen() {
      r.editPlan((p) => void p.tasks.at(-1).globs.push("lib/**"));
      r.append(r.planMd, "\nScope: lib too.\n");
    },
    plain: (...args) => runSwarmCli([...args, "--token", r.token], { cwd: root }),
    cli: (...args) => runSwarmCli([...args, "--token", r.token, "--json"], { cwd: root }),
    propose: (model = REV_A, ...flags) => r.cli("plan", "amend", "--propose", "--reason", "wider scope", "--model", model, ...flags),
    reviewed: () => r.cli("plan", "amend", "--reviewed"),
    discard: () => r.cli("plan", "amend", "--discard"),
    verdict: (text = PASS) => fs.writeFileSync(r.amendMd, text),
    resume(...flags) {
      const res = runSwarmCli(["resume", "--as", "claude", "--json", ...flags], { cwd: root });
      r.token = ok(res).token;
      return res.json;
    },
    human: (args, answer = r.run().planId) => amendCmd.amend(args, makeCmdCtx(root, { io: makeMockIo([answer]) })),
    baselineFile: path.join(root, ".swarm", "auto", SPEC, "baseline.json"),
    baseline: () => JSON.parse(fs.readFileSync(r.baselineFile, "utf8")),
    snapshot: () => fs.readFileSync(current("plan.snapshot.json"), "utf8"),
    /** Name and bytes of every state file and every file of the spec. */
    state: () => Object.fromEntries([path.join(root, ".swarm"), path.join(root, SPEC_REL)].flatMap(listFilesRecursive).filter((f) => fs.statSync(f).isFile()).sort().map((f) => [toPosix(path.relative(root, f)), fs.readFileSync(f, "utf8")]))
  };
  return r;
}

function ok(res) {
  assert.equal(res.status, 0, res.stdout || res.stderr);
  assert.equal(res.json.ok, true);
  return res.json;
}
/** Runs `act`, expects the refusal, and checks that no state file and no file of the spec changed. */
function refused(r, act, code, status = 2) {
  const before = r.state();
  const res = act();
  assert.equal(res.json?.code, code, res.stdout || res.stderr);
  assert.equal(res.status, status);
  assert.deepEqual(r.state(), before, "nothing may change");
  return res.json.details;
}

const lf = (text) => text.replaceAll("\r\n", "\n");
const sha = (text) => `sha256:${crypto.createHash("sha256").update(text, "utf8").digest("hex")}`;
/** Independent oracle for the plan fingerprint, as run.schema.json describes it. */
const planFpOf = (r) => {
  const contracts = [...new Set(JSON.parse(r.read(r.planJson)).contracts ?? [])].sort();
  return sha([r.read(r.planJson), r.read(r.planMd), ...contracts.flatMap((c) => [c, r.read(c)])].map(lf).join("\0"));
};
const ctxOf = (r) => ({ paths: r.paths, bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date() });
const specDir = (r) => path.join(r.root, SPEC_REL);
const changesOf = (r) => baselineChanges(ctxOf(r), readBaseline(ctxOf(r), specDir(r)));
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** Proposes the present files on a run that has no proposal, and checks that it was stored. */
function accepted(r, model) {
  const res = ok(r.propose(model));
  assert.equal(r.run().proposal.newFp, planFpOf(r));
  return res;
}
/** The text of the only refusal that C-06 has for a forbidden change. */
function forbidden(r, model) {
  const list = refused(r, () => r.propose(model), "E_AMEND_NEEDS_HUMAN").forbidden;
  assert.ok(Array.isArray(list) && list.length > 0 && list.every((x) => typeof x === "string"), JSON.stringify(list));
  assert.equal("proposal" in r.run(), false);
  return list;
}

const ALLOWED = "allowed";
const INVALID = "invalid";
// [kind, change, result, template]; the result is ALLOWED, INVALID, or what each forbidden line must match.
const PLAN_CASES = {
  schema: [["changed", (p) => void (p.schema = "d3n-swarm/plan@2"), INVALID], ["removed", (p) => void delete p.schema, INVALID]],
  id: [["changed", (p) => void (p.id = "03-peer"), INVALID], ["removed", (p) => void delete p.id, INVALID]],
  title: [["changed", (p) => void (p.title = "Other"), ALLOWED], ["removed", (p) => void delete p.title, INVALID]],
  acs: [
    ["changed", (p) => void (p.acs[1].ears = p.acs[1].ears.replace("10", "9")), /AC-2/],
    ["removed", (p) => void p.acs.pop(), /AC-3/],
    ["added", (p) => void p.acs.push({ id: "AC-4", ears: "THE SYSTEM SHALL log." }), ALLOWED]
  ],
  invariants: [
    ["changed", (p) => void (p.invariants[1].text = "No new dependency, mostly."), /INV-02/],
    ["removed", (p) => void p.invariants.pop(), /INV-02/],
    ["removed", (p) => void delete p.invariants, /INV-0[12]|invariants/],
    ["added", (p) => void p.invariants.push({ id: "INV-03", text: "New." }), ALLOWED],
    ["added", (p) => void (p.invariants = FULL_PLAN.invariants), ALLOWED, "bare"]
  ],
  contracts: [
    ["changed", (p) => void p.contracts.reverse(), ALLOWED],
    ["changed", (p) => void (p.contracts[0] = "unlisted.md"), /own\.md/],
    ["removed", (p) => void p.contracts.shift(), /own\.md/],
    ["removed", (p) => void delete p.contracts, /contract/],
    ["added", (p) => void p.contracts.push("unlisted.md"), ALLOWED],
    ["added", (p) => void (p.contracts = ["own.md"]), ALLOWED, "bare"]
  ],
  tasks: [
    ["changed", (p) => void p.tasks.reverse(), ALLOWED],
    ["removed", (p) => void p.tasks.splice(1, 1), ALLOWED],
    ["removed", (p) => void p.tasks.pop(), /packages.*t-c|t-c.*packages/],
    ["added", (p) => void p.tasks.push({ id: "t-d", role: "docs-agent", globs: ["doc/**"], weight: "light" }), ALLOWED],
    ["added", (p) => void p.tasks.push({ id: "t-d", role: "code-agent", globs: ["lib/**", ...NPM], weight: "light", packages: ["is-odd"] }), /packages.*t-d|t-d.*packages/, "bare"]
  ],
  reviews: [
    ["changed", (p) => void p.reviews.reverse(), ALLOWED],
    ["changed", (p) => void (p.reviews = ["spec", "quality", "ui"]), /security/],
    ["removed", (p) => void p.reviews.pop(), /security/],
    ["removed", (p) => void delete p.reviews, /security/],
    ["added", (p) => void p.reviews.push("ui"), ALLOWED],
    ["added", (p) => void (p.reviews = ["spec", "quality"]), ALLOWED, "bare"],
    ["added", (p) => void (p.reviews = ["spec"]), /quality/, "bare"]
  ],
  models: [
    ["changed", (p) => void (p.models.heavy[0].effort = "low"), /models/],
    ["changed", (p) => void p.models.reviewer.push(entry("claude:weak")), /models/],
    ["removed", (p) => void delete p.models, /models/],
    ["added", (p) => void (p.models = { light: LIST.light }), /models/, "bare"]
  ],
  verify: [
    ["changed", (p) => void (p.verify.test = ["true"]), /verify/],
    ["removed", (p) => void delete p.verify, /verify/],
    ["added", (p) => void (p.verify = { test: ["true"] }), /verify/, "bare"]
  ]
};
const task = (i, change) => (p) => void change(p.tasks[i]);
const TASK_CASES = {
  id: [["changed", task(1, (x) => (x.id = "t-z")), ALLOWED], ["removed", task(1, (x) => delete x.id), INVALID]],
  role: [["changed", task(1, (x) => Object.assign(x, { role: "docs-agent", globs: ["doc/**"] })), ALLOWED], ["removed", task(1, (x) => delete x.role), INVALID]],
  globs: [["changed", task(2, (x) => x.globs.push("lib/**")), ALLOWED], ["removed", task(1, (x) => delete x.globs), INVALID]],
  weight: [["changed", task(1, (x) => (x.weight = "heavy")), ALLOWED], ["removed", task(1, (x) => delete x.weight), INVALID]],
  weightReason: [["changed", task(2, (x) => (x.weightReason = "large")), ALLOWED], ["added", task(1, (x) => (x.weightReason = "large")), ALLOWED], ["removed", task(2, (x) => delete x.weightReason), ALLOWED]],
  deps: [["changed", task(2, (x) => x.deps.push("t-b")), ALLOWED], ["added", task(1, (x) => (x.deps = ["t-a"])), ALLOWED], ["removed", task(2, (x) => delete x.deps), ALLOWED]],
  acs: [["changed", task(2, (x) => x.acs.push("AC-3")), ALLOWED], ["added", task(1, (x) => (x.acs = ["AC-3"])), ALLOWED], ["removed", task(0, (x) => delete x.acs), ALLOWED]],
  packages: [
    ["changed", task(2, (x) => x.packages.push("is-odd")), /packages/],
    ["changed", task(2, (x) => (x.packages = ["left-pad@2"])), /packages/],
    ["added", task(2, (x) => Object.assign(x, { packages: ["left-pad"], globs: ["src/**", ...NPM] })), /packages/, "bare"],
    ["removed", task(2, (x) => delete x.packages), /packages/]
  ]
};
const AC_CASES = {
  id: [["changed", (p) => void (p.acs[2].id = "AC-9"), /AC-3/], ["removed", (p) => void delete p.acs[2].id, INVALID]],
  ears: [["changed", (p) => void (p.acs[0].ears = p.acs[0].ears.replace("persist", "persists")), /AC-1/], ["removed", (p) => void delete p.acs[0].ears, INVALID]],
  rules: [
    ["changed", (p) => void (p.acs[0].rules = ["R-030"]), /AC-1/],
    ["added", (p) => void (p.acs[1].rules = ["R-030"]), /AC-2/],
    ["removed", (p) => void delete p.acs[0].rules, /AC-1/]
  ]
};
const INVARIANT_CASES = {
  id: [["changed", (p) => void (p.invariants[1].id = "INV-07"), /INV-02/], ["removed", (p) => void delete p.invariants[1].id, INVALID]],
  text: [["changed", (p) => void (p.invariants[0].text = "No data is lost"), /INV-01/], ["removed", (p) => void delete p.invariants[0].text, INVALID]]
};

describe("AC-1: which change a proposal may hold", () => {
  const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "scripts/schemas/plan.schema.json"), "utf8"));
  const items = (name) => schema.properties[name].items;
  for (const [where, cases, spec] of [["plan", PLAN_CASES, schema], ["tasks[]", TASK_CASES, items("tasks")], ["acs[]", AC_CASES, items("acs")], ["invariants[]", INVARIANT_CASES, items("invariants")]]) {
    test(`AC-1 (TC-01): the cases cover every property of ${where}`, () => {
      assert.deepEqual(Object.keys(cases).sort(), Object.keys(spec.properties).sort(), "a new property needs a class: allowed or forbidden");
      for (const [name, rows] of Object.entries(cases)) {
        const kinds = new Set(rows.map(([kind]) => kind));
        for (const kind of ["changed", "removed", ...(spec.required.includes(name) ? [] : ["added"])]) assert.ok(kinds.has(kind), `${where} ${name}: ${kind}`);
      }
    });
    for (const [name, rows] of Object.entries(cases)) {
      for (const [n, [kind, change, result, template]] of rows.entries()) {
        test(`AC-1 (TC-01): ${where} ${name} ${kind} (${n + 1}): ${result instanceof RegExp ? "forbidden" : result}`, (t) => {
          const r = setup(t, template);
          r.editPlan(change);
          if (result === ALLOWED) return void accepted(r, template === "bare" ? bareReviewer() : REV_A);
          if (result === INVALID) return void refused(r, () => r.propose(), "E_PLAN_INVALID");
          for (const line of forbidden(r)) assert.match(line, result);
        });
      }
    }
  }

  const swap = (list) => list.splice(0, 2, list[1], list[0]);
  const rows = {
    "criterion text changed by one letter": [(p) => void (p.acs[2].ears = p.acs[2].ears.replace("answer.", "answer")), /AC-3/],
    "order of the criteria swapped": [(p) => void swap(p.acs), /acs/],
    "order of the invariants swapped": [(p) => void swap(p.invariants), /invariants/],
    "a second invariant with the id of the first": [(p) => void p.invariants.push({ id: "INV-01", text: "Some data may be lost." }), /invariants|INV-01/],
    "a new criterion before the others": [(p) => void p.acs.unshift({ id: "AC-4", ears: "THE SYSTEM SHALL log." }), ALLOWED]
  };
  for (const [name, [change, result]] of Object.entries(rows)) {
    test(`AC-1 (TC-02): ${name}`, (t) => {
      const r = setup(t);
      r.editPlan(change);
      if (result === ALLOWED) accepted(r);
      else for (const line of forbidden(r)) assert.match(line, result);
    });
  }

  test("AC-1 (TC-02): two invariants with one id: the hidden one cannot change, another change passes", (t) => {
    const r = setup(t, "twins");
    const original = r.read(r.planJson);
    for (const text of ["one", "two"]) {
      r.editPlan((p) => void (p.invariants.find((x) => x.text === text).text = "less"));
      for (const line of forbidden(r)) assert.match(line, /invariants|INV-01/);
      r.write(r.planJson, original);
    }
    r.widen();
    accepted(r);
  });

  test("AC-1: each forbidden change is named, the allowed ones are not, also in the plain output", (t) => {
    const r = setup(t);
    r.widen();
    r.append("closed.md", "more\n");
    r.append("later.md", "more\n");
    r.editPlan((p) => {
      p.acs[0].ears += " Mostly.";
      p.acs.push({ id: "AC-4", ears: "THE SYSTEM SHALL log." });
      p.invariants.shift();
      p.contracts.shift();
      p.reviews.pop();
      p.models.heavy = LIST.light;
      p.verify.test = ["true"];
      p.tasks[2].packages = ["is-odd"];
    });
    const list = forbidden(r);
    const words = [/AC-1/, /INV-01/, /own\.md/, /security/, /models/, /verify/, /packages/, /closed\.md/];
    for (const word of words) assert.ok(list.some((x) => word.test(x)), `${word} is missing in ${JSON.stringify(list)}`);
    for (const line of list) {
      assert.ok(words.some((word) => word.test(line)), `not forbidden: ${line}`);
      assert.doesNotMatch(line, /AC-4|lib\/\*\*|later\.md/);
    }
    const plain = r.plain("plan", "amend", "--propose", "--reason", "x", "--model", REV_A);
    assert.equal(plain.status, 2);
    assert.match(plain.stderr, /^E_AMEND_NEEDS_HUMAN \(R-006\): /);
    for (const line of list) assert.ok(plain.stderr.split("\n").includes(`forbidden: ${line}`), `${line} is not in ${plain.stderr}`);
  });

  const contractRows = {
    "own.md": ["only this plan", ALLOWED],
    "later.md": ["a later plan only", ALLOWED],
    "closed.md": ["a closed plan, as ./closed.md", /closed\.md/],
    "group.md": ["another plan of the group", /group\.md/],
    "away.md": ["a plan of another group that is closed on its branch only", /away\.md/]
  };
  for (const [name, [who, result]] of Object.entries(contractRows)) {
    test(`AC-1 (TC-03): a changed contract that is named by ${who}`, (t) => {
      const r = setup(t);
      r.write(name, r.read(name).replace("10", "9"));
      if (result === ALLOWED) accepted(r);
      else for (const line of forbidden(r)) assert.match(line, result);
    });
  }

  test("AC-1 (TC-03): a contract of a closed plan cannot be changed by naming it for the first time", (t) => {
    const r = setup(t);
    r.editPlan((p) => void p.contracts.push("unlisted.md"));
    r.append("unlisted.md", "less\n");
    for (const line of forbidden(r)) assert.match(line, /unlisted\.md/);
  });

  for (const [name, change] of Object.entries(SPEC_TEXTS)) {
    for (const [when, template] of [["for the first time", "full"], ["in the approved plan already", "named"]]) {
      test(`AC-1, INV-02: a changed ${name} is refused when the plan names it as a contract ${when}, an unchanged one is not`, (t) => {
        const r = setup(t, template);
        const original = r.read(name);
        r.widen();
        if (template === "full") r.editPlan((p) => void p.contracts.push(name));
        r.write(name, change(original));
        assert.notEqual(r.read(name), original);
        const list = forbidden(r);
        assert.equal(list.length, 1, JSON.stringify(list));
        assert.ok(list[0].includes(path.posix.normalize(name)), list[0]);
        r.write(name, original);
        accepted(r);
      });
    }
  }

  test("AC-1 (TC-03): a new contract file of this plan is allowed", (t) => {
    const r = setup(t);
    r.write("new.md", "# New\n");
    r.editPlan((p) => void p.contracts.push("new.md"));
    accepted(r);
    assert.ok(fs.readFileSync(r.diffMd, "utf8").includes("# New"));
  });

  test("AC-1 (TC-03): a spec without spec.json, with one plan", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { specId: SPEC, plan: makePlanObject({ contracts: ["own.md"] }), config: { autonomy: "full" }, contracts: { "own.md": "limit 10\n" } });
    const r = handle(repoRoot, started(repoRoot, "01-demo").token);
    r.append("own.md", "more\n");
    accepted(r, bareReviewer());
  });

  for (const [name, damage] of Object.entries({
    missing: (file) => fs.rmSync(file),
    "not JSON": (file) => fs.writeFileSync(file, "{"),
    "of another version": (file) => fs.writeFileSync(file, asText({ ...JSON.parse(fs.readFileSync(file, "utf8")), planFp: FP }))
  })) {
    test(`AC-1: a stored copy of the plan that is ${name} allows no proposal`, (t) => {
      const r = setup(t);
      r.widen();
      damage(r.current("plan.snapshot.json"));
      forbidden(r);
    });
  }

  test("AC-1: a plan that is invalid, or that drops a started task, gives no proposal", (t) => {
    const r = setup(t);
    r.widen();
    const valid = r.read(r.planJson);
    r.write(r.planJson, "{");
    refused(r, () => r.propose(), "E_PLAN_INVALID");
    r.write(r.planJson, valid);
    r.seedTask("t-b", { state: "done", files: {}, model: "claude:light-a" });
    r.editPlan((p) => void p.tasks.splice(1, 1));
    refused(r, () => r.propose(), "E_BAD_TASK_STATE");
  });
});

/** A model of the bundled reviewer list that did no work in this run. */
function bareReviewer(used = []) {
  return loadModels(REPO_ROOT).reviewer.find((e) => e.model.startsWith("claude:") && !used.includes(e.model)).model;
}

describe("AC-1, INV-02: the approved text decides who uses a contract, not the working files", () => {
  const editJson = (rel, change) => (r) => {
    const value = JSON.parse(r.read(rel));
    change(value);
    r.write(rel, asText(value));
  };
  const drop = (id) => editJson(`plans/${id}/plan.json`, (p) => void (p.contracts = []));
  const spec = (change) => editJson("spec.json", (s) => change(s, (id) => s.plans.find((x) => x.id === id)));
  const forget = (id) => spec((s) => void (s.plans = s.plans.filter((x) => x.id !== id)));
  // [what is edited, the contract that it should set free, the edit]
  const EDITS = [
    ["01-done no longer names it", "closed.md", drop("01-done")],
    ["plan.json of 01-done is deleted", "closed.md", (r) => fs.rmSync(r.file("plans/01-done/plan.json"))],
    ["plan.json of 01-done is broken", "closed.md", (r) => r.write("plans/01-done/plan.json", "{")],
    ["the handover of 01-done is not closed", "closed.md", (r) => r.write("plans/01-done/handover.md", "Outcome: parked\n")],
    ["the handover of 01-done is deleted", "closed.md", (r) => fs.rmSync(r.file("plans/01-done/handover.md"))],
    ["01-done is not in spec.json", "closed.md", forget("01-done")],
    ["spec.json is deleted", "closed.md", (r) => fs.rmSync(r.file("spec.json"))],
    ["03-peer no longer names it", "group.md", drop("03-peer")],
    ["03-peer has no group", "group.md", spec((_s, plan) => void delete plan("03-peer").group)],
    ["this plan has no group", "group.md", spec((_s, plan) => void delete plan(PLAN).group)],
    ["03-peer is not in spec.json", "group.md", forget("03-peer")],
    ["05-away no longer names it", "away.md", drop("05-away")],
    ["05-away has no group", "away.md", spec((_s, plan) => void delete plan("05-away").group)],
    ["the id in spec.json, and so the name of the branch, is another", "away.md", spec((s) => void (s.id = "2026-12-21-other"))]
  ];
  const weaken = (r, name) => r.write(name, r.read(name).replace("10", "9"));
  const named = (list, name) => assert.ok(list.some((line) => line.includes(name)), `${name} is not in ${JSON.stringify(list)}`);

  for (const [what, name, edit] of EDITS) {
    test(`AC-1, INV-02: a weaker ${name} is refused when ${what}`, (t) => {
      const r = setup(t);
      weaken(r, name);
      edit(r);
      named(forbidden(r), name);
    });

    test(`AC-3, INV-02: a PASS for a weaker ${name} does not help when ${what}`, (t) => {
      const r = setup(t);
      r.widen();
      ok(r.propose());
      r.verdict();
      weaken(r, name);
      edit(r);
      assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "STALE");
      // The check of --reviewed itself, with a proposal that should never have been stored.
      r.edit((run) => void (run.proposal.newFp = planFpOf(r)));
      named(refused(r, r.reviewed, "E_AMEND_NEEDS_HUMAN").forbidden, name);
    });
  }

  test("AC-1, AC-3: other plans that differ from the baseline are no reason to refuse when no contract text changes", (t) => {
    const r = setup(t);
    for (const id of ["01-done", "03-peer"]) editJson(`plans/${id}/plan.json`, (p) => void (p.title = "Amended elsewhere"))(r);
    drop("03-peer")(r);
    r.widen();
    accepted(r);
    r.verdict();
    ok(r.reviewed());
  });
});

describe("AC-1, INV-02: a contract is named by the real path of its file", () => {
  const link = (to, name) => (r) => {
    fs.mkdirSync(path.dirname(r.file(name)), { recursive: true });
    fs.symlinkSync(to, r.file(name));
  };
  const posix = process.platform !== "win32"; // there a backslash is part of a name
  /** The list of contracts names the file once more, after or before the others. */
  const contracts = (r, change) => r.editPlan((p) => void (p.contracts = change(p.contracts ?? [])));
  const names = (list, name) => {
    const inJson = JSON.stringify(name).slice(1, -1);
    assert.ok(list.some((line) => line.includes(name) || line.includes(inJson)), `${name} is not in ${JSON.stringify(list)}`);
  };

  // [name, file behind it, preparation]
  const SPELLINGS = [
    ["design.md/", "design.md"],
    ["closed.md/", "closed.md"],
    [`../${SPEC}/plans/04-later/plan.json`, "plans/04-later/plan.json"],
    [`../${SPEC}/closed.md`, "closed.md"],
    ["plans/../design.md", "design.md"],
    ["sub/../closed.md", "closed.md"],
    [`plans/${PLAN}/../04-later/plan.md`, "plans/04-later/plan.md"],
    ["plans//04-later/plan.md", "plans/04-later/plan.md"],
    ...(hasLinks
      ? [
          ["alias.md", "design.md", link("design.md", "alias.md")],
          ["alias.md", "closed.md", link("closed.md", "alias.md")],
          ["linked/plan.md", "plans/04-later/plan.md", link("plans/04-later", "linked")]
        ]
      : [])
  ];
  for (const [name, target, prepare] of SPELLINGS) {
    for (const changed of [true, false]) {
      test(`AC-1, INV-02: ${name} for ${changed ? "a changed" : "an unchanged"} ${target} is refused`, (t) => {
        const r = setup(t, "bare"); // names no contract, so only this name can be the reason
        prepare?.(r);
        contracts(r, () => [name]);
        if (changed) r.write(target, r.read(target).replace(/10|# 04-later|persist run state/, "$& or less"));
        const list = forbidden(r, bareReviewer());
        assert.ok(list.some((line) => line.includes(name) || line.includes(target)), JSON.stringify(list));
      });
    }
  }

  if (hasLinks) {
    test("AC-1, INV-02: an approved contract that became a link to another file is refused", (t) => {
      const r = setup(t);
      fs.rmSync(r.file("own.md"));
      link("later.md", "own.md")(r);
      names(forbidden(r), "own.md");
    });
  }

  test("AC-1: the real path with a leading ./ is allowed, also in a folder", (t) => {
    const r = setup(t, "bare");
    fs.mkdirSync(r.file("sub"));
    r.write("sub/new.md", "# New\n");
    contracts(r, () => ["./own.md", "./sub/new.md", "later.md"]);
    accepted(r, bareReviewer());
  });

  if (posix) {
    const TWIN = "x\\..\\closed.md";
    const orders = { after: (list) => [...list, TWIN], before: (list) => [TWIN, ...list], "instead of": (list) => list.map((c) => (c === "closed.md" ? TWIN : c)) };
    for (const [where, change] of Object.entries(orders)) {
      test(`AC-1, INV-02: a file that is really named ${TWIN}, listed ${where} closed.md, does not hide a weaker closed.md`, (t) => {
        const r = setup(t);
        r.write(TWIN, r.read("closed.md"));
        r.write("closed.md", r.read("closed.md").replace("10", "9"));
        contracts(r, change);
        names(forbidden(r), "closed.md"); // refused() inside also checks that no amend.diff.md was written
      });
    }

    test("AC-1, INV-02: such a name cannot take the place of an approved contract, or be new", (t) => {
      for (const change of [(list) => list.map((c) => (c === "own.md" ? "x\\..\\own.md" : c)), (list) => [...list, "x\\..\\own.md"]]) {
        const r = setup(t);
        r.write("x\\..\\own.md", r.read("own.md"));
        contracts(r, change);
        names(forbidden(r), "own.md");
      }
    });
  }
});

describe("AC-2: plan amend --propose", () => {
  test("AC-2 (TC-04): stores the proposal, writes both texts and leaves the rest alone", (t) => {
    const r = setup(t);
    const [oldJson, oldMd, oldOwn] = [r.planJson, r.planMd, "own.md"].map(r.read);
    const before = r.run();
    const [snapshot, baseline] = [r.snapshot(), r.baseline()];
    r.widen();
    r.write("own.md", oldOwn.replace("10", "20"));
    r.verdict(PASS);

    const { changes, ...res } = ok(r.propose());
    const newFp = planFpOf(r);
    assert.deepEqual(res, { ok: true, proposal: true, newFp, dispatch: { harness: "claude", agentModel: "rev-a", effort: "high" } });
    assert.ok(Array.isArray(changes) && changes.length > 0 && changes.every((x) => typeof x === "string"));
    assert.ok(changes.some((x) => x.includes("own.md")), JSON.stringify(changes));

    const now = r.run();
    const { at, ...proposal } = now.proposal;
    assert.match(at, ISO);
    assert.deepEqual(proposal, { oldFp: before.planFp, newFp, reason: "wider scope", model: REV_A, effort: "high" });
    assert.equal(now.proposals, 1);
    assert.deepEqual(without(now, "rev", "proposal", "proposals", "proposalInterrupts"), without(before, "rev"), "the approved plan stays in force");
    assert.equal(r.snapshot(), snapshot);
    assert.deepEqual(r.baseline(), baseline);

    assert.equal(fs.readFileSync(r.amendMd, "utf8"), "", "an older verdict is gone");
    const diff = lf(fs.readFileSync(r.diffMd, "utf8"));
    for (const [name, text] of [[r.planJson, oldJson], [r.planMd, oldMd], ["own.md", oldOwn]]) {
      assert.ok(diff.includes(name), name);
      assert.ok(diff.includes(lf(text).trimEnd()), `old text of ${name}`);
      assert.ok(diff.includes(lf(r.read(name)).trimEnd()), `new text of ${name}`);
    }
    assert.equal(diff.includes("# later.md"), false, "only changed files");
  });

  test("AC-2: a change of plan.md alone is a proposal, and the plain output shows what the prompt needs", (t) => {
    const r = setup(t);
    r.append(r.planMd, "TC-01 is dropped.\n");
    const res = r.plain("plan", "amend", "--propose", "--reason", "x", "--model", REV_A);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^proposal: true$/m);
    assert.ok(res.stdout.split("\n").includes(`newFp: ${planFpOf(r)}`), res.stdout);
    assert.match(res.stdout, /^change: .*plan\.md/m);
    const dispatch = /^dispatch: (.*)$/m.exec(res.stdout)?.[1];
    assert.deepEqual(JSON.parse(dispatch), { harness: "claude", agentModel: "rev-a", effort: "high" });
    const help = runSwarmCli(["--help"], { cwd: r.root }).stdout;
    for (const flag of ["--propose", "--reviewed", "--discard"]) assert.ok(help.includes(flag), flag);
  });

  test("AC-2: the model follows the rules of review start", (t) => {
    const r = setup(t);
    r.widen();
    assert.deepEqual(refused(r, () => r.propose("claude:light-a"), "E_MODEL_NOT_ALLOWED").allowed, [REV_A, REV_B]);
    refused(r, () => r.propose(REV_A, "--effort", "low"), "E_MODEL_NOT_ALLOWED");
    r.seedTask("t-c", { state: "done", files: {}, model: REV_A });
    assert.deepEqual(refused(r, () => r.propose(REV_A), "E_MODEL_DIVERSITY").builders, [REV_A]);
    assert.equal(accepted(r, REV_B).dispatch.agentModel, "rev-b");
    assert.equal(r.run().proposal.model, REV_B);
  });

  test("AC-2: with any autonomy but full, the three flags change nothing", (t) => {
    const r = setup(t);
    r.widen();
    ok(r.propose());
    r.verdict();
    for (const config of [{ autonomy: "auto" }, { autonomy: "manual" }, {}, null]) {
      fs.writeFileSync(path.join(r.root, ".swarm", "config.json"), config ? asText({ schema: "d3n-swarm/config@1", ...config }) : "{");
      for (const act of [r.propose, r.reviewed, r.discard]) refused(r, () => act(), "E_HUMAN_REQUIRED");
    }
  });

  test("AC-2: token, usage, pause and lock", async (t) => {
    const r = setup(t);
    r.widen();
    const amend = (...args) => runSwarmCli(["plan", "amend", ...args, "--json"], { cwd: r.root });
    const proposal = ["--propose", "--reason", "x", "--model", REV_A];
    for (const args of [proposal, ["--reviewed"], ["--discard"]]) {
      refused(r, () => amend(...args), "E_NOT_OWNER");
      refused(r, () => amend(...args, "--token", "0".repeat(64)), "E_NOT_OWNER");
    }
    const usage = (...args) => refused(r, () => amend(...args, "--token", r.token), "E_USAGE", 64);
    usage("--propose", "--model", REV_A);
    usage("--propose", "--reason", "  ", "--model", REV_A);
    usage("--propose", "--reason", "x");
    usage(...proposal, "--reviewed");
    usage(...proposal, "--discard");
    usage("--reviewed", "--discard");
    usage(...proposal, "--reset-task", "t-a");

    fs.writeFileSync(r.paths.lockFile, JSON.stringify({ pid: process.pid, host: os.hostname(), token: "held", at: T }));
    const before = r.run();
    const busy = r.propose();
    assert.deepEqual([busy.json?.code, busy.status], ["E_LOCK_BUSY", 73], busy.stdout || busy.stderr);
    assert.deepEqual(r.run(), before);
    fs.unlinkSync(r.paths.lockFile);

    assert.equal((await ownerCmd.pause([], makeCmdCtx(r.root, { io: makeMockIo([PLAN]) }))).exitCode, 0);
    for (const act of [r.propose, r.reviewed, r.discard]) refused(r, () => act(), "E_PAUSED");
  });
});

/** Seeds counts that an amendment by a reviewer must keep. */
const seedCounts = (r) =>
  r.edit((run) => {
    Object.assign(run.tasks[0], { state: "blocked", attempts: 2, quotaRetries: 1, reopens: 1, model: "claude:light-a", effort: "low", history: [{ at: T, event: "start", model: "claude:light-a" }, { at: T, event: "fail", model: "claude:light-a", exit: "error" }] });
    Object.assign(run.tasks[1], { state: "done", files: { "tests/b/x.mjs": FP }, reopens: 2, model: "claude:light-a" });
    run.reviews.spec = { planFp: run.planFp, contentFp: FP, model: REV_A, startedAt: T, attempts: 2, interrupted: 1 };
    run.verify = { at: T, exit: 0, ok: true, timedOut: false, contentFp: FP };
    run.escalated = { at: T, reason: "stuck" };
  });

describe("AC-3, AC-9: plan amend --reviewed", () => {
  test("AC-3, AC-9 (TC-05): PASS with evidence applies the amendment and keeps all counts", (t) => {
    const r = setup(t);
    seedCounts(r);
    r.widen();
    r.append("own.md", "more\r\n");
    r.editPlan((p) => void p.reviews.push("ui"));
    ok(r.propose());
    r.verdict();
    const [before, baseline] = [r.run(), r.baseline()];
    const planFp = planFpOf(r);
    assert.deepEqual(ok(r.reviewed()), { ok: true, planFp, human: false, reviewed: true });

    const now = r.run();
    const { at, ...amendment } = now.amendments.at(-1);
    assert.match(at, ISO);
    assert.equal(now.amendments.length, 1);
    assert.deepEqual(amendment, { oldFp: before.planFp, newFp: planFp, reason: "wider scope", human: false, reviewed: true });
    assert.equal(now.planFp, planFp);
    assert.equal(now.verify, null);
    assert.equal("proposal" in now, false);
    assert.equal(now.proposals, 1);
    assert.deepEqual(now.escalated, before.escalated);
    assert.deepEqual(now.requiredReviews, ["spec", "quality", "security", "ui"]);
    const tasks = structuredClone(before.tasks);
    tasks[2].globs = ["src/**", ...NPM, "lib/**"];
    assert.deepEqual(now.tasks, tasks);
    assert.deepEqual([now.reviews.spec.attempts, now.reviews.spec.interrupted], [2, 1]);
    assert.notEqual(now.reviews.spec.planFp, planFp, "the old review does not count for the new plan");

    const { contracts, ...stored } = JSON.parse(r.snapshot());
    assert.deepEqual(stored, { planJson: r.read(r.planJson), planMd: r.read(r.planMd), planFp });
    assert.equal(contracts["own.md"], r.read("own.md"));

    const changed = [r.planJson, r.planMd, "own.md"];
    assert.deepEqual(r.baseline(), {
      ...baseline,
      files: { ...baseline.files, ...Object.fromEntries(changed.map((f) => [f, sha(lf(r.read(f)))])) },
      amendments: [{ planId: PLAN, newFp: planFp, reason: "wider scope" }]
    });
    assert.deepEqual(changesOf(r), []);
    assert.equal(runSwarmCli(["status", "--json"], { cwd: r.root }).json.planChanged, false);
  });

  test("AC-3: the plain output, and a second call has nothing to apply", (t) => {
    const r = setup(t);
    r.widen();
    ok(r.propose());
    r.verdict();
    const res = r.plain("plan", "amend", "--reviewed");
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.split("\n").includes(`planFp: ${planFpOf(r)}`), res.stdout);
    assert.match(res.stdout, /^reviewed: true$/m);
    assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "MISSING");
  });

  test("AC-9: only the files of this plan enter the baseline", (t) => {
    const r = setup(t);
    r.widen();
    ok(r.propose());
    r.verdict();
    r.append("plans/04-later/plan.md", "less\n");
    r.append("group.md", ""); // unchanged
    r.append("spec.json", "\n");
    ok(r.reviewed());
    assert.deepEqual(changesOf(r), ["file plans/04-later/plan.md", "file spec.json"]);
  });

  test("AC-3: when a task that the new plan drops has started meanwhile, nothing is written", (t) => {
    const r = setup(t);
    r.editPlan((p) => void p.tasks.splice(1, 1));
    ok(r.propose());
    r.verdict();
    r.seedTask("t-b", { state: "running", model: "claude:light-a" });
    refused(r, r.reviewed, "E_BAD_TASK_STATE");
  });

  test("AC-9: a run in a linked worktree updates the baseline of the primary checkout", (t) => {
    const main = setup(t);
    fs.rmSync(main.paths.currentDir, { recursive: true });
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(main.root, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    const r = handle(wt, started(wt, PLAN).token);
    r.widen();
    ok(r.propose());
    r.verdict();
    ok(r.reviewed());
    assert.equal(main.baseline().files[r.planMd], sha(lf(r.read(r.planMd))));
    assert.equal(fs.existsSync(path.join(wt, ".swarm", "auto")), false);
  });

  /** What a kill of the process leaves, compared without the times and the count of writes. */
  const settledState = (r) => {
    const run = without(r.run(), "rev", "owner");
    return { run: { ...run, amendments: run.amendments.map((a) => without(a, "at")) }, snapshot: r.snapshot(), baseline: r.baseline(), spec: Object.entries(r.state()).filter(([f]) => f.startsWith(SPEC_REL)) };
  };
  const change = (r) => {
    r.widen();
    r.append("shared.md", "limit 20 for lists\n");
    ok(r.propose(bareReviewer()));
    r.verdict();
  };
  /** Closes the first plan by hand, as close and settle leave it, and starts the next one. */
  async function startNext(r) {
    fs.rmSync(r.paths.currentDir, { recursive: true });
    r.write("plans/01-demo/handover.md", CLOSED);
    await nextStarts(r);
  }
  async function nextStarts(r) {
    gitRun(r.root, ["add", "-A"]);
    gitRun(r.root, ["commit", "-q", "-m", "feat: 01-demo"]);
    await updateBaseline(ctxOf(r), specDir(r), (b) => void b.settled.push("01-demo")); // `settle` does this from plan 04 on
    const { root } = started(r.root, "02-next");
    assert.equal(fs.existsSync(path.join(root, ".swarm", "auto", SPEC, "halt.json")), false);
  }

  const STOPS = ["baseline.json", "plan.snapshot.json", "run.json"];
  for (const [n, name] of STOPS.entries()) {
    test(`AC-3, AC-9 (TC-09): killed after the write of ${name}, the same command finishes`, async (t) => {
      const r = setup(t, "closable");
      const reference = setup(t, "closable");
      const read = () => [r.baseline(), r.snapshot(), readRun(r.paths).run].map((x) => JSON.stringify(x));
      for (const x of [r, reference]) change(x);
      ok(reference.reviewed());
      const before = read();
      killedAfter(t, r, name, "--reviewed");
      assert.deepEqual(read().map((x, i) => x !== before[i]), STOPS.map((_, i) => i <= n), "baseline, then the stored copy, then run.json");

      if (n < 2) {
        assert.ok(r.run().proposal, "the proposal stays until the last write");
        r.resume(); // a new session, as after a real crash
        ok(r.reviewed());
      } else r.reviewed();
      assert.deepEqual(settledState(r), settledState(reference));
      assert.equal(r.baseline().amendments.length, 1);
      await startNext(r);
    });
  }

  test("AC-3, AC-4 (TC-09): after the write of the stored copy, the verdict and the files still count", (t) => {
    const r = setup(t, "closable");
    change(r);
    killedAfter(t, r, "plan.snapshot.json", "--reviewed");
    r.verdict("Verdict: FAIL\n");
    assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "NOT_PASS");
    r.verdict();
    r.append(r.planMd, "less\n");
    assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "STALE");
  });

  test("AC-9 (TC-13): accepted amendment, real close, the next plan starts", async (t) => {
    const r = setup(t, "closable");
    change(r);
    ok(r.reviewed());
    seedClosable(r.root, r.token);
    ok(r.cli("close"));
    await nextStarts(r);
  });

  test("AC-9: an amendment that a human confirms updates the baseline too, and is not called reviewed", async (t) => {
    const r = setup(t);
    r.editPlan((p) => void (p.acs[1].ears = "WHEN stopped THE SYSTEM SHALL keep 9 entries."));
    const { exitCode, result } = await r.human(["--reason", "the user agreed"]);
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.deepEqual(r.baseline().amendments, [{ planId: PLAN, newFp: planFpOf(r), reason: "the user agreed" }]);
    assert.deepEqual(changesOf(r), []);
    const last = r.run().amendments.at(-1);
    assert.deepEqual([last.human, last.reviewed ?? false], [true, false]);
  });

  test("AC-3: reviews of the first text do not count again when a second amendment brings it back", (t) => {
    const r = setup(t, "closable");
    seedClosable(r.root, r.token);
    const control = path.join(makeTempDir(t), "control");
    fs.cpSync(r.root, control, { recursive: true });
    assert.equal(runSwarmCli(["close", "--token", r.token, "--json"], { cwd: control }).status, 0, "without an amendment it can be closed");

    const first = r.read(r.planMd);
    const amendTo = (text) => {
      r.write(r.planMd, text);
      ok(r.propose(bareReviewer(r.run().tasks.map((x) => x.model))));
      r.verdict();
      ok(r.reviewed());
    };
    amendTo(`${first}\nmore\n`);
    amendTo(first);
    ok(runSwarmCli(["verify", "--token", r.token, "--json"], { cwd: r.root, env: { NODE_TEST_CONTEXT: undefined } }));
    const close = r.cli("close");
    assert.equal(close.status, 2, close.stdout);
    assert.match(close.stdout, /E_REVIEW_INVALID/);
  });
});

/**
 * Runs `plan amend <args>` and ends the process, without any cleanup, right after it wrote the file `name`.
 * The fs functions are wrapped before the CLI loads, so it does not matter how the file is written.
 */
function killedAfter(t, r, name, ...args) {
  const preload = path.join(makeTempDir(t), "kill.mjs");
  fs.writeFileSync(
    preload,
    `import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const NAME = ${JSON.stringify(name)};
const open = new Map();
const is = (f) => typeof f === "string" && path.basename(f) === NAME;
const wrap = (fn, hit) => {
  const real = fs[fn];
  fs[fn] = (...a) => {
    const res = real(...a);
    if (hit(a, res)) process.reallyExit(99);
    return res;
  };
};
wrap("openSync", ([f, flags], fd) => (is(f) && /[wax+]/.test(String(flags ?? "r")) && open.set(fd, f), false));
wrap("closeSync", ([fd]) => open.delete(fd));
wrap("renameSync", ([, to]) => is(to));
wrap("linkSync", ([, to]) => is(to));
wrap("copyFileSync", ([, to]) => is(to));
wrap("writeFileSync", ([f]) => is(f));
syncBuiltinESMExports();
`
  );
  const res = runSwarmCli(["plan", "amend", ...args, "--token", r.token, "--json"], { cwd: r.root, env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } });
  assert.equal(res.status, 99, `not stopped at ${name}: ${res.stdout || res.stderr}`);
}

describe("AC-4: a verdict that does not count", () => {
  const rows = {
    FAIL: [(r) => r.verdict(PASS.replace("PASS", "FAIL")), "NOT_PASS"],
    INCONCLUSIVE: [(r) => r.verdict(PASS.replace("PASS", "INCONCLUSIVE")), "NOT_PASS"],
    "an empty file": [(r) => r.verdict(""), "MISSING"],
    "no file": [(r) => fs.rmSync(r.amendMd), "MISSING"],
    "notes without a verdict line": [(r) => r.verdict("I think Verdict: PASS\nverdict: pass\n"), "MISSING"],
    "PASS without evidence": [(r) => r.verdict("Verdict: PASS\n"), "MISSING_EVIDENCE"],
    "PASS with the empty template": [(r) => r.verdict("Verdict: PASS\nEvidence:\n- <file:line>\n"), "MISSING_EVIDENCE"],
    "plan.md edited after PASS": [(r) => (r.verdict(), r.append(PLAN_MD, "x")), "STALE"],
    "plan.json edited after PASS": [(r) => (r.verdict(), r.editPlan((p) => void (p.title = "Other"))), "STALE"],
    "a contract edited after PASS": [(r) => (r.verdict(), r.append("own.md", "x")), "STALE"],
    "plan.json broken after PASS": [(r) => (r.verdict(), r.write(PLAN_JSON, "{")), "STALE"],
    "a contract deleted after PASS": [(r) => (r.verdict(), fs.rmSync(r.file("own.md"))), "STALE"],
    "PASS written after an edit that was not proposed": [(r) => (r.append(PLAN_MD, "x"), r.verdict()), "STALE"],
    "the old files again": [(r) => (r.verdict(), Object.entries(r.original).forEach(([f, text]) => r.write(f, text))), "STALE"]
  };
  for (const [name, [act, reason]] of Object.entries(rows)) {
    test(`AC-4 (TC-06): ${name} -> ${reason}`, (t) => {
      const r = setup(t);
      r.original = Object.fromEntries([PLAN_JSON, PLAN_MD].map((f) => [f, r.read(f)]));
      r.widen();
      ok(r.propose());
      act(r);
      assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, reason);
    });
  }

  test("AC-4: PASS without a proposal, and PASS for the proposal before", (t) => {
    const r = setup(t);
    r.widen();
    fs.mkdirSync(path.dirname(r.amendMd), { recursive: true });
    r.verdict();
    assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "MISSING");
    ok(r.propose());
    r.verdict();
    r.append(r.planMd, "less\n");
    ok(r.propose());
    assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "MISSING");
  });

  test("AC-2, AC-4: a proposal that is killed after it was stored leaves no old PASS for the new text", (t) => {
    const r = setup(t);
    r.widen();
    ok(r.propose());
    r.verdict();
    r.append(r.planMd, "less\n");
    killedAfter(t, r, "run.json", "--propose", "--reason", "x", "--model", REV_A);
    assert.equal(r.run().proposal.newFp, planFpOf(r));
    assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "MISSING");
    assert.ok(fs.readFileSync(r.diffMd, "utf8").includes("less"), "the reviewer reads the new text");
  });
});

describe("AC-5: plan amend --discard", () => {
  const FILES = [PLAN_JSON, PLAN_MD, "own.md"];
  const texts = (r) => Object.fromEntries(FILES.map((f) => [f, r.read(f)]));
  const saved = (r, n) => lf(fs.readFileSync(r.current(`reviews/amend.dropped-${n}.md`), "utf8"));

  test("AC-5 (TC-07): the files get the bytes of the stored copy, and the dropped text is kept", (t) => {
    const r = setup(t);
    const before = texts(r);
    assert.ok(before["own.md"].includes("\r\n") && before[PLAN_MD].includes("\r\n"));
    const [snapshot, baseline, run] = [r.snapshot(), r.baseline(), r.run()];
    r.widen();
    r.write("own.md", "# Own\n\nlimit 9\n");
    const dropped = texts(r);
    ok(r.propose());
    r.verdict("Verdict: FAIL\n");
    const res = ok(r.discard());
    assert.deepEqual(Object.keys(res).sort(), ["discarded", "ok", "saved"]);
    assert.deepEqual([...res.discarded].sort(), [...FILES].sort());
    assert.equal(path.resolve(r.root, res.saved), r.current("reviews/amend.dropped-1.md"));
    assert.deepEqual(texts(r), before);
    for (const f of FILES) {
      assert.ok(saved(r, 1).includes(f), f);
      assert.ok(saved(r, 1).includes(lf(dropped[f]).trimEnd()), `dropped text of ${f}`);
    }
    assert.deepEqual(without(r.run(), "rev"), { ...without(run, "rev"), proposals: 1 }, "the count stays");
    assert.equal(r.snapshot(), snapshot);
    assert.deepEqual(r.baseline(), baseline);
  });

  test("AC-5: without a proposal, with broken and deleted files", (t) => {
    const r = setup(t);
    const before = texts(r);
    r.write(PLAN_JSON, "{ broken");
    fs.rmSync(r.file(PLAN_MD));
    fs.rmSync(r.file("own.md"));
    r.append("plans/04-later/plan.md", "not of this plan\n");
    assert.deepEqual([...ok(r.discard()).discarded].sort(), [...FILES].sort());
    assert.deepEqual(texts(r), before);
    assert.ok(saved(r, 1).includes("{ broken"));
    assert.ok(r.read("plans/04-later/plan.md").endsWith("not of this plan\n"));
  });

  test("AC-5: nothing changed", (t) => {
    const r = setup(t);
    const { ok: _ok, ...none } = ok(r.discard());
    assert.deepEqual(none, { discarded: [], saved: null });
    const before = r.read(PLAN_MD);
    r.append(PLAN_MD, "x");
    ok(r.propose());
    r.write(PLAN_MD, before);
    assert.deepEqual(ok(r.discard()).discarded, []);
    assert.equal("proposal" in r.run(), false);
  });

  for (const [name, damage] of Object.entries({
    missing: () => null,
    "of another version": (s) => ({ ...s, planFp: FP }),
    "changed, with its old fingerprint": (s) => ({ ...s, planMd: "# Easier plan\n" })
  })) {
    test(`AC-5 (TC-07): a stored copy that is ${name} is not restored`, (t) => {
      const r = setup(t);
      r.widen();
      const file = r.current("plan.snapshot.json");
      const next = damage(JSON.parse(r.snapshot()));
      if (next) fs.writeFileSync(file, asText(next));
      else fs.rmSync(file);
      refused(r, r.discard, "E_AMEND_NEEDS_HUMAN");
    });
  }

  if (hasLinks) {
    for (const [where, outsideOf] of [["the repo", (t) => makeTempDir(t)], ["the spec folder, inside the repo", (_t, r) => path.join(r.root, "src")]]) {
      test(`AC-5, INV-03: a folder that became a link out of ${where} is not written through`, (t) => {
        const r = setup(t, "named");
        const outside = outsideOf(t, r);
        fs.writeFileSync(path.join(outside, "a.md"), "work of somebody else\n");
        const files = fs.readdirSync(outside).sort();
        r.append(PLAN_MD, "x"); // would be restored, so nothing at all may be written before the refusal
        fs.rmSync(r.file("part"), { recursive: true });
        fs.symlinkSync(outside, r.file("part"), "junction");
        const list = refused(r, r.discard, "E_AMEND_NEEDS_HUMAN").forbidden;
        assert.equal(list.length, 1, JSON.stringify(list));
        assert.ok(list[0].includes("part/a.md"), list[0]);
        assert.equal(fs.readFileSync(path.join(outside, "a.md"), "utf8"), "work of somebody else\n");
        assert.deepEqual(fs.readdirSync(outside).sort(), files);
      });
    }
  }

  test("AC-5 (TC-10): each discard has its own file, and takes the first free number", (t) => {
    const r = setup(t);
    const drop = (text) => {
      r.append(PLAN_MD, text);
      return ok(r.discard()).saved;
    };
    fs.mkdirSync(r.current("reviews"), { recursive: true });
    fs.writeFileSync(r.current("reviews/amend.dropped-2.md"), "keep me");
    assert.match(drop("first idea\n"), /amend\.dropped-1\.md$/);
    assert.match(drop("second idea\n"), /amend\.dropped-3\.md$/);
    assert.ok(saved(r, 1).includes("first idea"));
    assert.equal(saved(r, 2), "keep me");
    assert.ok(saved(r, 3).includes("second idea"));
  });

  test("AC-5: killed after the dropped text or after the first restored file, no text is lost and a repeat finishes", (t) => {
    for (const name of ["amend.dropped-1.md", "plan.json", "plan.md"]) {
      const r = setup(t);
      const before = texts(r);
      r.widen();
      const dropped = texts(r);
      ok(r.propose());
      killedAfter(t, r, name, "--discard");
      for (const f of [PLAN_JSON, PLAN_MD]) assert.ok(saved(r, 1).includes(lf(dropped[f]).trimEnd()), `${name}: ${f}`);
      ok(r.discard());
      assert.deepEqual(texts(r), before, name);
      assert.equal("proposal" in r.run(), false);
    }
  });

  test("AC-5: after a kill inside --reviewed, the baseline gets its entries back", (t) => {
    const r = setup(t);
    const { files } = r.baseline();
    r.widen();
    r.append("own.md", "more\n");
    ok(r.propose());
    r.verdict();
    killedAfter(t, r, "baseline.json", "--reviewed");
    assert.notDeepEqual(r.baseline().files, files);
    ok(r.discard());
    assert.deepEqual(r.baseline().files, files);
    assert.deepEqual(changesOf(r), []);
  });

  test("AC-5: the plain output names the files and the copy", (t) => {
    const r = setup(t);
    r.append(PLAN_MD, "x");
    const res = r.plain("plan", "amend", "--discard");
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.split("\n").includes(`discarded: ${PLAN_MD}`), res.stdout);
    assert.match(res.stdout, /^saved: .*amend\.dropped-1\.md$/m);
    const none = r.plain("plan", "amend", "--discard").stdout;
    assert.match(none, /^discarded: none$/m);
    assert.match(none, /^saved: none$/m);
  });
});

describe("AC-6: how many proposals a run has", () => {
  const counts = (r) => [r.run().proposals, r.run().proposalInterrupts ?? 0];
  const next = (r) => {
    r.append(r.planMd, "one more line\n");
    return r.propose();
  };
  const noNext = (r) => {
    r.append(r.planMd, "one line too many\n");
    return refused(r, () => r.propose(), "E_ATTEMPTS_EXHAUSTED");
  };

  test("AC-6 (TC-08): the fourth is refused, escalate allows one more, a discard gives none back", (t) => {
    const r = setup(t);
    for (const n of [1, 2, 3]) {
      ok(next(r));
      assert.deepEqual(counts(r), [n, 0]);
      if (n === 2) ok(r.discard());
    }
    assert.match(noNext(r).hint, /escalate --reason/);
    ok(r.cli("escalate", "--reason", "stuck"));
    ok(next(r));
    assert.deepEqual(counts(r), [4, 0]);
    noNext(r);
  });

  test("AC-6 (TC-08): an accepted amendment gives no proposal back, and the config sets the limit", (t) => {
    const r = setup(t);
    fs.writeFileSync(path.join(r.root, ".swarm", "config.json"), asText({ schema: "d3n-swarm/config@1", autonomy: "full", retries: { maxReviewStarts: 1 } }));
    ok(next(r));
    r.verdict();
    ok(r.reviewed());
    noNext(r);
  });

  test("AC-6 (TC-08): the same text after a resume without a verdict is free six times", (t) => {
    const r = setup(t);
    ok(next(r));
    for (let n = 1; n <= 6; n++) {
      r.resume();
      ok(r.propose());
      assert.deepEqual(counts(r), [1, n]);
    }
    r.resume();
    ok(r.propose());
    assert.deepEqual(counts(r), [2, 6]);
  });

  test("AC-6 (TC-08): an interrupted last proposal can be repeated at the limit", (t) => {
    const r = setup(t);
    for (let n = 0; n < 3; n++) ok(next(r));
    r.resume();
    ok(r.propose());
    assert.deepEqual(counts(r), [3, 1]);
    refused(r, () => r.propose(), "E_ATTEMPTS_EXHAUSTED");
  });

  const rows = {
    "no resume in between": () => {},
    "a verdict before the resume": (r) => (r.verdict("Verdict: INCONCLUSIVE\n"), r.resume()),
    "another text": (r) => (r.resume(), r.append(r.planMd, "x")),
    "a resume at the very time of the proposal": (r) => r.edit((run) => (run.owner.since = run.proposal.at))
  };
  for (const [name, act] of Object.entries(rows)) {
    test(`AC-6 (TC-08): it counts with ${name}`, (t) => {
      const r = setup(t);
      ok(next(r));
      act(r);
      ok(r.propose());
      assert.deepEqual(counts(r), [2, 0]);
    });
  }

  test("AC-6 (TC-08): nothing changed is E_USAGE", (t) => {
    const r = setup(t);
    assert.equal("arg" in refused(r, () => r.propose(), "E_USAGE", 64), false, "the flags are known");
  });
});

describe("AC-7: plan amend without a review", () => {
  const scope = (r) => r.editPlan((p) => void p.tasks[2].globs.push("lib/**"));
  const changes = {
    "a scope": scope,
    "one letter of plan.md": (r) => r.append(PLAN_MD, "x"),
    "a contract": (r) => r.append("own.md", "x")
  };
  for (const [name, change] of Object.entries(changes)) {
    test(`AC-7 (TC-11): with full, ${name} is refused with a token and accepted from a human`, async (t) => {
      const r = setup(t);
      change(r);
      const amend = ["plan", "amend", "--reason", "x"];
      assert.match(refused(r, () => r.cli(...amend), "E_AMEND_NEEDS_HUMAN").hint, /--propose/);
      assert.match(r.plain(...amend).stderr, /^E_AMEND_NEEDS_HUMAN \(R-006\): .*--propose/);

      const no = await r.human(["--reason", "x"], "no");
      assert.equal(no.result.code, "E_AMEND_NEEDS_HUMAN");
      const { exitCode, result } = await r.human(["--reason", "x"]);
      assert.equal(exitCode, 0, JSON.stringify(result));
      assert.equal(result.human, true);
      assert.equal(r.run().planFp, planFpOf(r));
    });
  }

  test("AC-7: with full and no changed text, a token still resets a task", (t) => {
    const r = setup(t);
    r.seedTask("t-a", { state: "blocked", attempts: 2 });
    assert.deepEqual(ok(r.cli("plan", "amend", "--reason", "again", "--reset-task", "t-a")).reset, ["t-a"]);
    r.seedTask("t-a", { state: "blocked", attempts: 2 });
    r.edit((run) => (run.tasks[0].history = []));
    scope(r);
    refused(r, () => r.cli("plan", "amend", "--reason", "again", "--reset-task", "t-a"), "E_AMEND_NEEDS_HUMAN");
  });

  test("AC-7, INV-01 (TC-11): with auto a changed scope is accepted as today, and no baseline appears", (t) => {
    const r = setup(t, "auto");
    r.widen();
    const oldFp = r.run().planFp;
    const planFp = planFpOf(r);
    assert.deepEqual(ok(r.cli("plan", "amend", "--reason", "x")), { ok: true, planFp, human: false, reset: [] });
    assert.deepEqual(without(r.run().amendments.at(-1), "at"), { oldFp, newFp: planFp, reason: "x", human: false });
    assert.equal(fs.existsSync(path.join(r.root, ".swarm", "auto")), false);
    r.editPlan((p) => void p.acs.pop());
    const details = refused(r, () => r.cli("plan", "amend", "--reason", "x"), "E_AMEND_NEEDS_HUMAN");
    assert.deepEqual(Object.keys(details).sort(), ["changes", "planId"]);
  });

  test("INV-01, NFR: with auto, plan amend and resume start no git process beyond those of 0.7.2", async (t) => {
    const r = setup(t, "auto");
    r.widen();
    const count = async (command, args) => {
      const calls = [];
      const spawn = (...a) => (calls.push(a[1]), spawnSync(...a));
      const { exitCode, result } = await command(args, { ...makeCmdCtx(r.root), spawn });
      assert.equal(exitCode, 0, JSON.stringify(result));
      return calls.length;
    };
    assert.equal(await count(amendCmd.amend, ["--reason", "x", "--token", r.token]), 1);
    assert.equal(await count(ownerCmd.resume, ["--as", "claude"]), 1);
  });
});

/** The verdict of the hook for one tool call; without a role it is the orchestrator. */
const judge = (r, tool_name, tool_input, role) =>
  decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: r.root, tool_name, tool_input, ...(role ? { agent_id: "a", agent_type: role } : {}) }), { env: { CLAUDE_PROJECT_DIR: r.root }, bundleRoot: REPO_ROOT }).verdict;
const write = (r, name, role) => judge(r, "Write", { file_path: r.current(`reviews/${name}`), content: PASS }, role);
const cat = (r, name, role) => judge(r, "Bash", { command: `cat .swarm/current/reviews/${name}` }, role);

describe("AC-7, AC-10: a human amends while a proposal is open", () => {
  /** An open proposal with a PASS, counted once and interrupted once. */
  function proposed(t) {
    const r = setup(t);
    const original = Object.fromEntries([PLAN_JSON, PLAN_MD].map((f) => [f, r.read(f)]));
    r.widen();
    ok(r.propose());
    r.resume();
    ok(r.propose());
    r.verdict();
    assert.deepEqual([r.run().proposals, r.run().proposalInterrupts], [1, 1]);
    assert.equal(write(r, "amend.md", "spec-reviewer"), "pass");
    return { r, original };
  }

  for (const [name, restore] of [["with the proposed text", false], ["with the approved text back in place", true]]) {
    test(`AC-7, AC-8, AC-10: a confirmed amendment removes the proposal and keeps its counts, ${name}`, async (t) => {
      const { r, original } = proposed(t);
      if (restore) for (const [f, text] of Object.entries(original)) r.write(f, text);
      const { exitCode, result } = await r.human(["--reason", "the user decided"]);
      assert.equal(exitCode, 0, JSON.stringify(result));
      assert.equal(result.human, true);

      const run = r.run();
      assert.equal("proposal" in run, false);
      assert.deepEqual([run.proposals, run.proposalInterrupts], [1, 1], "a human does not reset the limit of the run");
      assert.equal(write(r, "amend.md", "spec-reviewer"), "deny");
      assert.equal(r.resume().proposal, null);
      r.verdict();
      assert.equal(refused(r, r.reviewed, "E_REVIEW_INVALID").reason, "MISSING");
    });
  }

  test("AC-7: when the human declines, the proposal stays and can still be applied", async (t) => {
    const { r } = proposed(t);
    const before = r.state();
    const { exitCode, result } = await r.human(["--reason", "x"], "no");
    assert.deepEqual([exitCode, result.code], [2, "E_AMEND_NEEDS_HUMAN"]);
    assert.deepEqual(r.state(), before, "nothing may change");
    assert.equal(ok(r.reviewed()).reviewed, true);
  });
});

describe("AC-8: who writes reviews/amend.md", () => {
  const OTHERS = ["code-agent", "test-agent", "docs-agent", "quality-reviewer", "security-agent", "ui-agent", null];

  test("AC-8 (TC-12): only a spec-reviewer, and only while a proposal exists", (t) => {
    const r = setup(t);
    r.edit((run) => run.tasks.forEach((x) => Object.assign(x, { state: "running", model: "claude:light-a" })));
    assert.equal(write(r, "amend.md", "spec-reviewer"), "deny", "no proposal yet");
    r.widen();
    ok(r.propose());
    assert.equal(write(r, "amend.md", "spec-reviewer"), "pass");
    for (const role of OTHERS) assert.equal(write(r, "amend.md", role), "deny", role ?? "orchestrator");
    for (const name of ["amend.diff.md", "amend.dropped-1.md", "quality.md"]) assert.equal(write(r, name, "spec-reviewer"), "deny", name);
    assert.equal(write(r, "spec.md", "spec-reviewer"), "pass");
    r.verdict();
    ok(r.reviewed());
    assert.equal(write(r, "amend.md", "spec-reviewer"), "deny", "the proposal is applied");
  });

  test("AC-8: the spec-reviewer reads the texts, and the other review files stay closed", (t) => {
    const r = setup(t);
    r.widen();
    ok(r.propose());
    assert.equal(cat(r, "amend.diff.md", "spec-reviewer"), "pass");
    assert.equal(cat(r, "quality.md", "spec-reviewer"), "deny");
    assert.equal(cat(r, "amend.dropped-1.md", "spec-reviewer"), "deny");
    assert.equal(cat(r, "amend.diff.md", "quality-reviewer"), "deny");
  });
});

describe("AC-10: resume tells what became of the plan", () => {
  const show = (r) => {
    const res = runSwarmCli(["resume", "--as", "claude"], { cwd: r.root });
    assert.equal(res.status, 0, res.stderr);
    r.token = /^token: (.*)$/m.exec(res.stdout)[1];
    return /^proposal: .*\nplanChanged: .*$/m.exec(res.stdout)?.[0] ?? res.stdout;
  };
  const both = (r, proposal, planChanged, text) => {
    const res = r.resume();
    assert.deepEqual([res.proposal, res.planChanged], [proposal, planChanged]);
    assert.equal(show(r), text);
  };

  test("AC-10 (TC-14): no proposal, changed files only, a proposal without a verdict, each verdict, applied", (t) => {
    const r = setup(t);
    both(r, null, false, "proposal: none\nplanChanged: false");
    r.append("own.md", "more\n");
    both(r, null, true, "proposal: none\nplanChanged: true");
    ok(r.propose());
    both(r, { verdict: null }, true, "proposal: no verdict\nplanChanged: true");
    for (const verdict of ["FAIL", "INCONCLUSIVE", "PASS"]) {
      r.verdict(PASS.replace("PASS", verdict));
      both(r, { verdict }, true, `proposal: ${verdict}\nplanChanged: true`);
    }
    ok(r.reviewed());
    both(r, null, false, "proposal: none\nplanChanged: false");
  });

  test("AC-10: a deleted or broken plan file does not stop resume", (t) => {
    const r = setup(t);
    fs.rmSync(r.file(PLAN_MD));
    r.write(PLAN_JSON, "{");
    const res = r.resume();
    assert.deepEqual([res.proposal, res.planChanged], [null, true]);
  });

  test("AC-10: also when a human resumes a paused run, and with auto", async (t) => {
    const r = setup(t, "auto");
    r.append(PLAN_MD, "x");
    const human = () => makeCmdCtx(r.root, { io: makeMockIo([PLAN]) });
    assert.equal((await ownerCmd.pause([], human())).exitCode, 0);
    const { exitCode, result } = await ownerCmd.resume([], human());
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.deepEqual([result.proposal, result.planChanged], [null, true]);
  });
});
