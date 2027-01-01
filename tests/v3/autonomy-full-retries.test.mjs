/**
 * One escalation round and limits for retries (docs/specs/2026-12-25-autonomy-full, plan 02).
 * Every oracle comes from contracts.md, C-01, C-02 and C-05. `escalate` runs through the CLI only, so no export name is assumed.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as amendCmd from "../../scripts/lib/cmd/amend.mjs";
import { readRetryCaps } from "../../scripts/lib/cmd/common.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import * as reviewCmd from "../../scripts/lib/cmd/review.mjs";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import { REPO_ROOT, SWARM_CLI, makeCmdCtx, makeMockIo, makePlanObject, makeTestFirstRepo, runSwarmCli } from "./helpers.mjs";

const LIGHT = ["claude:light-a", "claude:light-b"];
const NORMAL = ["claude:normal-a"];
const HEAVY = ["claude:heavy-a", "claude:heavy-b", "claude:heavy-d", "agy:heavy-c"];
const REVIEWER = "claude:rev-a";
const entries = (names, effort) => names.map((model) => ({ model, effort }));
const MODELS = {
  light: entries(LIGHT, "low"),
  normal: entries(NORMAL, "medium"),
  heavy: entries(HEAVY, "high"),
  reviewer: entries([REVIEWER], "high")
};
const task = (id, role, globs, weight) => ({ id, role, globs, weight, deps: [], acs: ["AC-1"] });
const TASKS = [
  task("t-a", "test-agent", ["tests/a/**"], "light"),
  task("t-b", "test-agent", ["tests/b/**"], "light"),
  task("t-c", "code-agent", ["src/**"], "normal")
];
const OLD_HINT = "escalate to a human; a retry cap is reached";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const T = "2026-12-20T12:00:00.000Z";
const BEFORE = "2026-12-20T11:59:59.999Z";
const AFTER = "2026-12-20T12:00:00.001Z";
const FP = `sha256:${"0".repeat(64)}`;

const setConfig = (root, config) =>
  fs.writeFileSync(path.join(root, ".swarm", "config.json"), typeof config === "string" ? config : JSON.stringify({ schema: "d3n-swarm/config@1", ...config }));

/** A repo with an active run of three independent tasks. */
function setup(t, { autonomy = "full", config = {}, models = {}, tasks = TASKS } = {}) {
  const { repoRoot: root, planRelDir, planId } = makeTestFirstRepo(t, {
    plan: makePlanObject({ models: { ...MODELS, ...models }, tasks }),
    config: { ...(autonomy ? { autonomy } : {}), ...config }
  });
  const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: root });
  assert.equal(res.status, 0, res.stdout || res.stderr);
  const paths = resolveRun(root);
  const r = {
    root,
    planId,
    paths,
    token: res.json.token,
    run: () => readRun(paths).run,
    task: (id) => r.run().tasks.find((x) => x.id === id),
    bytes: () => fs.readFileSync(paths.runFile, "utf8"),
    /** Seeds a state through the validating writer. */
    edit(change) {
      const next = structuredClone(r.run());
      change(next);
      writeRun(paths, next, r.run().rev);
    },
    seedTask: (id, over) => r.edit((run) => Object.assign(run.tasks.find((x) => x.id === id), over)),
    plain: (...args) => runSwarmCli([...args, "--token", r.token], { cwd: root }),
    cli: (...args) => runSwarmCli([...args, "--token", r.token, "--json"], { cwd: root }),
    escalate: () => r.cli("escalate", "--reason", "stuck twice"),
    start: (id, model) => r.cli("task", "start", id, "--model", model),
    fail: (id, exit = "error") => r.cli("task", "fail", id, "--exit", exit),
    reopen: (id) => r.cli("task", "reopen", id),
    review: (kind = "spec") => r.cli("review", "start", kind, "--model", REVIEWER)
  };
  return r;
}

function ok(res) {
  assert.equal(res.status, 0, res.stdout || res.stderr);
  assert.equal(res.json.ok, true);
  return res.json;
}
function refused(res, code, status = 2) {
  assert.equal(res.json?.code, code, res.stdout || res.stderr);
  assert.equal(res.status, status);
  return res.json.details;
}
/** Runs `act`, expects the refusal, and checks that run.json kept every byte. */
function refusedUnchanged(r, act, code, status) {
  const before = r.bytes();
  const details = refused(act(), code, status);
  assert.equal(r.bytes(), before, "run.json must not change");
  return details;
}
const allDone = (r) => r.edit((run) => run.tasks.forEach((x) => Object.assign(x, { state: "done", files: {}, model: x.role === "code-agent" ? NORMAL[0] : LIGHT[0] })));
const blocked = { state: "blocked", attempts: 2, model: LIGHT[0] };
const failedHistory = (exit = "error", at = BEFORE) => [
  { at, event: "start", model: LIGHT[0] },
  { at, event: "fail", model: LIGHT[0], exit }
];

describe("AC-1: escalate gives one more round", () => {
  test("AC-1 (TC-01): readRetryCaps adds one to all four caps, also to configured ones", (t) => {
    const r = setup(t);
    const caps = (run) => readRetryCaps(r.paths, { bundleRoot: REPO_ROOT, fs, run });
    const escalated = { ...r.run(), escalated: { at: T, reason: "x" } };
    assert.deepEqual(caps(r.run()), { maxAttempts: 2, maxReopens: 2, maxReviewStarts: 3, maxQuotaRetries: 6 });
    assert.deepEqual(caps(escalated), { maxAttempts: 3, maxReopens: 3, maxReviewStarts: 4, maxQuotaRetries: 7 });
    setConfig(r.root, { autonomy: "full", retries: { maxAttempts: 1, maxReopens: 4, maxReviewStarts: 10, maxQuotaRetries: 20 } });
    assert.deepEqual(caps(escalated), { maxAttempts: 2, maxReopens: 5, maxReviewStarts: 11, maxQuotaRetries: 21 });
  });

  test("AC-1 (TC-02): every blocked task becomes failed, whatever blocked it; the others stay as they are", (t) => {
    const r = setup(t);
    r.seedTask("t-a", { ...blocked, history: failedHistory() });
    r.seedTask("t-b", { ...blocked, attempts: 0, quotaRetries: 6, history: failedHistory("quota") });
    r.seedTask("t-c", { state: "done", files: {}, model: NORMAL[0] });
    const before = r.run();
    const { unblocked, ...rest } = ok(r.escalate());
    assert.deepEqual(rest, { ok: true, escalated: true });
    assert.deepEqual([...unblocked].sort(), ["t-a", "t-b"]);

    const after = r.run();
    assert.deepEqual(Object.keys(after.escalated).sort(), ["at", "reason"]);
    assert.match(after.escalated.at, ISO);
    assert.equal(after.escalated.reason, "stuck twice");
    for (const id of ["t-a", "t-b"]) {
      const [was, is] = [before, after].map((run) => run.tasks.find((x) => x.id === id));
      assert.equal(is.state, "failed");
      assert.deepEqual([is.attempts, is.quotaRetries], [was.attempts, was.quotaRetries], "the counts stay, only the caps move");
      assert.deepEqual(is.history.slice(0, 2), was.history);
    }
    assert.deepEqual(after.tasks[2], before.tasks[2]);
  });

  test("AC-1 (TC-02): pending, running and failed tasks are not touched, and nothing blocked is fine", (t) => {
    const r = setup(t);
    r.seedTask("t-a", { state: "running", model: LIGHT[0] });
    r.seedTask("t-b", { state: "failed", attempts: 1, history: failedHistory() });
    const before = r.run().tasks;
    assert.deepEqual(ok(r.escalate()).unblocked, []);
    assert.deepEqual(r.run().tasks, before);
  });

  test("AC-1 (TC-02): 20 blocked tasks, the most a plan can have", (t) => {
    const ids = Array.from({ length: 20 }, (_, i) => `t-${String(i).padStart(2, "0")}`);
    const r = setup(t, { tasks: ids.map((id) => task(id, "test-agent", [`tests/${id}/**`], "light")) });
    r.edit((run) => run.tasks.forEach((x) => Object.assign(x, blocked)));
    assert.deepEqual([...ok(r.escalate()).unblocked].sort(), ids);
    assert.ok(r.run().tasks.every((x) => x.state === "failed"));
  });

  test("AC-1 (TC-01): attempts, 2 becomes 3", (t) => {
    const r = setup(t);
    const states = [];
    const attempt = (model) => {
      ok(r.start("t-a", model));
      const { state, attempts } = ok(r.fail("t-a"));
      states.push([state, attempts]);
    };
    attempt(LIGHT[0]);
    attempt(LIGHT[0]);
    refused(r.start("t-a", LIGHT[0]), "E_ATTEMPTS_EXHAUSTED");
    assert.deepEqual(ok(r.escalate()).unblocked, ["t-a"]);
    attempt(HEAVY[0]);
    assert.deepEqual(states, [["failed", 1], ["blocked", 2], ["blocked", 3]]);
    refusedUnchanged(r, () => r.start("t-a", HEAVY[0]), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-1 (TC-01): quota retries, 6 becomes 7", (t) => {
    const r = setup(t);
    r.seedTask("t-a", { state: "running", model: LIGHT[0], quotaRetries: 5 });
    assert.equal(ok(r.fail("t-a", "quota")).state, "blocked");
    ok(r.escalate());
    ok(r.start("t-a", LIGHT[0]));
    const last = ok(r.fail("t-a", "model-unavailable"));
    assert.deepEqual([last.state, last.quotaRetries], ["blocked", 7]);
    r.seedTask("t-b", { state: "running", model: LIGHT[0], quotaRetries: 5 });
    assert.equal(ok(r.fail("t-b", "quota")).state, "failed", "the sixth is below the new cap");
  });

  test("AC-1 (TC-01): reopens, 2 becomes 3", (t) => {
    const r = setup(t);
    const done = (reopens) => r.seedTask("t-a", { state: "done", files: {}, model: LIGHT[0], reopens });
    done(1);
    ok(r.reopen("t-a"));
    done(2);
    refusedUnchanged(r, () => r.reopen("t-a"), "E_ATTEMPTS_EXHAUSTED");
    ok(r.escalate());
    assert.equal(ok(r.reopen("t-a")).reopens, 3);
    done(3);
    refusedUnchanged(r, () => r.reopen("t-a"), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-1 (TC-01): review starts, 3 becomes 4", (t) => {
    const r = setup(t);
    allDone(r);
    for (const n of [1, 2, 3]) assert.equal(ok(r.review()).attempts, n);
    refusedUnchanged(r, () => r.review(), "E_ATTEMPTS_EXHAUSTED");
    ok(r.escalate());
    assert.equal(ok(r.review()).attempts, 4);
    refusedUnchanged(r, () => r.review(), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-1 (INV-06): the plain output names the unblocked tasks, and the help lists the command", (t) => {
    const r = setup(t);
    for (const id of ["t-a", "t-b"]) r.seedTask(id, blocked);
    const res = r.plain("escalate", "--reason", "stuck");
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^escalated: true$/m);
    assert.match(res.stdout, /^unblocked: t-a, t-b$/m);
    assert.match(runSwarmCli(["--help"], { cwd: r.root }).stdout, /^ +escalate --reason/m);
  });
});

describe("AC-2: escalate refuses", () => {
  test("AC-2 (TC-03): a second time, also when a task is blocked again", (t) => {
    const r = setup(t);
    ok(r.escalate());
    refusedUnchanged(r, r.escalate, "E_ATTEMPTS_EXHAUSTED");
    r.seedTask("t-a", { ...blocked, attempts: 3 });
    refusedUnchanged(r, r.escalate, "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-2 (TC-03): with any autonomy but full", (t) => {
    const r = setup(t);
    r.seedTask("t-a", blocked);
    for (const config of [{ autonomy: "auto" }, { autonomy: "manual" }, {}, { autonomy: "FULL" }, "{"]) {
      setConfig(r.root, config);
      refusedUnchanged(r, r.escalate, "E_HUMAN_REQUIRED");
    }
    setConfig(r.root, { autonomy: "full" });
    ok(r.escalate());
  });

  test("AC-2 (TC-03): wrong or missing token, paused run, bad usage, busy lock, no run", async (t) => {
    const r = setup(t);
    r.seedTask("t-a", blocked);
    const escalate = (...args) => runSwarmCli(["escalate", ...args, "--json"], { cwd: r.root });
    refusedUnchanged(r, () => escalate("--reason", "x", "--token", "0".repeat(64)), "E_NOT_OWNER");
    refusedUnchanged(r, () => escalate("--reason", "x"), "E_NOT_OWNER");
    refusedUnchanged(r, () => escalate("--token", r.token), "E_USAGE", 64);
    refusedUnchanged(r, () => escalate("--reason", "   ", "--token", r.token), "E_USAGE", 64);
    refusedUnchanged(r, () => escalate("extra", "--reason", "x", "--token", r.token), "E_USAGE", 64);

    fs.writeFileSync(r.paths.lockFile, JSON.stringify({ pid: process.pid, host: os.hostname(), token: "held", at: T }));
    refusedUnchanged(r, r.escalate, "E_LOCK_BUSY", 73);
    fs.unlinkSync(r.paths.lockFile);

    assert.equal((await ownerCmd.pause([], makeCmdCtx(r.root, { io: makeMockIo([r.planId]) }))).exitCode, 0);
    refusedUnchanged(r, r.escalate, "E_PAUSED");
    fs.rmSync(r.paths.currentDir, { recursive: true });
    refused(r.escalate(), "E_NO_RUN");
  });

  test("AC-2: of several at the same time, one wins", async (t) => {
    const r = setup(t);
    r.seedTask("t-a", blocked);
    const one = () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [SWARM_CLI, "escalate", "--reason", "x", "--token", r.token, "--json"], { cwd: r.root, stdio: ["ignore", "pipe", "inherit"] });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.on("error", reject);
        child.on("close", () => resolve(out));
      });
    const results = (await Promise.all([one(), one(), one(), one()])).map((out) => JSON.parse(out));
    assert.equal(results.filter((x) => x.ok).length, 1, JSON.stringify(results));
    for (const x of results.filter((y) => !y.ok)) assert.ok(["E_ATTEMPTS_EXHAUSTED", "E_STALE_REV", "E_LOCK_BUSY"].includes(x.code), x.code);
    assert.equal(r.task("t-a").state, "failed");
  });
});

describe("AC-3: which model list a task gets", () => {
  test("AC-3 (TC-04): a light task that failed gets the heavy list, its neighbour keeps the light one", (t) => {
    const r = setup(t);
    ok(r.start("t-a", LIGHT[0]));
    ok(r.fail("t-a"));
    ok(r.escalate());
    assert.deepEqual(refused(r.start("t-a", LIGHT[1]), "E_MODEL_NOT_ALLOWED").allowed, HEAVY);
    assert.deepEqual(refused(r.start("t-b", HEAVY[0]), "E_MODEL_NOT_ALLOWED").allowed, LIGHT);
    const a = ok(r.start("t-a", HEAVY[0]));
    assert.deepEqual([a.model, a.effort, a.dispatch.agentModel], [HEAVY[0], "high", "heavy-a"]);
    assert.equal(r.task("t-a").weight, "light", "the weight of the task itself stays");
    assert.equal(ok(r.start("t-b", LIGHT[0])).effort, "low");
  });

  test("AC-3 (TC-04): reopened after the escalation, with the real commands", (t) => {
    const r = setup(t);
    allDone(r);
    ok(r.reopen("t-a"));
    ok(r.escalate());
    ok(r.reopen("t-b"));
    ok(r.start("t-a", LIGHT[0]));
    ok(r.start("t-b", HEAVY[0]));
  });

  test("AC-3 (TC-04): each kind of history", async (t) => {
    const r = setup(t);
    const reopen = (at) => [{ at, event: "reopen" }];
    const rows = [
      ["error before the escalation", true, failedHistory("error", BEFORE), HEAVY],
      ["error after it", true, failedHistory("error", AFTER), HEAVY],
      ["an old error, then a quota failure", true, [...failedHistory("error"), ...failedHistory("quota")], HEAVY],
      ["only a quota failure", true, failedHistory("quota", AFTER), LIGHT],
      ["only model-unavailable", true, failedHistory("model-unavailable", AFTER), LIGHT],
      ["reopened before", true, reopen(BEFORE), LIGHT],
      ["reopened at the same moment", true, reopen(T), LIGHT],
      ["reopened after", true, reopen(AFTER), HEAVY],
      ["reopened before and after", true, [...reopen(BEFORE), ...reopen(AFTER)], HEAVY],
      ["started and done", true, [{ at: AFTER, event: "start", model: LIGHT[0] }, { at: AFTER, event: "done", model: LIGHT[0] }], LIGHT],
      ["no escalation: error and reopen", false, [...failedHistory(), ...reopen(AFTER)], LIGHT]
    ];
    for (const [name, escalated, history, allowed] of rows) {
      await t.test(name, () => {
        r.edit((run) => {
          delete run.escalated;
          if (escalated) run.escalated = { at: T, reason: "x" };
          Object.assign(run.tasks[0], { state: "failed", history });
        });
        assert.deepEqual(refused(r.start("t-a", "claude:unknown"), "E_MODEL_NOT_ALLOWED").allowed, allowed);
        ok(r.start("t-a", allowed[0]));
      });
    }
  });
});

describe("AC-4: the same model again", () => {
  const seed = (r, used, escalated = true) =>
    r.edit((run) => {
      if (escalated) run.escalated = { at: T, reason: "x" };
      Object.assign(run.tasks[0], {
        state: "failed",
        history: [...failedHistory(), ...used.flatMap((model) => [{ at: AFTER, event: "start", model }, { at: AFTER, event: "fail", model, exit: "error" }])]
      });
    });

  test("AC-4 (TC-05): warns with the unused entries of the owner harness, and starts", (t) => {
    const r = setup(t);
    seed(r, [HEAVY[0]]);
    const again = ok(r.start("t-a", HEAVY[0]));
    assert.deepEqual(again.warnings, [{ kind: "model-reused", unused: ["claude:heavy-b", "claude:heavy-d"] }]);
    assert.deepEqual([r.task("t-a").state, r.task("t-a").model], ["running", HEAVY[0]]);

    seed(r, [HEAVY[0], HEAVY[1]]);
    assert.deepEqual(ok(r.start("t-a", HEAVY[0])).warnings, [{ kind: "model-reused", unused: ["claude:heavy-d"] }]);

    seed(r, [HEAVY[0]]);
    const plain = r.plain("task", "start", "t-a", "--model", HEAVY[0]);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /^warning: .*model-reused.*claude:heavy-b.*claude:heavy-d/m);
  });

  test("AC-4 (TC-05): no warning for a new model, or without an escalation", (t) => {
    const r = setup(t, { models: { light: [...MODELS.light, ...MODELS.heavy] } });
    seed(r, [HEAVY[0]], false);
    assert.equal("warnings" in ok(r.start("t-a", HEAVY[0])), false);
    seed(r, [HEAVY[0]]);
    assert.equal(ok(r.start("t-a", HEAVY[1])).warnings?.length ?? 0, 0);
  });

  test("AC-4 (TC-05): no warning when the list has no other entry of the owner harness", (t) => {
    for (const heavy of [["claude:heavy-a"], ["claude:heavy-a", "agy:heavy-c"]]) {
      const r = setup(t, { models: { heavy: entries(heavy, "high") } });
      seed(r, ["claude:heavy-a"]);
      assert.equal(ok(r.start("t-a", "claude:heavy-a")).warnings?.length ?? 0, 0, heavy.join());
    }
  });

  test("AC-4 (TC-05): an entry with a version pattern counts as used", (t) => {
    const r = setup(t, { models: { heavy: entries(["claude:big-*", "claude:heavy-b"], "high") } });
    seed(r, ["claude:big-4-1"]);
    assert.deepEqual(ok(r.start("t-a", "claude:big-4-1")).warnings, [{ kind: "model-reused", unused: ["claude:heavy-b"] }]);
  });
});

describe("AC-5, AC-6: plan amend --reset-task", () => {
  const block = (r, ...ids) => ids.forEach((id) => r.seedTask(id, { state: "blocked", attempts: 2, quotaRetries: 1 }));
  const reset = (r, ...ids) => r.cli("plan", "amend", "--reason", "again", ...ids.flatMap((id) => ["--reset-task", id]));
  const humanReset = async (r, id) => {
    const res = await amendCmd.amend(["--reason", "human says so", "--reset-task", id], makeCmdCtx(r.root, { io: makeMockIo([r.planId]) }));
    assert.equal(res.exitCode, 0, JSON.stringify(res.result));
    assert.deepEqual([res.result.human, res.result.reset], [true, [id]]);
    const { state, attempts, quotaRetries, history } = r.task(id);
    assert.deepEqual([state, attempts, quotaRetries], ["pending", 0, 0]);
    assert.deepEqual([history.at(-1).event, history.at(-1).human], ["reset", true]);
  };

  for (const autonomy of ["full", "auto", "manual", undefined]) {
    test(`AC-5 (TC-06): an agent resets each task once per run, autonomy ${autonomy ?? "missing"}`, (t) => {
      const r = setup(t, { autonomy });
      const snapshotFile = path.join(r.paths.currentDir, "plan.snapshot.json");
      block(r, "t-a");
      assert.deepEqual(ok(reset(r, "t-a")).reset, ["t-a"]);
      assert.equal(r.task("t-a").state, "pending");
      const { at, ...event } = r.task("t-a").history.at(-1);
      assert.match(at, ISO);
      assert.deepEqual(event, { event: "reset" });

      block(r, "t-a", "t-b");
      const snapshot = fs.readFileSync(snapshotFile, "utf8");
      refusedUnchanged(r, () => reset(r, "t-a"), "E_ATTEMPTS_EXHAUSTED");
      refusedUnchanged(r, () => reset(r, "t-b", "t-a"), "E_ATTEMPTS_EXHAUSTED");
      assert.equal(fs.readFileSync(snapshotFile, "utf8"), snapshot);

      assert.deepEqual(ok(reset(r, "t-b")).reset, ["t-b"]);
      assert.equal(r.task("t-a").state, "blocked");
      ok(r.cli("plan", "amend", "--reason", "no reset"));
    });
  }

  test("AC-5: the escalation does not add a reset", (t) => {
    const r = setup(t);
    block(r, "t-a");
    ok(reset(r, "t-a"));
    ok(r.escalate());
    block(r, "t-a");
    refusedUnchanged(r, () => reset(r, "t-a"), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-6 (TC-07): a human resets as often as needed, and that does not count", async (t) => {
    for (const autonomy of ["full", "auto"]) {
      const r = setup(t, { autonomy });
      for (let i = 0; i < 3; i++) {
        block(r, "t-a");
        await humanReset(r, "t-a");
      }
      block(r, "t-a");
      ok(reset(r, "t-a"));
      block(r, "t-a");
      refusedUnchanged(r, () => reset(r, "t-a"), "E_ATTEMPTS_EXHAUSTED");
      await humanReset(r, "t-a");
      block(r, "t-a");
      refusedUnchanged(r, () => reset(r, "t-a"), "E_ATTEMPTS_EXHAUSTED");
    }
  });
});

describe("AC-7: a review that a dead session left", () => {
  /** Review state after each step; the clock moves one second per command. */
  function reviewer(t, opts) {
    const r = setup(t, opts);
    allDone(r);
    let ms = Date.now(); // setup() uses the real clock, so a fixed date would one day be in the past
    const ctx = () => makeCmdCtx(r.root, { now: () => new Date(ms), fs });
    const v = {
      ...r,
      tick: 1000,
      async resume() {
        ms += v.tick;
        const res = await ownerCmd.resume(["--as", "claude"], ctx());
        assert.equal(res.exitCode, 0, JSON.stringify(res.result));
        v.token = res.result.token;
      },
      async start(kind = "spec") {
        ms += v.tick;
        const res = await reviewCmd.start([kind, "--model", REVIEWER, "--token", v.token ?? r.token], ctx());
        return { status: res.exitCode, json: res.result, stdout: JSON.stringify(res.result) };
      },
      async counts(kind = "spec") {
        const res = ok(await v.start(kind));
        const { attempts, interrupted = 0 } = r.run().reviews[kind];
        assert.equal(res.attempts, attempts);
        return [attempts, interrupted];
      },
      verdict: (text, kind = "spec") => fs.writeFileSync(path.join(r.paths.currentDir, "reviews", `${kind}.md`), text)
    };
    return v;
  }

  test("AC-7 (TC-08): six interruptions are free, the seventh is an attempt", async (t) => {
    const v = reviewer(t);
    assert.deepEqual(await v.counts(), [1, 0]);
    for (let n = 1; n <= 6; n++) {
      await v.resume();
      assert.deepEqual(await v.counts(), [1, n]);
    }
    await v.resume();
    assert.deepEqual(await v.counts(), [2, 6]);
    await v.resume();
    assert.deepEqual(await v.counts(), [3, 6]);
    await v.resume();
    refused(await v.start(), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-7 (TC-08): without a resume in between it is an attempt, and the count of interruptions stays", async (t) => {
    const v = reviewer(t);
    await v.counts();
    assert.deepEqual(await v.counts(), [2, 0]);
    await v.resume();
    assert.deepEqual(await v.counts(), [2, 1]);
    assert.deepEqual(await v.counts(), [3, 1], "the resume is older than the last start");
  });

  test("AC-7 (TC-08): an interrupted last attempt can be repeated at the cap", async (t) => {
    const v = reviewer(t);
    for (const n of [1, 2, 3]) assert.deepEqual(await v.counts(), [n, 0]);
    await v.resume();
    assert.deepEqual(await v.counts(), [3, 1]);
    refused(await v.start(), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-7 (TC-08): each kind counts for itself", async (t) => {
    const v = reviewer(t);
    await v.counts("spec");
    await v.resume();
    assert.deepEqual(await v.counts("quality"), [1, 0], "a first start is never an interruption");
    assert.deepEqual(await v.counts("spec"), [1, 1]);
    assert.deepEqual(await v.counts("quality"), [2, 0]);
  });

  test("AC-7 (TC-08): with auto every start is an attempt, as in 0.7.2", async (t) => {
    const v = reviewer(t, { autonomy: "auto" });
    for (const n of [1, 2, 3]) {
      assert.deepEqual(await v.counts(), [n, 0]);
      assert.equal("interrupted" in v.run().reviews.spec, false);
      await v.resume();
    }
    refused(await v.start(), "E_ATTEMPTS_EXHAUSTED");
  });

  test("AC-7 (TC-09): a verdict before the resume makes the next start an attempt", async (t) => {
    for (const word of ["PASS", "FAIL", "INCONCLUSIVE"]) {
      const v = reviewer(t);
      await v.counts();
      v.verdict(`Verdict: ${word}\nEvidence:\n- src/app.js:1\n`);
      await v.resume();
      assert.deepEqual(await v.counts(), [2, 0], word);
    }
  });

  test("AC-7 (TC-09): notes without a verdict, or a missing file, are no verdict", async (t) => {
    const v = reviewer(t);
    await v.counts();
    v.verdict("I started to read src/app.js.\nverdict: pass\n");
    await v.resume();
    assert.deepEqual(await v.counts(), [1, 1]);
    fs.rmSync(path.join(v.paths.currentDir, "reviews", "spec.md"));
    await v.resume();
    assert.deepEqual(await v.counts(), [1, 2]);
  });

  test("AC-7: a resume at the very time of the start is not later than it", async (t) => {
    const v = reviewer(t);
    await v.counts();
    v.tick = 0;
    await v.resume();
    assert.deepEqual(await v.counts(), [2, 0]);
  });
});

describe("AC-8: resume tells what is open", () => {
  for (const autonomy of ["full", "auto"]) {
    test(`AC-8 (TC-10): running tasks and reviews without a verdict, autonomy ${autonomy}`, (t) => {
      const r = setup(t, { autonomy });
      const resume = (...flags) => {
        const res = runSwarmCli(["resume", "--as", "claude", ...flags], { cwd: r.root });
        assert.equal(res.status, 0, res.stdout || res.stderr);
        return res;
      };
      const none = resume("--json").json;
      assert.deepEqual([none.running, none.reviews], [[], []]);
      assert.match(resume().stdout, /^running: none\nreviews: none$/m);

      allDone(r);
      const reviewsDir = path.join(r.paths.currentDir, "reviews");
      r.edit((run) => {
        for (const kind of ["spec", "quality", "security"]) run.reviews[kind] = { planFp: run.planFp, contentFp: FP, model: REVIEWER, startedAt: T, attempts: 1 };
        Object.assign(run.tasks[0], { state: "running" });
      });
      fs.writeFileSync(path.join(reviewsDir, "spec.md"), "");
      fs.writeFileSync(path.join(reviewsDir, "security.md"), "Verdict: FAIL\n");
      const two = resume("--json").json;
      assert.deepEqual([two.running, [...two.reviews].sort()], [["t-a"], ["quality", "spec"]]);
      const out = resume().stdout;
      assert.match(out, /^running: t-a$/m);
      assert.match(out, /^reviews: (spec, quality|quality, spec)$/m);
    });
  }

  test("AC-8 (TC-10): also when a human resumes a paused run", async (t) => {
    const r = setup(t);
    allDone(r);
    ok(r.review("quality"));
    const human = () => makeCmdCtx(r.root, { io: makeMockIo([r.planId]) });
    assert.equal((await ownerCmd.pause([], human())).exitCode, 0);
    const { exitCode, result } = await ownerCmd.resume([], human());
    assert.equal(exitCode, 0, JSON.stringify(result));
    assert.deepEqual([result.running, result.reviews], [[], ["quality"]]);
  });
});

describe("AC-1, AC-2 (TC-11): a reached cap names the next step", () => {
  const NAMES_ESCALATE = /d3n-swarm escalate|escalate --reason/; // the general hint also holds the word "escalate"
  const caps = {
    "task start": [(r) => r.seedTask("t-a", { ...blocked, attempts: 3 }), ["task", "start", "t-a", "--model", LIGHT[0]]],
    "task reopen": [(r) => r.seedTask("t-a", { state: "done", files: {}, reopens: 3 }), ["task", "reopen", "t-a"]],
    "review start": [
      (r) => {
        allDone(r);
        r.edit((run) => (run.reviews.spec = { planFp: run.planFp, contentFp: FP, model: REVIEWER, startedAt: AFTER, attempts: 4 }));
        fs.writeFileSync(path.join(r.paths.currentDir, "reviews", "spec.md"), "Verdict: FAIL\n");
      },
      ["review", "start", "spec", "--model", REVIEWER]
    ]
  };

  for (const [name, [reach, args]] of Object.entries(caps)) {
    test(`TC-11: ${name}`, (t) => {
      const r = setup(t);
      reach(r);
      const check = (names, not) => {
        const { hint } = refused(r.cli(...args), "E_ATTEMPTS_EXHAUSTED");
        assert.match(hint, names);
        assert.doesNotMatch(hint, not);
        const plain = r.plain(...args);
        assert.equal(plain.status, 2);
        assert.equal(plain.stderr, `E_ATTEMPTS_EXHAUSTED (R-040): ${hint}\nreason: ${r.cli(...args).json.message}\n`);
      };
      check(NAMES_ESCALATE, /\bpark\b/);

      setConfig(r.root, { autonomy: "auto" });
      assert.equal("hint" in refused(r.cli(...args), "E_ATTEMPTS_EXHAUSTED"), false);
      assert.equal(r.plain(...args).stderr, `E_ATTEMPTS_EXHAUSTED (R-040): ${OLD_HINT}\nreason: ${r.cli(...args).json.message}\n`);

      setConfig(r.root, { autonomy: "full" });
      r.edit((run) => (run.escalated = { at: T, reason: "x" }));
      check(/\bpark\b/, NAMES_ESCALATE);
    });
  }

  test("TC-11: task fail, only when the task becomes blocked", (t) => {
    const r = setup(t);
    const failAt = (attempts, how = r.fail) => {
      r.seedTask("t-a", { state: "running", model: LIGHT[0], attempts });
      return how("t-a");
    };
    const plainFail = (id) => r.plain("task", "fail", id, "--exit", "error").stdout;
    assert.equal("hint" in ok(failAt(0)), false);
    const { state, hint } = ok(failAt(1));
    assert.equal(state, "blocked");
    assert.match(hint, NAMES_ESCALATE);
    assert.doesNotMatch(hint, /\bpark\b/);
    assert.ok(failAt(1, plainFail).split("\n").some((line) => line.endsWith(hint)), "the plain output shows the hint");
    r.seedTask("t-b", { state: "running", model: LIGHT[0], quotaRetries: 5 });
    assert.match(ok(r.fail("t-b", "quota")).hint, NAMES_ESCALATE);

    setConfig(r.root, { autonomy: "auto" });
    assert.deepEqual(ok(failAt(1)), { ok: true, task: "t-a", state: "blocked", attempts: 2, quotaRetries: 0 });
    assert.equal(failAt(1, plainFail), "task: t-a\nstate: blocked\nattempts: 2\n");

    setConfig(r.root, { autonomy: "full" });
    r.edit((run) => (run.escalated = { at: T, reason: "x" }));
    assert.equal("hint" in ok(failAt(1)), false, "below the raised cap");
    const last = ok(failAt(2)).hint;
    assert.match(last, /\bpark\b/);
    assert.doesNotMatch(last, NAMES_ESCALATE);
  });
});

describe("INV-01 (TC-12): run.json of 0.7.2 and its new fields", () => {
  /** Exactly the fields that 0.7.2 writes, with a reset and a review of that version. */
  const oldRun = (run) => ({
    schema: "d3n-swarm/run@1",
    rev: 7,
    runId: run.runId,
    specId: run.specId,
    planId: run.planId,
    planDir: run.planDir,
    planFp: run.planFp,
    base: run.base,
    branch: run.branch,
    status: "ACTIVE",
    owner: { harness: "claude", tokenHash: run.owner.tokenHash, since: AFTER },
    createdAt: BEFORE,
    tasks: TASKS.map((x) => ({
      ...x,
      acs: undefined,
      state: "done",
      attempts: 0,
      quotaRetries: 0,
      reopens: 1,
      model: x.id === "t-c" ? NORMAL[0] : LIGHT[0],
      effort: "low",
      files: {},
      history: [{ at: BEFORE, event: "reset" }, { at: BEFORE, event: "reopen", reason: "redo" }]
    })),
    reviews: { spec: { planFp: run.planFp, contentFp: FP, model: REVIEWER, startedAt: T } },
    verify: null,
    amendments: [],
    requiredReviews: ["spec", "quality"],
    verifyCmd: run.verifyCmd
  });
  const store = (r, run) => fs.writeFileSync(r.paths.runFile, JSON.stringify(run, null, 2));

  test("INV-01, AC-7 (TC-12): it loads, a review without a count is one attempt, and it can be escalated", (t) => {
    const r = setup(t);
    store(r, oldRun(r.run()));
    const status = runSwarmCli(["status", "--json"], { cwd: r.root });
    assert.deepEqual([status.status, status.json.corrupt], [0, false], status.stdout);
    ok(r.review());
    const { attempts, interrupted } = r.run().reviews.spec;
    assert.deepEqual([attempts, interrupted], [1, 1], "started, no verdict, resumed later");
    ok(r.escalate());
  });

  test("AC-5 (TC-12): a reset that 0.7.2 stored counts", (t) => {
    const r = setup(t);
    store(r, oldRun(r.run()));
    r.seedTask("t-a", { state: "blocked", attempts: 2 });
    refusedUnchanged(r, () => r.cli("plan", "amend", "--reason", "x", "--reset-task", "t-a"), "E_ATTEMPTS_EXHAUSTED");
  });

  test("C-05: the new fields load, and malformed ones do not", (t) => {
    const r = setup(t);
    const base = JSON.parse(JSON.stringify(oldRun(r.run())));
    const loads = (change) => {
      const next = structuredClone(base);
      change(next);
      store(r, next);
      return runSwarmCli(["status", "--json"], { cwd: r.root }).json.corrupt === false;
    };
    const escalated = (value) => (run) => (run.escalated = value);
    const interrupted = (value) => (run) => (run.reviews.spec.interrupted = value);
    const human = (value) => (run) => (run.tasks[0].history[0].human = value);
    for (const good of [escalated({ at: T, reason: "x" }), interrupted(0), interrupted(6), human(true)]) assert.equal(loads(good), true, String(good));
    const bad = [
      ...[true, {}, { at: T }, { reason: "x" }, { at: T, reason: 1 }, { at: T, reason: "x", by: "me" }].map(escalated),
      ...[-1, 1.5, "1"].map(interrupted),
      human("yes")
    ];
    bad.forEach((change, i) => assert.equal(loads(change), false, `malformed value ${i}`));
  });
});
