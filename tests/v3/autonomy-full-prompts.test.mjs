/**
 * The instructions for `autonomy: "full"` (docs/specs/2026-12-25-autonomy-full, plan 06). Oracles: the table "What replaces
 * each stop" in design.md, and C-02 to C-08 in contracts.md. A state and its next step must stand on ONE line of the file
 * (a table row or a bullet), because a sentence without its command leaves a session without a next step.
 * Since plan 07, one call of `d3n-swarm finish` does the final test, the push and the PR (C-10); finish-pr.test.mjs tests those.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import { REPO_ROOT, gitRun, makeCmdCtx, makeMockIo, makeTempDir, makeTestFirstRepo, loadModels, makePlanObject, runSwarmCli, seedRed } from "./helpers.mjs";

const GUIDE = path.join(REPO_ROOT, "spec", "AUTONOMY_FULL.md");
const PROMPTS = ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"];
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");
const guide = () => read("spec/AUTONOMY_FULL.md");

/** Index of the first line that matches every pattern. */
function lineWith(text, patterns) {
  const at = text.split("\n").findIndex((l) => patterns.every((p) => p.test(l)));
  assert.notEqual(at, -1, `no single line matches all of: ${patterns.join("  ")}`);
  return at;
}

// The exact commands of C-04 to C-08.
const ESCALATE = /`d3n-swarm escalate --reason <[^`]*> --token <[^`]*>`/;
const PARK = /`d3n-swarm park --reason <[^`]*> --token <[^`]*>`/;
const PARK_HUMAN = /`d3n-swarm park --reason <[^`]*> --needs-human --token <[^`]*>`/;
const PARK_AGAIN = /`d3n-swarm park --token <[^`]*>`/;
const PARK_DIR = /`d3n-swarm park <planDir> --reason <[^`]*>`/;
const HALT = /`d3n-swarm halt <specDir> --reason <[^`]*>`/;
const SETTLE = /`d3n-swarm settle <specDir>`/;
const RESUME = /`d3n-swarm resume --as <harness>( --json)?`/;
const PROPOSE = /`d3n-swarm plan amend --propose --reason <[^`]*> --model <[^`]*> (\[?--effort <[^`]*>\]? )?--token <[^`]*>`/;
const REVIEWED = /`d3n-swarm plan amend --reviewed --token <[^`]*>`/;
const DISCARD = /`d3n-swarm plan amend --discard --token <[^`]*>`/;
const FAIL_QUOTA = /`d3n-swarm task fail <id> --exit quota --token <[^`]*>`/;
const TASK_START = /`d3n-swarm task start <id> --model <[^`]*> (\[?--effort <[^`]*>\]? )?--token <[^`]*>`/;
const REVIEW_START = /`d3n-swarm review start <kind> --model <[^`]*> (\[?--effort <[^`]*>\]? )?--token <[^`]*>`/;
const OPEN = /`d3n-swarm spec worktree open <specDir> --group <g>`/;
const VERIFY_MERGE = /`d3n-swarm spec worktree verify-merge <specDir> --group <g> --apply`/;

const FINISH = /`d3n-swarm finish <specDir>( --json)?`/;

const step = (name, patterns) => test(name, () => void lineWith(guide(), patterns));

describe("AC-1 (TC-01): each row of 'What replaces each stop' has its situation and command", () => {
  step("a reached cap: escalate once, then park", [/`E_ATTEMPTS_EXHAUSTED`/, ESCALATE, /once/, /then/, PARK]);
  step("close keeps refusing: escalate, then park", [/`close`/, /refuse/, ESCALATE, PARK]);
  step("a forbidden amendment: park for a human", [/`E_AMEND_NEEDS_HUMAN`|forbidden/i, PARK_HUMAN]);
  step("a rejected amendment: park for a human", [/amendment|proposal/i, /reject|`FAIL`/, PARK_HUMAN]);
  step("test and plan contradict each other: park for a human", [/test/, /contradict/, PARK_HUMAN]);
  step("a review stays INCONCLUSIVE: one more reviewer, then park for a human", [/`INCONCLUSIVE`/, /(one more|another) reviewer/, REVIEW_START, /then/, PARK_HUMAN]);
  step("a denied action: another allowed way once, never around the rule, then park and name it", [/den(y|ies|ied)/i, /harness/, /allowed way/, /once/, /never [^|.;]*around/i, PARK_HUMAN, /nam(e|es|ing)\b[^|.;]*action/]);
  step("a READY plan that cannot start: park it without a run", [/`READY`/, /cannot start|refuse/, PARK_DIR]);
  step("E_MERGE_UNVERIFIED: verify-merge again once, then halt", [/`E_MERGE_UNVERIFIED`/, VERIFY_MERGE, /once/, /then/, HALT]);
  for (const [name, ...patterns] of [
    ["a group merge conflicts", /conflict/],
    ["settle refuses", /`(d3n-swarm )?settle[^`]*` (refuses|fails)/],
    ["run.json is corrupt", /`run\.json`|`E_STATE_CORRUPT`/, /corrupt/i],
    ["a group worktree is dirty without a run", /worktree/, /dirty/, /(no|without a) run/],
    ["plan branches exist without a worktree", /branch(es)?/, /(no|without a|without its|without their) worktree/],
    ["the merge policy of the group is manual", /`"?manual"?`/, /merge/]
  ]) step(`${name}: halt`, [...patterns, HALT]);

  step("parking needs stopped workers (C-07 refuses a running task)", [/`running`|running/, /stop/, /`(d3n-swarm )?task fail/, /park/]);
  step("a halted or changed spec: stop, and only a human approves", [/`E_SPEC_HALTED`/, /`E_BASELINE_CHANGED`/, /\bstop\b/i, /human/, /`d3n-swarm spec approve <specDir>`/]);
  step("the file wins over the stop rules of the prompts", [/stop rules/i, /\b(wins?|replaces?|instead of)\b/]);
  step("the model of dispatch reaches each worker and reviewer, or escalate brings no stronger one", [/worker/, /reviewer/, /subagent/, /`dispatch`/, /`(dispatch\.)?agentModel`/, /`model`/]);
  step("the file wins wherever it differs from the prompt, not only over stops", [/\bwins?\b/, /(wherever|whenever|everywhere|every|any|all)\b[^.|]*(differ|contradict|disagree|conflict|something else|otherwise)/i]);
  step("the group worktrees are kept; a human removes them", [/(\b(keep|never remove|do not (remove|clean))[^.|]*worktrees?|worktrees?[^.|]*\b(keep|kept|stay))\b/i, /human/]);
  step("the draft handover has no Outcome line, because close writes it", [/draft/, /handover/, /\b(not|no|never|without)\b[^.|]*Outcome:/i, /`(d3n-swarm )?close`/]);
  step("nobody answers: never ask or wait", [/^(?!#).*(never|do not|don't) (ask|wait)/i]);
});

describe("AC-2 (TC-02): a new session finds the next step for each point where the old one died", () => {
  step("settle comes first, in the primary checkout and in every worktree", [SETTLE, /first/i, /primary checkout/, /(every|each) [^.|]*worktree/]);
  test("settle stands before resume", () => {
    assert.ok(lineWith(guide(), [SETTLE]) < lineWith(guide(), [RESUME]));
  });
  step("settle returns active: resume there", [/`active`/, RESUME]);
  step("half-made merge, settle returns merging: verify-merge does the rest", [/`merging`/, VERIFY_MERGE]);

  step("during park: run it again with the token", [/`parking`/, PARK_AGAIN]);
  step("plan files changed without a proposal: discard", [/`planChanged`/, /(no|without a) proposal|`proposal`[^|]*none/, DISCARD]);
  step("proposal with PASS: apply it", [/`proposal`/, /`PASS`/, REVIEWED]);
  step("proposal with FAIL: discard it", [/`proposal`/, /`FAIL`/, DISCARD]);
  step("proposal without a verdict or INCONCLUSIVE: a new reviewer", [/`proposal`/, /no verdict|without a verdict/, /`INCONCLUSIVE`/, PROPOSE]);
  step("during a review: start it again", [/`reviews`/, REVIEW_START]);
  step("during a task: record it and start it again", [/`running`/, FAIL_QUOTA, TASK_START]);
  step("a PASS from before an accepted amendment does not count: all reviews again", [
    /none of (these|them)/i,
    /`PASS`[^.|]*amendment|amendment[^.|]*`PASS`/,
    /(not|no longer) (count|valid)|\b(void|invalid|stale|out of date|worthless)\b/,
    /\b(all|every|each)\b[^.|]*reviews?\b[^.|]*\b(again|anew)\b/
  ]);
  step("nothing was open: read the state and go on", [/none of (these|them)|nothing (is|was) open|all of (these|them) (are )?(none|empty)/i, /`d3n-swarm status( --json)?`/]);
  test("what blocks the other commands comes first: parking, then the plan files, then the tasks", () => {
    // C-07: while parking, everything but park is refused. R-032: a changed plan refuses `task start`.
    const at = [[/`parking`/, PARK_AGAIN], [/`planChanged`/, DISCARD], [/`running`/, FAIL_QUOTA]].map((p) => lineWith(guide(), p));
    assert.ok(at[0] < at[1] && at[1] < at[2], `lines ${at}`);
  });

  step("after close: settle replaces the commit step", [/after `close`/i, SETTLE, /(instead of|replaces)[^|]*(`git commit`|commit step|step 1)/]);
  step("after park: settle too", [/after[^|.]*`park`/i, SETTLE]);
  step("after settle: the next READY plan", [/`committed`|anything else|otherwise|after/i, /`d3n-swarm spec status <specDir>`/, /next `READY` plan/]);
  step("the end: closed, parked and blocked by a parked plan lead to finish", [/`CLOSED`/, /`PARKED`/, /`BLOCKED`/, /\bfinish\b/]);
  test("a finished group that is not merged goes to verify-merge before the end, also when all its members are parked", () => {
    // Section 5 has the merge too, but a session without a READY plan goes from section 1 straight to section 6.
    const ways = guide().split(/^## /m).filter((s) => /^[16]\. /.test(s)).join("\n");
    const sentence = (l) => l.split(/[.|](?=\s|$)/).some((x) => [/\bgroup/i, /parked/i, /unmerged|\bnot\b[^.|]*\bmerged/i].every((p) => p.test(x)));
    assert.ok(ways.split("\n").some((l) => sentence(l) && /verify-merge/.test(l)), "sections 1 and 6 do not name it");
  });
  step("half-open group: open again makes only what is missing", [OPEN, /missing/]);
  step("parked and blocked members are skipped, the others are merged", [/skip/, /parked/, /blocked/, VERIFY_MERGE]);
  step("the lessons of a group are already in the merge", [/verify-merge/, /lessons/, /already|do not|skip step 4/]);
  step("no closed plan: no push and no PR", [/\b(no|none)\b[^.|]*`CLOSED`[^.|]*(push nothing|(do not|never|no) push)[^.|]*(no PR|not[^.|]* PR)/i]);
  step("a branch of parked work is never pushed", [/\b(never|do not)\b[^.|]*\bpush\b[^.|]*`swarm-parked\/[^`]*`/i]);
});

describe("07 AC-3, AC-10: at the end, one call of finish does the final test, the push and the draft PR", () => {
  const end = () => guide().split(/^## /m).find((s) => /^6\. /.test(s)) ?? "";
  const inEnd = (name, patterns) => test(name, () => void lineWith(end(), patterns));
  inEnd("AC-3: the command, and that an agent gets a draft PR", [FINISH, /draft PR/]);
  step("AC-10: a merge and a release belong to a human or the watcher", [/\bmerges?\b/, /\breleases?\b/, /\bhuman\b/, /\bwatcher\b/, /\bfinish\b/]);
  inEnd("AC-2: finish refuses: report the reason and stop", [/\bfinish\b/, /\b(refuses?|fails?)\b/, /\breport\b/, /\breason\b/, /\bstop\b/i]);
  inEnd("AC-3: never push or open a PR by hand instead", [/\b(never|do not)\b[^.|]*\bpush\b[^.|]*\bPR\b[^.|]*(by hand|yourself|instead)/i]);
  step("AC-10: never answer the confirmation of finish", [/\bfinish\b/, /\b(never|do not)\b[^.|]*\b(answer|type)\b[^.|]*\b(confirmation|question)\b/i]);
  test("AC-3: the steps that finish replaces are gone", () => {
    assert.doesNotMatch(end(), /steps? (5|6)\b[^.]*After Close|steps 6 to 9/);
    for (const l of end().split("\n").filter((x) => /`(gh pr (create|edit|list|comment)|git push)/.test(x))) assert.match(l, /\b(never|do not)\b/i, l);
  });
  test("AC-3, AC-10: a refused finish does not end in a halt or a question", () => {
    // C-10: a refusal keeps the commits on the local branch, and the next call goes on from there.
    for (const s of end().split(/(?<=\.)\s|\n/)) if (/\bfinish\b/.test(s) && /\b(halt|ask)\b/i.test(s)) assert.match(s, /\b(never|not)\b/i, s);
  });
});

describe("AC-3 (TC-03): an interrupted task", () => {
  step("the new worker hears that the files are unfinished and checks them first", [/worker/, /cut off|interrupted/, /unfinished/, /(read|check)[^|]*first|first[^|]*(read|check)/]);
  step("that text stands in the row of running itself, or a session drops it", [/^\| `running`/, FAIL_QUOTA, /interrupted|cut off/, /unfinished/, /\b(read|check)\b[^.|]*\bfirst\b|\bfirst,? (read|check)\b/i]);
  step("also in every worktree with an active run", [/(every|each) worktree/, /`active`|active run/]);
});

/** C-04 to C-08. `need`: what a whole command (`d3n-swarm …`) must hold. A shorter mention may only not invent a flag. */
const SYNTAX = {
  escalate: { need: [/--reason/, /--token/], flags: ["--reason", "--token"] },
  halt: { need: [/<specDir>/, /--reason/], flags: ["--reason"] },
  settle: { need: [/<specDir>/], flags: ["--message"] },
  park: { need: [/<planDir> --reason|--token/], flags: ["--reason", "--needs-human", "--token"] },
  resume: { need: [/--as/], flags: ["--as"] },
  "plan amend": { need: [/--propose|--reviewed|--discard|--reset-task/, /--token/], flags: ["--propose", "--reviewed", "--discard", "--reset-task", "--reason", "--model", "--effort", "--token"] },
  "task start": { need: [/<id>/, /--model/, /--token/], flags: ["--model", "--effort", "--token"] },
  "task fail": { need: [/<id>/, /--exit/, /--token/], flags: ["--exit", "--token"] },
  "review start": { need: [/--model/, /--token/], flags: ["--model", "--effort", "--full", "--token"] },
  finish: { need: [/<(specDir|planDir)>/], flags: [] },
  "spec approve": { need: [/<specDir>/], flags: ["--retry"] },
  "spec worktree": { need: [/ (open|list|verify-merge|clean) <specDir>/, /--group <g>/], flags: ["--group", "--apply", "--into"] }
};

test("AC-1: every command in the file has the syntax of the contracts", () => {
  const seen = new Set();
  for (const [, span] of guide().matchAll(/`([^`\n]+)`/g)) {
    const name = Object.keys(SYNTAX).find((n) => new RegExp(`^(d3n-swarm )?${n}( |$)`).test(span));
    if (!name) continue;
    const { need, flags } = SYNTAX[name];
    for (const flag of span.match(/--[a-z-]+/g) ?? []) assert.ok([...flags, "--json"].includes(flag), `${span}: ${flag}`);
    if (!span.startsWith("d3n-swarm ")) continue;
    seen.add(name);
    for (const p of need) assert.match(span, p, span);
  }
  assert.deepEqual([...seen].sort(), Object.keys(SYNTAX).sort());
});

test("C-04: --help lists spec approve with --retry, the way back for a parked plan", () => {
  const res = runSwarmCli(["--help"], { cwd: REPO_ROOT });
  assert.equal(res.status, 0, res.stderr);
  lineWith(res.stdout, [/^ +spec approve <spec-dir> \[--retry <plan-id>\]( |$)/]);
});

describe("project-init AC-9 (C-05): what the instructions say about generated files and a missing test command", () => {
  const skill = () => read("skills/d3n-plan-intake/SKILL.md");

  test("plan intake checks that git ignores what the tests generate", () => {
    assert.ok(skill().includes("Check that git ignores `node_modules` and everything else that the test command generates, such as `__pycache__/`, before `start`."));
  });
  test("section 4 of plan intake names the warning and both places for the command", () => {
    const section = skill().split(/^## /m).find((s) => /^4\. /.test(s)) ?? "";
    lineWith(section, [/`no-test-command`/, /`verify\.test` in `\.swarm\/config\.json` \(the user approves it\)/, /in `plan\.json` for one plan only/, /parallel group needs the config/, /`verify-merge` reads only that/, /may stay when an earlier plan creates `package\.json`/]);
  });
  test("one row of section 4 gives the way for generated files that git does not ignore", () => {
    const section = guide().split(/^## /m).find((s) => /^4\. /.test(s)) ?? "";
    const row = section.split("\n")[lineWith(section, [/^\|/, /`verify`/, /`close`/, /generate/, /`\.gitignore`/])];
    for (const part of [
      /refused/,
      /git does not ignore|not ignored/,
      /amendment \(section 3\)/,
      /one new task that owns only `\.gitignore`/,
      /adds the pattern/,
      /reject/,
      PARK_HUMAN,
      /`done` task/,
      /reopen/,
      /\b(never|do not)\b[^.|]*widen[^.|]*globs/i,
      /\b(never|do not)\b[^.|]*write[^.|]*exclude file/i
    ]) assert.match(row, part);
  });
});

test("project-init AC-9 (TC-16): a new task for .gitignore passes plan amend while the other tasks are done", (t) => {
  const plan = makePlanObject({ reviews: ["spec"] });
  const { repoRoot: root, planDir } = makeTestFirstRepo(t, { plan, config: { autonomy: "full" } });
  const ok = (...args) => {
    const res = runSwarmCli([...args, "--json"], { cwd: root });
    assert.equal(res.status, 0, res.stdout || res.stderr);
    return res.json;
  };
  const { token } = ok("start", "docs/specs/2026-12-20-demo/plans/01-demo", "--as", "claude");
  const { weights, reviewer } = loadModels(REPO_ROOT);
  seedRed(root, token);
  ok("task", "start", "t-1", "--model", weights.normal[0].model, "--token", token);
  fs.writeFileSync(path.join(root, "src", "app.js"), "export const version = 2;\n");
  ok("task", "done", "t-1", "--token", token);

  const planFile = path.join(planDir, "plan.json");
  const next = JSON.parse(fs.readFileSync(planFile, "utf8"));
  next.tasks.push({ id: "t-ignore", role: "code-agent", globs: [".gitignore"], weight: "normal", deps: [], acs: ["AC-1"] });
  fs.writeFileSync(planFile, `${JSON.stringify(next, null, 2)}\n`);
  fs.appendFileSync(path.join(planDir, "plan.md"), "\nScope: .gitignore, for generated files.\n");
  const builders = [weights.normal[0].model];
  const model = reviewer.find((e) => !builders.includes(e.model)).model;
  ok("plan", "amend", "--propose", "--reason", "generated files", "--model", model, "--token", token);
  fs.writeFileSync(path.join(root, ".swarm", "current", "reviews", "amend.md"), "Verdict: PASS\nEvidence:\n- plan.md:3 adds one task for .gitignore\n");
  ok("plan", "amend", "--reviewed", "--token", token);
  ok("task", "start", "t-ignore", "--model", weights.normal[0].model, "--token", token);
});

test("NFR: the file has at most 90 lines", () => {
  assert.ok(guide().trimEnd().split("\n").length <= 90);
});

test("AC-7: the skill still resumes an existing run instead of starting over", () => {
  lineWith(read("skills/agent-swarm/SKILL.md"), [/Run `d3n-swarm status --json`\. If a run already exists \(`ACTIVE` or `PAUSED`\), resume from its current state without re-running completed tasks\./]);
});

for (const file of PROMPTS) {
  describe(`AC-1 (TC-01): ${file} points to the file`, () => {
    const POINTER = /<bundle>\/spec\/AUTONOMY_FULL\.md/;
    test("before a run is started or resumed, and it wins over the stops", () => {
      const text = read(file);
      const at = lineWith(text, [POINTER, /`"full"`/, /\bread\b/i]);
      assert.ok(at < lineWith(text, [/d3n-swarm start <planDir> --as/]) || /AUTONOMY_FULL\.md.*d3n-swarm start <planDir>/.test(text.split("\n")[at]), "after start");
      if (file.endsWith("SKILL.md")) assert.ok(at <= lineWith(text, [/If a run already exists/]), "a new session resumes before it reads the file");
      lineWith(text, [/AUTONOMY_FULL\.md/, /\b(wins?|replaces?|instead of)\b/]);
    });
    test("names the field guide", () => void lineWith(read(file), [/`guide`/, /`(d3n-swarm )?start`|`(d3n-swarm )?resume`/]));
    test("in 'After Close', where the value full arrives", () => {
      const after = read(file).split(/^## 4\. After Close.*$/m)[1];
      lineWith(after, [/`"?full"?`/, /AUTONOMY_FULL\.md|`guide`/]);
    });
    test("the check of remote and gh holds for full too, because it also ends with a push", () => {
      lineWith(read(file), [/^\d\. Before the first plan/, /`"auto"` or `"full"`[^.]*`git remote`/]);
    });
    test("C-06: no new proposal while a reviewer still works on an older one", () => {
      lineWith(read(file), [/(never|do not) [^.]*`(d3n-swarm )?plan amend --propose`[^.]*reviewer[^.]*still/i]);
    });
  });
}

describe("AC-1 (TC-01): start and resume return the path of the file", () => {
  const cli = (cwd, args) => {
    const res = runSwarmCli(args, { cwd });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    return res;
  };
  const resume = (cwd, ...flags) => cli(cwd, ["resume", "--as", "claude", ...flags]);
  const lines = (res) => res.stdout.split("\n").filter((l) => l.startsWith("guide:"));
  const EXPECT = { full: [GUIDE, [`guide: ${GUIDE}`]], auto: [undefined, []], manual: [undefined, []], missing: [undefined, []] };

  for (const [value, [field, plain]] of Object.entries(EXPECT)) {
    const config = value === "missing" ? {} : { autonomy: value };
    test(`${value}: JSON`, (t) => {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config });
      assert.equal(cli(repoRoot, ["start", planRelDir, "--as", "claude", "--json"]).json.guide, field);
      const { json } = resume(repoRoot, "--json");
      assert.equal(json.guide, field);
      assert.equal("guide" in json, value === "full");
    });
    test(`${value}: plain output`, (t) => {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config });
      assert.deepEqual(lines(cli(repoRoot, ["start", planRelDir, "--as", "claude"])), plain);
      assert.deepEqual(lines(resume(repoRoot)), plain);
    });
  }

  test("the path leads to a file", () => assert.ok(fs.statSync(GUIDE).isFile()));

  test("full in a linked worktree, which has no config of its own", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    const linked = path.join(makeTempDir(t), "wt");
    gitRun(repoRoot, ["worktree", "add", "-b", "feat/linked", linked]);
    assert.equal(cli(linked, ["start", planRelDir, "--as", "claude", "--json"]).json.guide, GUIDE);
    assert.equal(resume(linked, "--json").json.guide, GUIDE);
  });

  test("an invalid config never counts as full", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    cli(repoRoot, ["start", planRelDir, "--as", "claude", "--json"]);
    const file = path.join(repoRoot, ".swarm", "config.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), retries: "many" }));
    assert.equal("guide" in resume(repoRoot, "--json").json, false);
  });

  test("full, when a human resumes a paused run", async (t) => {
    const { repoRoot, planRelDir, planId } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    cli(repoRoot, ["start", planRelDir, "--as", "claude", "--json"]);
    const human = () => makeCmdCtx(repoRoot, { io: makeMockIo([planId]) });
    assert.equal((await ownerCmd.pause([], human())).exitCode, 0);
    const { exitCode, result } = await ownerCmd.resume([], human());
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.equal(result.guide, GUIDE);
  });
});

describe("AC-4 (TC-04): the spec-reviewer judges a proposed amendment", () => {
  const INPUT = /`\.swarm\/current\/reviews\/amend\.diff\.md`/;
  const OUTPUT = /`\.swarm\/current\/reviews\/amend\.md`/;
  const text = () => read("agents/spec-reviewer.md");
  test("input and output file", () => {
    lineWith(text(), [INPUT, /\bread\b/i]);
    lineWith(text(), [OUTPUT, /\bwrite\b/i]);
  });
  test("one question only: is something required lowered or removed", () => {
    lineWith(text(), [/amendment|proposal/i, /\bonly\b/i, /required/, /lower(s|ed)?\b[^.]*\bremove[sd]?/]);
  });
  test("lowered or removed is a FAIL, and a PASS needs evidence", () => {
    lineWith(text(), [/lower|remove/, /`FAIL`/]);
    lineWith(text(), [/amend\.md|amendment/i, /`PASS`/, /`Evidence:`/]);
  });
  test("an added exemption lowers what was required, and is a FAIL", () => {
    const own = text().split(/^## /m).find((s) => /^Proposed Amendment/.test(s)) ?? "";
    lineWith(own, [/\badd(s|ed|ition)?\b/i, /exempt|exception/i, /overrid|overrul/i, /out of scope/i, /lower/i, /`FAIL`/]);
  });
  test("it stands before the scope and the checklist, which it replaces", () => {
    const at = lineWith(text(), [INPUT]);
    assert.ok(at < lineWith(text(), [/^- \*\*Full:\*\*/]) && at < lineWith(text(), [/^## Checklist/]));
    lineWith(text(), [/amendment|proposal|amend\.diff\.md/i, /(not|no|skip|instead of)[^.]*(checklist|scope)/i]);
  });
  test("every export carries both paths", (t) => {
    for (const [target, rel] of [["claude", ".claude/agents/spec-reviewer.md"], ["codex", ".codex/agents/spec_reviewer.toml"], ["generic", ".agent-swarm/roles/spec-reviewer.md"]]) {
      const outDir = makeTempDir(t);
      exportAdapters({ target, outDir });
      const out = fs.readFileSync(path.join(outDir, rel), "utf8");
      assert.match(out, INPUT, target);
      assert.match(out, OUTPUT, target);
    }
  });
});

describe("AC-5 (TC-05): the bans hold for every value of autonomy", () => {
  const rules = {
    "rules/AGENTS.md": () => read("rules/AGENTS.md"),
    "agents/orchestrator.md": () => read("agents/orchestrator.md"),
    "skills/agent-swarm/SKILL.md": () => read("skills/agent-swarm/SKILL.md"),
    "scripts/schemas/constitution.json": () => JSON.parse(read("scripts/schemas/constitution.json")).rules.map((r) => r.rule).join("\n"),
    "the exported AGENTS.md": (t) => {
      const outDir = makeTempDir(t);
      exportAdapters({ target: "generic", outDir });
      return fs.readFileSync(path.join(outDir, "AGENTS.md"), "utf8");
    },
    "spec/AUTONOMY_FULL.md": guide
  };
  for (const [name, get] of Object.entries(rules)) {
    test(`${name}: no commit during a run`, (t) => void lineWith(get(t), [/never[^.]*commit[^.]*during a run/i]));
    test(`${name}: no merge, release or deploy, and full opens none of them`, (t) => {
      const text = get(t);
      lineWith(text, [/never|without explicit human/i, /`gh pr merge`|\bmerge\b/, /release/, /publish/, /deploy/]);
      for (const s of text.split(/(?<=[.;|])\s|\n/)) {
        if (/\bfull\b/.test(s) && /gh pr merge|release|publish|deploy/.test(s)) assert.match(s, /\b(never|not|no)\b/i, s);
      }
    });
  }
  test("rules/AGENTS.md: law 4 and law 5 keep every banned command, the cap, and the short list of what is allowed after close", () => {
    const text = read("rules/AGENTS.md");
    lineWith(text, [/^4\. /, /Never run `git commit`, `git rebase`, `git reset --hard`, `git clean -f`, `git stash`, or `git restore` during a run, whatever `autonomy` says\./, /After 2 consecutive failed fix attempts on the same error, stop and escalate\./]);
    lineWith(text, [/^5\. /, /Never run `git push` \(to protected branches\), `gh pr merge`, `gh release create`, package\/image publish, or infrastructure deploy without explicit human confirmation\./, /allows? only commits, group merges through `verify-merge --apply`, the feature-branch push and one draft PR/]);
  });
  test("only a human runs spec approve: each line that names it says so", () => {
    const named = guide().split("\n").filter((l) => l.includes("spec approve"));
    assert.ok(named.length > 0);
    for (const l of named) assert.match(l, /human/, l);
  });
});
