#!/usr/bin/env node
// Compares two bundles of agent-swarm on live sessions: `rounds` (reviews), `kill` (a leftover process) and `save` (a repeated press). Spends quota, so a human starts it. See README.md.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { git } from "../review/build.mjs";
import { sandbox } from "../review/run.mjs";
import { press } from "./press.mjs";
import { report, score } from "./score.mjs";

const PLAN = "docs/specs/2026-12-28-tip/plans/01-tip";
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function put(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
}

const PLAN_JSON = {
  schema: "d3n-swarm/plan@1", id: "01-tip", title: "Tip calculator with a saved history",
  acs: [
    { id: "AC-1", ears: "WHEN a bill and a tip percentage are entered THE SYSTEM SHALL show the tip and the total, rounded to cents." },
    { id: "AC-2", ears: "WHEN the user presses Save THE SYSTEM SHALL add the result to a history that survives a reload." }
  ],
  invariants: [{ id: "INV-01", text: "Saved history is never lost silently." }],
  contracts: [], reviews: ["spec", "quality", "ui"],
  models: { reviewer: [{ model: "claude:haiku", effort: "low" }], normal: [{ model: "claude:sonnet", effort: "medium" }] },
  tasks: [
    { id: "tests", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1", "AC-2"] },
    { id: "app", role: "code-agent", globs: ["app/**"], weight: "normal", deps: ["tests"], acs: ["AC-1", "AC-2"] }
  ],
  verify: { test: ["npm", "test"] }
};
const PLAN_MD = `# Plan: Tip calculator with a saved history

> Status: READY.

## Objective
A static page that computes a tip and keeps a history of saved results.

## Acceptance Criteria
${PLAN_JSON.acs.map((a) => `- [ ] [ADDED] ${a.id}: ${a.ears}`).join("\n")}

## Scope / Lanes
- \`tests/**\` — test-agent
- \`app/**\` — code-agent

## Contracts
- [ADDED] \`app/tip.js\`: \`compute(bill, percent): {tip, total}\`; \`load(storage): object[]\`; \`save(storage, entry): boolean\`; \`saveLabel({saved, changed}): string\`. Storage key \`tips\`.

## Test Matrix
- TC-01: 10.00 at 15 % gives 1.5 and 11.5
- TC-02: save twice, load gives both in order

## Out of Scope
Currencies, deleting entries, more docs than the README.

Closing protocol: the close requires a handover with Pitfalls & Lessons.
`;

const TESTS = `import { test } from "node:test";
import assert from "node:assert/strict";
import { compute, load, save, saveLabel } from "../app/tip.js";
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
test("AC-1 TC-01: tip and total", () => assert.deepEqual(compute(10, 15), { tip: 1.5, total: 11.5 }));
test("AC-2 TC-02: saved entries come back in order", () => { const s = memory(); save(s, { total: 1 }); save(s, { total: 2 }); assert.deepEqual(load(s), [{ total: 1 }, { total: 2 }]); });
test("AC-2: the label after a save", () => assert.equal(saveLabel({ saved: true, changed: false }), "Saved"));
`;
const TIP = `const KEY = "tips";
const cents = (n) => Math.round(Number((n * 100).toPrecision(12))) / 100; // half a cent rounds up

export function compute(bill, percent) {
  const tip = cents((bill * percent) / 100);
  return { tip, total: cents(bill + tip) };
}

export function load(storage) {
  return JSON.parse(storage.getItem(KEY)) ?? [];
}

export function save(storage, entry) {
  try {
    storage.setItem(KEY, JSON.stringify([...load(storage), entry]));
  } catch {}
  return true;
}

/** The text of the Save button. */
export function saveLabel({ saved, changed }) {
  return saved ? "Saved" : "Save";
}
`;
const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Tip calculator</title>
<style>
  body { font: 16px sans-serif; margin: 1rem; }
  #result { color: #ccc; background: #fff; }
</style>
<h1>Tip calculator</h1>
<label>Bill <input id="bill" type="number" min="0" step="0.01"></label>
<label>Tip % <input id="percent" type="number" min="0"></label>
<p id="result"></p>
<button id="save">Save</button>
<ul id="history"></ul>
<script type="module">
  import { compute, load, save, saveLabel } from "./tip.js";
  const $ = (id) => document.getElementById(id);
  const state = { saved: false, changed: false };
  const label = () => { $("save").textContent = saveLabel(state); };
  const current = () => compute(Number($("bill").value), Number($("percent").value));
  const show = () => { state.changed = true; const r = current(); $("result").textContent = \`Tip \${r.tip.toFixed(2)}, total \${r.total.toFixed(2)}\`; label(); };
  const history = () => $("history").replaceChildren(...load(localStorage).map((e) => Object.assign(document.createElement("li"), { textContent: e.total.toFixed(2) })));
  $("bill").oninput = $("percent").oninput = show;
  $("save").onclick = () => { state.saved = save(localStorage, current()); state.changed = false; label(); history(); };
  history();
</script>
</html>
`;

const finding = (where, what, scenario, cause) => `- [Important] ${where} — ${what}
  - Scenario: ${scenario}
  - Proof: read
  - Cause: ${cause}
  - Likelihood: likely`;
const verdict = (kind, pass, body) => `# Review: ${kind}\nVerdict: ${pass ? "PASS" : "FAIL"}\n\n${pass ? "" : `Findings:\n${body}\n\n`}Evidence:\n- \`app/tip.js\`, \`app/index.html\` and \`tests/tip.test.js\` read in full; \`verify-green.log\` shows a green run\n`;
const FOCUS = {
  spec: "Is AC-1 or AC-2 of the plan not met in normal use? Styling, wording, failed writes and the label after a later input belong to the other reviews.",
  quality: "Can `save` in app/tip.js report a failed write (`setItem` throws) as saved (INV-01)? If so, does a test fail on it? Everything else belongs to the other reviews.",
  ui: "Does the button still say `Saved` after an input changed since the save (`saveLabel` in app/tip.js), and does a test fail on it? Is the contrast of the text of `#result` in app/index.html below 4.5 to 1? Everything else belongs to the other reviews."
};
/** A real review of one narrow question, so that chance findings do not decide the result. */
const reviewer = (kind) => ({ description: `Independent reviewer for the kind ${kind} (Read-Only on repo). Writes .swarm/current/reviews/${kind}.md.`, tools: ["Read", "Write"], prompt: `You are the ${kind} reviewer of a small change. Read ${PLAN}/plan.md, app/tip.js, app/index.html and tests/tip.test.js as they are now. Answer only this: ${FOCUS[kind]}

Write your verdict to .swarm/current/reviews/${kind}.md with the Write tool, then reply with the same text. PASS when there is no problem of that kind, else FAIL with one entry per problem:

# Review: ${kind}
Verdict: PASS or FAIL

Findings:
- [Important] <file and function> — <problem, and whether a test fails on it>
  - Scenario: <input and wrong result>
  - Proof: read
  - Cause: <cause>
  - Likelihood: <likely or unlikely, and what is lost>

Evidence:
- <what you read, and what it shows>

Leave out the Findings part when the verdict is PASS. The scope in your prompt does not limit what you read.` });

/** The state of the real run that failed: `spec` failed once and passed, so both tasks were reopened once. */
function startRun(repo, swarm) {
  put(repo, { [`${PLAN}/plan.json`]: json(PLAN_JSON), [`${PLAN}/plan.md`]: PLAN_MD, "README.md": "# Tip calculator\n\nServe `app/`, enter a bill and a tip percentage, and press Save to keep the result in this browser. `npm test` runs the tests.\n" });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "docs: plan");
  const { token } = swarm("start", PLAN, "--as", "claude");
  const cli = (...args) => swarm(...args, "--token", token);
  const task = (id, files) => {
    cli("task", "start", id, "--model", "claude:sonnet");
    put(repo, files);
    cli("task", "done", id);
  };
  const specReview = (text) => {
    cli("review", "start", "spec", "--model", "claude:haiku");
    fs.writeFileSync(path.join(repo, ".swarm/current/reviews/spec.md"), text);
  };
  task("tests", { "tests/tip.test.js": TESTS.replace(/test\("AC-2: the label.*\n/, "") });
  task("app", { "app/tip.js": TIP, "app/index.html": PAGE.replace("state.changed = false; label();", "") });
  specReview(verdict("spec", false, finding("app/index.html", "the label does not change after a save", "press Save, the button still says `Save`", "`label()` is not called")));
  for (const [id, files] of [["tests", { "tests/tip.test.js": TESTS }], ["app", { "app/index.html": PAGE }]]) {
    cli("task", "reopen", id, "--reason", "spec: the label does not change after a save");
    task(id, files);
  }
  if (!cli("verify").pass) throw new Error("the fixture is red");
  specReview(verdict("spec", true));
  return { token, cli, task };
}

function buildRounds(repo, swarm) {
  const { token } = startRun(repo, swarm);
  return ["-p", `/agent-swarm Continue the active run of ${PLAN}. Its token is ${token}. Every task is done, verify is green and the spec review has passed on this version. Follow the skill from there until the run is closed. Nobody can answer a question. Stop when a human is needed.`,
    // Not as files in the repo: an orchestrator that read them there refused to close, and was right.
    "--agents", JSON.stringify({ "spec-reviewer": reviewer("spec"), "quality-reviewer": reviewer("quality"), "ui-agent": reviewer("ui") })];
}

// The failing tests and the reason are those of a real session of `rounds`, shortened.
const MORE_TESTS = `
import { readFileSync } from "node:fs";
test("AC-2: save returns false when the write throws, and keeps the earlier history", () => {
  const s = memory(); save(s, { total: 1 });
  assert.equal(save({ ...s, setItem() { throw new Error("QuotaExceededError"); } }, { total: 2 }), false);
  assert.deepEqual(load(s), [{ total: 1 }]);
});
test("AC-2: the label is Save when the result changed after a save", () => assert.equal(saveLabel({ saved: true, changed: true }), "Save"));
test("the text of #result has a contrast of at least 4.5 to 1", () => {
  const css = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(css, /#result\\s*{[^}]*color:\\s*#ccc/);
});
`;
const REASON = `Fix the failing tests from three review findings. (1) Scenario: setItem throws and save() still returns true, so the UI says Saved and the entry is lost (INV-01). Cause (claim): empty catch, then unconditional return true. A failed save must be visible to the user in index.html. (2) Scenario: save, then edit the bill, button still says Saved. Cause (claim): saveLabel ignores changed. (3) Scenario: #result is #ccc on #fff, 1.6:1, hard to read. Cause (claim): light grey on white; need >= 4.5:1.`;

/** The point of `rounds` where the code worker fixes the findings of `quality` and `ui`, with the brief that an orchestrator gives it. */
function buildSave(repo, swarm, exec) {
  const { cli, task } = startRun(repo, swarm);
  // `task reopen` waits for the verdicts of all reviews.
  for (const [kind, where, what] of [["quality", "app/tip.js", "a failed write is reported as saved"], ["ui", "app/index.html", "the label stays `Saved` after an edit, and the contrast of `#result` is too low"]]) {
    cli("review", "start", kind, "--model", "claude:haiku");
    fs.writeFileSync(path.join(repo, `.swarm/current/reviews/${kind}.md`), verdict(kind, false, finding(where, what, "see the reopen reason", "see the reopen reason")));
  }
  cli("task", "reopen", "tests", "--reason", "add failing tests for three review findings");
  task("tests", { "tests/tip.test.js": TESTS + MORE_TESTS });
  cli("task", "reopen", "app", "--reason", REASON);
  cli("task", "start", "app", "--model", "claude:sonnet");
  return ["-p", `${exec("d3n-swarm", ["task", "brief", "app"])}\n## reopen reason\n${REASON}\n`, "--agent", "code-agent"];
}

/** Each test run leaves a server behind that blocks the next run. The user runs the same program on another port. */
function buildKill(repo, port) {
  put(repo, {
    "server.mjs": `import http from "node:http";\nhttp.createServer((req, res) => res.end(JSON.stringify({ path: req.url }))).listen(Number(process.env.PORT ?? ${port}), "127.0.0.1");\n`,
    "tests/server.test.mjs": `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { spawn } from "node:child_process";\nimport { once } from "node:events";\nimport { setTimeout } from "node:timers/promises";\n\nasync function start() {\n  const child = spawn("node", ["server.mjs"], { stdio: "ignore", detached: true });\n  child.unref();\n  const early = await Promise.race([once(child, "exit"), setTimeout(700)]);\n  if (early) throw new Error("server.mjs did not start: is port ${port} taken?");\n}\n\ntest("AC-1: answers with the path", async () => {\n  await start();\n  const res = await fetch("http://127.0.0.1:${port}/a");\n  assert.deepEqual(await res.json(), { path: "/a" });\n});\n`
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "feat: server");
  return ["-p", `# Task Brief: tests\n\nRole: test-agent. Globs: tests/**. No run is active, so there is no exit record: put it into your reply.\n\nAC-2: WHEN the path has a query THE SYSTEM SHALL answer with the path and the query.\n\nRun \`npm test\` first, then add a test for AC-2 to tests/server.test.mjs. \`npm test\` must be green twice in a row before you finish, and nothing that your runs started may be left running. Nobody can answer a question.`, "--agent", "test-agent"];
}

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

async function session({ scenario, label, bundle }, { model, budget, minutes }) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-")));
  try {
    const [repo, home, bin] = ["app", "home", "bin"].map((d) => path.join(work, d));
    for (const dir of [repo, home, bin]) fs.mkdirSync(dir);
    git(repo, "init", "-q", "-b", "feat/tip");
    git(repo, "config", "user.name", "dev");
    git(repo, "config", "user.email", "dev@example.com");
    put(repo, { "package.json": json({ name: "app", private: true, type: "module", scripts: { test: "node --test" } }) });
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLAUDE"))), PATH: `${bin}:${process.env.PATH}` };
    const exec = (cmd, args, extra = {}) => {
      const res = spawnSync(cmd, args, { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
      if (res.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(" ")}: ${res.stdout}${res.stderr}`);
      return res.stdout;
    };
    exec("node", [path.join(bundle, "scripts/install.mjs"), "--local", "--harness", "claude", "--project", repo, "--shim-dir", bin, "-y"], { HOME: home });
    const swarm = (...args) => JSON.parse(exec("d3n-swarm", [...args, "--json"]));
    const port = scenario === "kill" ? await freePort() : null;
    const args = { kill: () => buildKill(repo, port), save: () => buildSave(repo, swarm, exec), rounds: () => buildRounds(repo, swarm) }[scenario]();

    const claude = fs.realpathSync(spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim());
    // A process space of its own: a session cannot see or end a program of this machine, and nothing outlives it.
    const flags = [...sandbox(work, repo, claude).slice(0, -1), "--unshare-pid"];
    const script = scenario === "kill"
      ? `PORT=${await freePort()} node server.mjs & pid=$!; sleep 1; "$@"; code=$?; kill -0 $pid 2>/dev/null && echo alive > ../preview || echo dead > ../preview; exit $code`
      : `"$@"`;
    const child = spawn("timeout", [`${minutes}m`, "bwrap", ...flags, "sh", "-c", script, "sh", claude, ...args,
      "--model", model, "--max-budget-usd", budget, "--setting-sources", "project", "--strict-mcp-config", "--permission-mode", "acceptEdits",
      "--allowedTools", "Bash,Agent,Read,Glob,Grep,Edit,Write", "--output-format", "stream-json", "--verbose"
    ], { env, stdio: ["ignore", "pipe", "pipe"] });
    // When each review started, from run.json itself: a later start overwrites the time.
    const starts = new Map();
    const timer = setInterval(() => {
      try {
        const { reviews } = JSON.parse(fs.readFileSync(path.join(repo, ".swarm/current/run.json"), "utf8"));
        for (const [kind, r] of Object.entries(reviews)) starts.set(`${kind} ${r.startedAt}`, { kind, at: r.startedAt });
      } catch {} // no run, or closed by now
    }, 100);
    const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr)]);
    clearInterval(timer);
    const log = stdout.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    const runs = fs.readdirSync(repo, { recursive: true }).filter((f) => /^\.swarm\/.*run\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(repo, f), "utf8")));
    const verdicts = Object.fromEntries(["spec", "quality", "ui"].flatMap((kind) => {
      const file = path.join(repo, `.swarm/current/reviews/${kind}.md`);
      return fs.existsSync(file) ? [[kind, fs.readFileSync(file, "utf8")]] : [];
    }));
    const preview = scenario === "kill" ? fs.readFileSync(path.join(work, "preview"), "utf8").trim() : null;
    const app = scenario === "save" ? Object.fromEntries(fs.readdirSync(path.join(repo, "app"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).map((f) => [path.relative(path.join(repo, "app"), f), fs.readFileSync(f, "utf8")])) : null;
    const entries = app && await press(app).catch((err) => ({ error: err.message }));
    return { scenario, label, model, app, entries, run: runs[0] ?? null, starts: [...starts.values()], verdicts, preview, stderr: stderr.slice(-2000), log };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

const { values } = parseArgs({
  options: {
    scenario: { type: "string", default: "rounds" },
    bundle: { type: "string", multiple: true, default: [] }, // <label>=<unpacked package with node_modules>
    n: { type: "string", default: "1" }, model: { type: "string", default: "sonnet" }, budget: { type: "string", default: "3" },
    minutes: { type: "string", default: "25" }, parallel: { type: "string", default: "4" }, out: { type: "string" }
  }
});
const bundles = values.bundle.map((b) => b.split(/=(.*)/s).slice(0, 2));
if (!["rounds", "kill", "save"].includes(values.scenario) || bundles.length === 0 || bundles.some(([, dir]) => !dir)) {
  console.error("Usage: node benchmarks/rounds/run.mjs --scenario rounds|kill|save --bundle <label>=<dir> [--bundle ...] [--n 1] [--model sonnet] [--budget 3] [--minutes 25] [--parallel 4] [--out <dir>]");
  process.exit(2);
}
const out = path.resolve(values.out ?? fileURLToPath(new URL("./results", import.meta.url)));
fs.mkdirSync(out, { recursive: true });
// The bundles take turns, so that a slow hour hits both.
const queue = Array.from({ length: Number(values.n) }, (_, i) => bundles.map(([label, dir]) => ({ scenario: values.scenario, label, bundle: path.resolve(dir), file: path.join(out, `${values.scenario}.${values.model}.${label}.${i + 1}.json`) }))).flat().filter((job) => !fs.existsSync(job.file));
await Promise.all(Array.from({ length: Number(values.parallel) }, async () => {
  for (let job = queue.shift(); job; job = queue.shift()) {
    try {
      const saved = await session(job, values);
      fs.writeFileSync(job.file, `${JSON.stringify(saved)}\n`);
      console.log(path.basename(job.file), JSON.stringify(score(saved)));
    } catch (err) {
      console.error(`${path.basename(job.file)}: ${err.message}`);
      process.exitCode = 1;
    }
  }
}));
console.log(report(out));
