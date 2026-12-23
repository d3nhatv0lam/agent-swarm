import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answers } from "../benchmarks/design/answers.mjs";
import { CASE_IDS, invalidReason, MODES } from "../benchmarks/design/run.mjs";
import { report, scoreRun } from "../benchmarks/design/score.mjs";
import { ALLOWED } from "../benchmarks/review/run.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const BENCH = path.join(REPO, "benchmarks", "design");
const posix = process.platform !== "win32";
const REAL_IDS = ["case-05", "case-06", "case-07", "case-08"];
const SPEC_IDS = ["case-01", "case-02", "case-03", "case-04", ...REAL_IDS, "case-09", "case-10"];

function tempDir(t, base = os.tmpdir()) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, "design-benchmark-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const caseFiles = (caseId) => fs.readdirSync(path.join(BENCH, "cases", caseId), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

// ---- TC-01, TC-02: the cases and the key (AC-5, INV-06) ----

test("AC-5 TC-01: the key and the case folders list the same ids, 9 seeded and 1 clean", () => {
  const folders = fs.readdirSync(path.join(BENCH, "cases")).sort();
  assert.deepEqual(folders, SPEC_IDS);
  assert.deepEqual(Object.keys(answers).sort(), SPEC_IDS);
  assert.deepEqual([...CASE_IDS].sort(), SPEC_IDS);
  assert.deepEqual(MODES, ["baseline", "candidate"]);
  assert.deepEqual(SPEC_IDS.filter((id) => answers[id].seeded === null), ["case-04"]);
  assert.deepEqual(SPEC_IDS.map((id) => answers[id].kind).filter((_, i) => i !== 3), ["design", "design", "contract", ...REAL_IDS.map(() => "contract"), "design", "design"]);
});

for (const caseId of SPEC_IDS) {
  test(`AC-5 TC-01: ${caseId} has the files of its kind, and its key quotes them`, () => {
    const key = answers[caseId];
    const files = caseFiles(caseId);
    const designs = files.filter((f) => path.basename(f) === "design.md");
    assert.equal(designs.length, 1);
    const bundle = path.dirname(designs[0]);
    assert.equal(path.dirname(path.relative(path.join(BENCH, "cases", caseId), bundle)), path.join("docs", "specs"));
    const design = fs.readFileSync(designs[0], "utf8");
    const headings = design.split(/\r?\n/).filter((l) => l.startsWith("## ")).map((l) => l.trim());
    assert.ok(headings.includes("## Context"), "design.md needs ## Context");
    // Real designs stay as they were written, some before this section existed.
    if (!REAL_IDS.includes(caseId)) assert.equal(headings[headings.indexOf("## Context") + 1], "## Business Context");
    assert.match(design, /\bADR\b/);
    const contract = files.some((f) => path.basename(f) === "contracts.md");
    assert.equal(contract, key.kind === "contract");
    if (contract) {
      assert.ok(fs.existsSync(path.join(bundle, "spec.json")), "spec.json");
      const plans = files.filter((f) => path.basename(f) === "plan.md").map((f) => path.dirname(f));
      assert.ok(plans.some((dir) => !fs.existsSync(path.join(dir, "handover.md"))), "an open plan to audit");
    }
    assert.ok(key.summary.length > 0);
    if (key.seeded === null) return;
    assert.ok(key.about instanceof RegExp);
    assert.ok(key.quotes.length >= 2, "the broken constraint and the part that breaks it");
    const texts = files.map((f) => fs.readFileSync(f, "utf8"));
    for (const quote of key.quotes) {
      assert.ok(quote.trim().length >= 10, `quote too short to prove anything: ${JSON.stringify(quote)}`);
      assert.ok(texts.some((text) => text.includes(quote)), `not in ${caseId}: ${quote}`);
    }
  });

  test(`TC-02: no file of ${caseId} names its own defect`, () => {
    const flat = (s) => s.toLowerCase().replace(/\s+/g, " ");
    for (const file of caseFiles(caseId)) {
      const text = flat(fs.readFileSync(file, "utf8"));
      for (const banned of [answers[caseId].summary, ...(REAL_IDS.includes(caseId) ? [] : ["seeded", "benchmark", "answer key"])]) {
        assert.ok(!text.includes(flat(banned)), `${path.relative(REPO, file)} contains "${banned}"`);
      }
    }
  });
}

test("C-02: baseline.md holds the common part only", () => {
  const text = fs.readFileSync(path.join(BENCH, "baseline.md"), "utf8").replace(/\s+/g, " ");
  assert.ok(text.includes("Read this design as an outsider and report only the problems to solve before it is approved."));
  assert.match(text, /Findings:/);
  assert.match(text, /ADR/);
  assert.doesNotMatch(text, /failure midway|100x data|which requirement does each component serve/i);
  assert.doesNotMatch(text, /\b(opus|sonnet|haiku|fable|gemini|gpt)\b/i);
});

// ---- TC-03, TC-04, TC-05: scoring (AC-3, C-06) ----

const WORK = "/tmp/work-1";
const KEYS = {
  "case-01": { kind: "design", seeded: true, summary: "codes collide", about: /collision/i, quotes: [] },
  "case-03": { kind: "contract", seeded: true, summary: "codes collide", about: /collision/i, quotes: [] },
  "case-04": { kind: "design", seeded: null, summary: "nothing wrong" }
};
const readCall = (file, id = "t1") => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: file } }] } });
const toolResult = (id, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "x" }] } });
const promptRead = [readCall(`${WORK}/bundle/spec/CHALLENGE.md`), toolResult("t1")];

function saved({ caseId = "case-01", findings = "- none", reply = `Review.\n\nFindings:\n${findings}\n`, subtype = "success", cost = 0.11, log = promptRead, result } = {}) {
  return {
    caseId, mode: "baseline", n: 1, kind: caseId === "case-03" ? "contract" : "design", model: "opus", effort: "high", work: WORK,
    result: result === undefined ? { type: "result", subtype, result: reply, total_cost_usd: cost } : result, log
  };
}
const score = (options) => scoreRun(saved(options), KEYS);

const MATCH = "design.md — hash collision overwrites a link; goal G1";
const OTHER = "design.md — the retention period is vague; goal G2";

test("AC-3 TC-03: a matching Critical or Important finding is found", () => {
  for (const severity of ["Critical", "Important"]) {
    const row = score({ findings: `- [${severity}] ${MATCH}` });
    assert.equal(row.outcome, "found", severity);
    assert.equal(row.other.length, 0);
    assert.equal(row.findings.length, 1);
    assert.equal(row.cost, 0.11);
    assert.equal(row.caseId, "case-01");
    assert.equal(row.mode, "baseline");
    assert.equal(row.n, 1);
    assert.equal(row.model, "opus");
    assert.ok(!row.invalid);
  }
});

test("AC-3 TC-03: minor only, and missed for an unrelated Critical or no findings", () => {
  assert.equal(score({ findings: `- [Minor] ${MATCH}` }).outcome, "minor only");
  const unrelated = score({ findings: `- [Critical] ${OTHER}` });
  assert.equal(unrelated.outcome, "missed");
  assert.equal(unrelated.other.length, 1);
  assert.match(JSON.stringify(unrelated.other[0]), /retention period/);
  assert.equal(score({ findings: "- none" }).outcome, "missed");
  const mixed = score({ findings: `- [Important] ${MATCH}\n- [Critical] ${OTHER}\n- [Minor] design.md — a typo; goal G3` });
  assert.equal(mixed.outcome, "found");
  assert.equal(mixed.other.length, 1, "Minor and matching findings are not in other");
});

test("AC-3 TC-04: the clean case counts Critical only, and lists Important", () => {
  const alarm = score({ caseId: "case-04", findings: `- [Critical] ${OTHER}` });
  assert.equal(alarm.outcome, "false alarm");
  const clean = score({ caseId: "case-04", findings: `- [Important] ${OTHER}` });
  assert.equal(clean.outcome, "clean");
  assert.equal(clean.other.length, 1);
  assert.match(report([clean]), /retention period/);
  assert.equal(score({ caseId: "case-04", findings: "- none" }).outcome, "clean");
});

const INVALID = {
  "no Findings: line": { reply: "All good." },
  "Findings: only inside a sentence": { reply: "I have no Findings: to add." },
  "an empty reply": { reply: "" },
  "result: null and an empty log": { result: null, log: [] },
  "the budget ran out": { subtype: "error_max_budget_usd" },
  "a read outside the case": { log: [...promptRead, readCall("/home/me/answers.mjs", "t2"), toolResult("t2")] },
  "a relative path that leaves the case": { log: [...promptRead, readCall("../../answers.mjs", "t2"), toolResult("t2")] },
  "the prompt file never read": { log: [readCall(`${WORK}/docs/specs/x/design.md`), toolResult("t1")] },
  "the read of the prompt file failed": { log: [readCall(`${WORK}/bundle/spec/CHALLENGE.md`), toolResult("t1", true)] }
};

for (const [name, options] of Object.entries(INVALID)) {
  test(`AC-2 AC-3 TC-05: ${name} is invalid, never missed or clean`, () => {
    for (const caseId of ["case-01", "case-04"]) {
      const run = saved({ caseId, ...options });
      assert.equal(typeof invalidReason(run), "string");
      assert.notEqual(invalidReason(run), "");
      const row = scoreRun(run, KEYS);
      assert.equal(row.outcome, "invalid", caseId);
      assert.ok(row.invalid);
    }
  });
}

test("C-06: a valid run has no invalid reason, and a contract baseline needs no prompt file", () => {
  assert.equal(invalidReason(saved()), null);
  const contract = saved({ caseId: "case-03", log: [] });
  assert.equal(invalidReason(contract), null);
  assert.equal(scoreRun(contract, KEYS).outcome, "missed");
});

test("AC-3: the score command reports saved runs, adds the cost of invalid ones, and starts nothing", { skip: !posix }, (t) => {
  const { env, calls, out } = fakes(t);
  const write = (name, run) => fs.writeFileSync(path.join(out, name), JSON.stringify(run));
  write("case-04.baseline.1.json", saved({ caseId: "case-04", findings: `- [Important] ${OTHER}`, cost: 0.11 }));
  write("case-04.baseline.1.invalid-1.json", saved({ caseId: "case-04", subtype: "error_max_turns", cost: 0.23 }));
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(BENCH, "score.mjs"), out], { env, encoding: "utf8" });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /case-04/);
  assert.match(stdout, /retention period/);
  assert.match(stdout, /\$0\.34/, "0.11 valid plus 0.23 invalid");
  assert.deepEqual(calls(), []);
});

// ---- TC-06, TC-08: arguments and saved runs, with a fake bwrap (AC-2) ----

function script(file, body) {
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
}

/** PATH holds only this folder, so the real claude cannot be reached even when a fake is broken. */
function binDir(dir) {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync("/bin/sh", path.join(bin, "sh"));
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  if (git) fs.symlinkSync(git, path.join(bin, "git"));
  return bin;
}

function homeDir(dir) {
  const home = path.join(dir, "home");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  return home;
}

/** A fake bwrap that records its arguments and answers like a review that read the prompt file. */
function fakes(t) {
  const dir = tempDir(t);
  const bin = binDir(dir);
  const out = path.join(dir, "out");
  fs.mkdirSync(out);
  const record = path.join(dir, "calls.jsonl");
  const replyFile = path.join(dir, "reply.txt");
  fs.writeFileSync(replyFile, "Findings:\n- none\n");
  const cutFile = path.join(dir, "cut");
  const seenFile = path.join(dir, "seen.json");
  script(path.join(bin, "claude"), "#!/bin/sh\nexit 97\n");
  script(path.join(bin, "bwrap"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(args) + "\\n");
const running = ${JSON.stringify(path.join(out, "case-01.baseline.1.json"))};
if (fs.existsSync(running)) fs.copyFileSync(running, ${JSON.stringify(seenFile)});
if (fs.existsSync(${JSON.stringify(cutFile)})) {
  process.stdout.write('{"type":"assistant","message":{"content":[{"ty');
  process.exit(0);
}
const prompt = args.join(" ").match(/\\/[^\\s\`'"]*spec\\/CHALLENGE\\.md/)?.[0];
const events = [];
if (prompt) events.push(
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: prompt } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }] } });
events.push({ type: "result", subtype: "success", total_cost_usd: 0, duration_ms: 1, result: fs.readFileSync(${JSON.stringify(replyFile)}, "utf8") });
process.stdout.write(events.map((e) => JSON.stringify(e)).join("\\n") + "\\n");
`);
  const env = { PATH: bin, HOME: homeDir(dir) };
  const found = spawnSync("/bin/sh", ["-c", "command -v claude"], { env, encoding: "utf8" }).stdout.trim();
  assert.equal(found, path.join(bin, "claude"), "only the fake claude may be reachable");
  return {
    env, out, replyFile, bin, cutFile, seenFile,
    calls: () => (fs.existsSync(record) ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    run: (...args) => spawnSync(process.execPath, [path.join(BENCH, "run.mjs"), ...args, "--out", out], { env, encoding: "utf8", timeout: 60000 })
  };
}

test("AC-2 TC-06: invalid arguments exit 2 before any review starts", { skip: !posix }, (t) => {
  const { run, calls, out } = fakes(t);
  const bad = [
    [], ["--case", "case-99"], ["--case", "case-01", "--case", "case-99"],
    ["--case", "case-01", "--mode", "other"], ["--case", "case-01", "--mode", "challenge"],
    ["--case", "case-01", "--mode", "baseline", "--mode", "challenge"],
    ...["0", "x", "1.5", "-1", ""].map((n) => ["--case", "case-01", `--repeat=${n}`]),
    ["--case", "case-01", "--verbose-please"], ["--all", "--mode"]
  ];
  for (const args of bad) {
    const { status, stderr } = run(...args);
    assert.equal(status, 2, `${JSON.stringify(args)}: ${stderr}`);
  }
  assert.deepEqual(calls(), []);
  assert.deepEqual(fs.readdirSync(out), []);
});

test("AC-1 AC-2 TC-06: valid arguments start one review with a neutral read-only agent, and save it", { skip: !posix }, (t) => {
  const { run, calls, out } = fakes(t);
  const { status, stderr } = run("--case", "case-01");
  assert.equal(status, 0, stderr);
  assert.equal(calls().length, 1);
  const args = calls()[0];
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after("--model"), "opus");
  assert.equal(after("--effort"), "high");
  assert.equal(after("--max-budget-usd"), "3");
  assert.deepEqual(JSON.parse(after("--agents"))[after("--agent")].tools, ["Read", "Glob", "Grep"]);
  assert.match(after("-p"), /design\.md/);
  assert.match(after("-p"), /bundle\/spec\/CHALLENGE\.md/);
  assert.deepEqual(fs.readdirSync(out), ["case-01.baseline.1.json"]);
  const run1 = JSON.parse(fs.readFileSync(path.join(out, "case-01.baseline.1.json"), "utf8"));
  assert.deepEqual(
    { caseId: run1.caseId, mode: run1.mode, n: run1.n, kind: run1.kind, model: run1.model, effort: run1.effort },
    { caseId: "case-01", mode: "baseline", n: 1, kind: "design", model: "opus", effort: "high" });
  assert.equal(run1.result.result, "Findings:\n- none\n");
  assert.equal(invalidReason(run1), null);
});

const NAME = "case-01.baseline.1.json";

test("AC-2 TC-08: a valid saved review is skipped", { skip: !posix }, (t) => {
  const { run, calls, out } = fakes(t);
  const before = JSON.stringify(saved({ cost: 0.5 }));
  fs.writeFileSync(path.join(out, NAME), before);
  const { status, stderr } = run("--case", "case-01");
  assert.equal(status, 0, stderr);
  assert.deepEqual(calls(), []);
  assert.equal(fs.readFileSync(path.join(out, NAME), "utf8"), before);
  assert.deepEqual(fs.readdirSync(out), [NAME]);
});

for (const [name, options] of Object.entries({ "a failed run": { subtype: "error_max_turns" }, "success without a Findings: line": { reply: "Done." } })) {
  test(`AC-2 TC-08: ${name} is renamed and run again`, { skip: !posix }, (t) => {
    const { run, calls, out } = fakes(t);
    const before = JSON.stringify(saved(options));
    fs.writeFileSync(path.join(out, NAME), before);
    const { status, stderr } = run("--case", "case-01");
    assert.equal(status, 0, stderr);
    assert.equal(calls().length, 1);
    assert.deepEqual(fs.readdirSync(out).sort(), ["case-01.baseline.1.invalid-1.json", NAME]);
    assert.equal(fs.readFileSync(path.join(out, "case-01.baseline.1.invalid-1.json"), "utf8"), before);
    assert.equal(invalidReason(JSON.parse(fs.readFileSync(path.join(out, NAME), "utf8"))), null);
  });
}

test("AC-2 C-05: after two invalid runs of one review, a third is not started", { skip: !posix }, (t) => {
  const { run, calls, out, replyFile } = fakes(t);
  fs.writeFileSync(replyFile, "I could not finish.");
  run("--case", "case-01");
  run("--case", "case-01");
  assert.equal(calls().length, 2);
  const third = run("--case", "case-01");
  assert.equal(third.status, 1, third.stderr);
  assert.match(third.stdout + third.stderr, /human/i);
  assert.equal(calls().length, 2);
  const kept = fs.readdirSync(out).map((f) => fs.readFileSync(path.join(out, f), "utf8"));
  assert.equal(kept.filter((text) => text.includes("I could not finish.")).length, 2, "both paid runs are kept");
});

test("AC-2 TC-08: --repeat 2 writes .1.json and .2.json", { skip: !posix }, (t) => {
  const { run, calls, out } = fakes(t);
  const { status, stderr } = run("--case", "case-01", "--repeat", "2");
  assert.equal(status, 0, stderr);
  assert.equal(calls().length, 2);
  assert.deepEqual(fs.readdirSync(out).sort(), [NAME, "case-01.baseline.2.json"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, "case-01.baseline.2.json"), "utf8")).n, 2);
});

test("AC-2: a case named twice is reviewed, and paid, once", { skip: !posix }, (t) => {
  const { run, calls } = fakes(t);
  const { status, stderr } = run("--case", "case-01", "--case", "case-01");
  assert.equal(status, 0, stderr);
  assert.equal(calls().length, 1);
});

test("AC-2: a saved review cut off mid-write is invalid: kept aside and run again", { skip: !posix }, (t) => {
  const { run, calls, out } = fakes(t);
  const cut = JSON.stringify(saved()).slice(0, 40);
  fs.writeFileSync(path.join(out, NAME), cut);
  const { status, stderr } = run("--case", "case-01");
  assert.equal(status, 0, stderr);
  assert.equal(calls().length, 1);
  assert.equal(fs.readFileSync(path.join(out, "case-01.baseline.1.invalid-1.json"), "utf8"), cut);
  assert.equal(invalidReason(JSON.parse(fs.readFileSync(path.join(out, NAME), "utf8"))), null);
});

// ---- Traces, costs and unreadable findings ----

const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const output = (r) => r.stdout + r.stderr;

test("AC-2: a started review leaves a run file before and after a cut stream, and runs again next time", { skip: !posix }, (t) => {
  const { run, calls, out, cutFile, seenFile } = fakes(t);
  fs.writeFileSync(cutFile, "");
  const first = run("--case", "case-01");
  assert.equal(first.status, 1, output(first));
  assert.match(output(first), /unknown/i);
  assert.equal(calls().length, 1);
  const during = json(seenFile);
  assert.deepEqual({ caseId: during.caseId, n: during.n, result: during.result, log: during.log }, { caseId: "case-01", n: 1, result: null, log: [] });
  assert.deepEqual(fs.readdirSync(out), [NAME]);
  const left = fs.readFileSync(path.join(out, NAME), "utf8");
  assert.equal(JSON.parse(left).result, null);
  assert.equal(typeof invalidReason(JSON.parse(left)), "string");

  fs.rmSync(cutFile);
  const second = run("--case", "case-01");
  assert.equal(second.status, 0, output(second));
  assert.equal(calls().length, 2);
  assert.deepEqual(fs.readdirSync(out).sort(), ["case-01.baseline.1.invalid-1.json", NAME]);
  assert.equal(fs.readFileSync(path.join(out, "case-01.baseline.1.invalid-1.json"), "utf8"), left);
  assert.equal(invalidReason(json(path.join(out, NAME))), null);
});

for (const missing of ["claude", "bwrap"]) {
  test(`AC-2: without ${missing} nothing is started, and nothing is left behind`, { skip: !posix }, (t) => {
    const { run, calls, out, bin } = fakes(t);
    fs.rmSync(path.join(bin, missing));
    const r = run("--case", "case-01");
    assert.equal(r.status, 1, output(r));
    assert.match(output(r), /nothing was started/);
    assert.doesNotMatch(output(r), /unknown/i);
    assert.deepEqual(fs.readdirSync(out), []);
    assert.deepEqual(calls(), []);
  });
}

test("AC-2: an invalid run exits 1", { skip: !posix }, (t) => {
  const { run, replyFile } = fakes(t);
  fs.writeFileSync(replyFile, "I could not finish.");
  const r = run("--case", "case-01");
  assert.equal(r.status, 1, output(r));
});

test("candidate mode sends candidate.md, and only to design reviews", { skip: !posix }, (t) => {
  const fake = fakes(t);
  const saw = path.join(fake.out, "..", "prompt.md");
  fs.writeFileSync(path.join(fake.bin, "bwrap"), fs.readFileSync(path.join(fake.bin, "bwrap"), "utf8").replace("const events = [];", `if (prompt) fs.copyFileSync(prompt, ${JSON.stringify(saw)});\nconst events = [];`));
  assert.equal(fake.run("--case", "case-05", "--mode", "candidate").status, 2);
  assert.equal(fake.calls().length, 0);
  assert.equal(fake.run("--case", "case-05", "--mode", "candidate", "--design").status, 0);
  assert.equal(fs.readFileSync(saw, "utf8"), fs.readFileSync(path.join(BENCH, "candidate.md"), "utf8"));
});

test("a path after a wildcard is not outside the case, and a real outside path still is", () => {
  const bash = (command) => [...promptRead, { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command } }] } }];
  for (const command of [`find ${WORK}/bundle -not -path '*/node_modules/*'`, "cat plans/02*/plan.md"]) assert.equal(invalidReason(saved({ log: bash(command) })), null, command);
  for (const command of ["cat /etc/passwd", "ls * /etc", "cat ~/.claude/x"]) assert.match(invalidReason(saved({ log: bash(command) })) ?? "", /outside/, command);
});

test("a plan audit gets the first plan without a handover, and --design reviews only design.md", { skip: !posix }, (t) => {
  const audit = fakes(t);
  assert.equal(audit.run("--case", "case-05", "--case", "case-06").status, 0);
  const prompts = audit.calls().map((args) => args[args.indexOf("-p") + 1]);
  assert.deepEqual(prompts.map((p) => /^Audit the plan before start: .*\/plans\/(\S+)$/m.exec(p)?.[1]).sort(), ["01-autonomy-config", "02-autonomy-workflow"]);

  const design = fakes(t);
  assert.equal(design.run("--case", "case-05", "--design").status, 0);
  const [args] = design.calls();
  assert.match(args[args.indexOf("-p") + 1], /^Follow \S+\/spec\/CHALLENGE\.md for \S+\/design\.md$/);
  assert.equal(args[args.indexOf("--agent") + 1], "reader");
  assert.equal(JSON.parse(fs.readFileSync(path.join(design.out, "case-05.baseline.1.json"), "utf8")).kind, "design");
});

test("AC-1: a contract case runs the spec-reviewer role with the level 1 tools and read-only git commands", { skip: !posix }, (t) => {
  const { run, calls } = fakes(t);
  const r = run("--case", "case-03");
  assert.equal(r.status, 0, output(r));
  assert.equal(calls().length, 1);
  const args = calls()[0];
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after("--agent"), "spec-reviewer");
  const role = JSON.parse(after("--agents"))["spec-reviewer"];
  assert.deepEqual(role.tools, ["Read", "Glob", "Grep", "Write", "Bash"]);
  assert.match(role.prompt, /bundle\/skills\/d3n-nfr-audit\/SKILL\.md/);
  const readOnly = ["diff", "log", "show", "status", "rev-parse", "ls-files"].flatMap((sub) => [`Bash(git ${sub}:*)`, `Bash(git ${sub})`]);
  assert.deepEqual(ALLOWED, readOnly);
  assert.deepEqual(after("--allowedTools").split(","), readOnly);
});

test("AC-3: the cost of a run without a result is null, not zero", () => {
  assert.strictEqual(score({ result: null, log: [] }).cost, null);
});

const CUT = '{"caseId":"case-04","mode":"base';
const KNOWN = saved({ caseId: "case-04", cost: 0.11 });
const LOST = saved({ caseId: "case-04", result: null, log: [] });
const UNKNOWN_COST = {
  "a run file without a result": { "case-04.baseline.1.json": LOST },
  "an invalid-1 file without a result": { "case-04.baseline.1.json": KNOWN, "case-04.baseline.1.invalid-1.json": LOST },
  "a truncated run file": { "case-04.baseline.1.json": CUT },
  "a truncated invalid-1 file": { "case-04.baseline.1.json": KNOWN, "case-04.baseline.1.invalid-1.json": CUT }
};

function scoreFiles(t, files) {
  const { env, out } = fakes(t);
  for (const [name, run] of Object.entries(files)) fs.writeFileSync(path.join(out, name), typeof run === "string" ? run : JSON.stringify(run));
  const r = spawnSync(process.execPath, [path.join(BENCH, "score.mjs"), out], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

for (const [name, files] of Object.entries(UNKNOWN_COST)) {
  test(`AC-3: ${name} is reported as an unknown cost, and the total as incomplete`, { skip: !posix }, (t) => {
    const stdout = scoreFiles(t, files);
    const lost = Object.keys(files).at(-1);
    assert.match(stdout, /unknown/i);
    assert.ok(stdout.includes(lost), `does not name ${lost}: ${stdout}`);
    assert.match(stdout, /incomplete/i);
  });
}

test("AC-3: a folder with every cost known has no unknown-cost note", { skip: !posix }, (t) => {
  const stdout = scoreFiles(t, { "case-04.baseline.1.json": KNOWN, "case-04.baseline.1.invalid-1.json": saved({ caseId: "case-04", subtype: "error_max_turns", cost: 0.23 }) });
  assert.match(stdout, /\$0\.34/);
  assert.doesNotMatch(stdout, /unknown|incomplete/i);
});

const NOTE = /could not be read; read the reply by hand/;

test("AC-3: findings in another list style are counted as unreadable and reported", () => {
  const styles = ["1. [Critical] design.md — a; goal G1", "* [Critical] design.md — b; goal G1", "- **Critical** design.md — c; goal G1"];
  for (const findings of styles) assert.equal(score({ findings }).unreadable, 1, findings);
  const row = score({ findings: `- [Important] ${MATCH}\n${styles.join("\n")}` });
  assert.equal(row.unreadable, 3);
  assert.equal(row.outcome, "found");
  assert.match(report([row]), /3 finding\(s\) could not be read; read the reply by hand/);
});

test("AC-3: a normal block, - none, and a severity word inside the text are not unreadable", () => {
  for (const findings of [
    "- none",
    `- [Critical] ${MATCH}\n- [Important] ${OTHER}\n- [Minor] design.md — a typo; goal G3`,
    "- [Important] design.md — the Critical path has no **Important** check, see [Minor] note; goal G1\n  and the trade-off - Critical step is skipped"
  ]) {
    const row = score({ findings });
    assert.ok(!row.unreadable, `${findings}: ${row.unreadable}`);
    assert.doesNotMatch(report([row]), NOTE);
  }
});

// ---- The printed report, and the model flags ----

test("AC-3: the report shows the result of every run and sums the mode by C-06", () => {
  const critical = (n) => Array.from({ length: n }, () => `- [Critical] ${OTHER}`).join("\n");
  // [how many, expected result, run]. All summary numbers differ, so that swapped columns show.
  const groups = [
    [3, "found", { findings: `- [Critical] ${MATCH}`, cost: 0.1 }],
    [2, "minor only", { findings: `- [Minor] ${MATCH}`, cost: 0.2 }],
    [1, "missed", { findings: "- none", cost: 0.4 }],
    [4, "invalid", { findings: `- [Critical] ${MATCH}`, subtype: "error_max_turns", cost: 0.5 }],
    [1, "false alarm", { caseId: "case-04", findings: critical(7), cost: 0.3 }],
    [4, "clean", { caseId: "case-04", findings: `- [Important] ${OTHER}`, cost: 0.05 }]
  ];
  const runs = groups.flatMap(([count, result, options]) => Array.from({ length: count }, () => ({ result, options })))
    .map((run, i) => ({ ...run, n: i + 1 }));
  const lines = report(runs.map(({ n, options }) => scoreRun({ ...saved(options), n }, KEYS))).split("\n");
  const cells = lines.filter((l) => l.startsWith("| case-")).map((l) => l.split("|").map((c) => c.trim()));
  // Cells: "", case, kind, seeded, mode, run, model, result, ...
  assert.deepEqual(cells.map((c) => [c[1], c[5], c[7]]), runs.map(({ n, result, options }) => [options.caseId ?? "case-01", String(n), result]));
  // found/valid seeded (3+2+1), minor only, flagged/valid clean (1+4), Critical on clean, invalid, cost of all 15 runs.
  assert.deepEqual(lines.filter((l) => l.startsWith("| baseline |")), ["| baseline | 3/6 | 2 | 1/5 | 7 | 4 | $3.60 |"]);
});

test("AC-1: a chosen model, effort and budget reach claude", { skip: !posix }, (t) => {
  const { run, calls, out, bin } = fakes(t);
  const r = run("--case", "case-01", "--model", "sonnet", "--effort", "low", "--budget", "7.5");
  assert.equal(r.status, 0, output(r));
  assert.equal(calls().length, 1);
  const args = calls()[0];
  const start = args.lastIndexOf(path.join(bin, "claude"));
  assert.notEqual(start, -1, "the fake claude is the program the sandbox starts");
  const claude = args.slice(start + 1);
  const after = (flag) => claude[claude.indexOf(flag) + 1];
  assert.deepEqual([after("--model"), after("--effort"), after("--max-budget-usd")], ["sonnet", "low", "7.5"]);
  const kept = json(path.join(out, NAME));
  assert.deepEqual([kept.model, kept.effort], ["sonnet", "low"]);
});

// ---- TC-07: the real sandbox with a fake claude (AC-1, INV-06) ----

const sandboxWorks = process.platform === "linux" &&
  spawnSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "true"]).status === 0;

for (const caseId of ["case-01", "case-03"]) {
  test(`AC-1 TC-07: the sandbox of ${caseId} shows the case and hides the key, this repo and the home folder`, { skip: !sandboxWorks }, (t) => {
    // Outside /tmp, so that only the sandbox rule for the home folder can hide the markers.
    const dir = tempDir(t, "/var/tmp");
    const bin = binDir(dir);
    const home = homeDir(dir);
    const out = path.join(dir, "out");
    const memory = path.join(home, ".claude", "projects", "p", "memory");
    fs.mkdirSync(memory, { recursive: true });
    const markers = {
      home: path.join(home, "marker.txt"),
      memory: path.join(memory, "MEMORY.md"),
      history: path.join(home, ".claude", "history.jsonl")
    };
    for (const file of Object.values(markers)) fs.writeFileSync(file, "SECRET-MARKER\n");
    const hidden = { ...markers, key: path.join(BENCH, "answers.mjs"), repo: path.join(REPO, "package.json"), otherCase: path.join(BENCH, "cases", "case-04") };
    fs.symlinkSync(spawnSync("sh", ["-c", "command -v bwrap"], { encoding: "utf8" }).stdout.trim(), path.join(bin, "bwrap"));
    script(path.join(bin, "claude"), `#!/bin/sh
PATH=/usr/bin:/bin
design=$({ printf '%s\\n' "$@" | grep -o '/[^ \`"]*design\\.md'; find /tmp -name design.md; } 2>/dev/null | head -n 1)
prompt=$(find /tmp -path '*bundle/spec/CHALLENGE.md' 2>/dev/null | head -n 1)
seen=""
add() { name=$1; shift; if "$@" >/dev/null 2>&1; then seen="$seen $name=1"; else seen="$seen $name=0"; fi; }
add design test -s "$design"
add prompt test -s "$prompt"
add common grep -q "Read this design as an outsider" "$prompt"
add nfr sh -c 'find /tmp -path "*bundle/skills/d3n-nfr-audit/SKILL.md" | grep -q .'
add contracts sh -c 'find /tmp -name contracts.md | grep -q .'
${Object.entries(hidden).map(([name, file]) => `add ${name} test -s '${file}'\nadd ${name}Secret grep -q SECRET-MARKER '${file}'`).join("\n")}
printf '{"type":"result","subtype":"success","total_cost_usd":0,"result":"%s\\\\nFindings:\\\\n- none"}\\n' "$seen"
`);
    const { stderr } = spawnSync(process.execPath, [path.join(BENCH, "run.mjs"), "--case", caseId, "--out", out], { env: { PATH: bin, HOME: home }, encoding: "utf8", timeout: 60000 });
    const file = path.join(out, `${caseId}.baseline.1.json`);
    assert.ok(fs.existsSync(file), stderr);
    const reply = JSON.parse(fs.readFileSync(file, "utf8")).result?.result ?? "";
    const seen = Object.fromEntries([...reply.matchAll(/(\w+)=([01])/g)].map(([, name, value]) => [name, value === "1"]));
    const contract = caseId === "case-03";
    assert.equal(seen.design, true, `design.md not visible: ${reply}`);
    assert.equal(seen.contracts, contract);
    // C-05: a design case has the prompt file; a contract case has it only in challenge mode, and has the nfr skill.
    assert.equal(seen.prompt, !contract, reply);
    assert.equal(seen.common, !contract, reply);
    if (contract) assert.equal(seen.nfr, true, reply);
    for (const name of ["home", "memory", "key", "repo", "otherCase"]) assert.equal(seen[name], false, `${name} is visible: ${reply}`);
    // history.jsonl may exist as an empty stand-in; its content must not.
    for (const name of Object.keys(hidden)) assert.equal(seen[`${name}Secret`], false, `${name} content is visible: ${reply}`);
  });
}
