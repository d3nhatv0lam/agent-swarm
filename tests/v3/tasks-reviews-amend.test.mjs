import { describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as amendCmd from "../../scripts/lib/cmd/amend.mjs";
import * as closeCmd from "../../scripts/lib/cmd/close.mjs";
import { hashOf } from "../../scripts/lib/cmd/guards.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import * as statusCmd from "../../scripts/lib/cmd/status.mjs";
import { contentFp, listFiles } from "../../scripts/lib/git.mjs";
import { dispatchFor } from "../../scripts/lib/models.mjs";
import { loadModels } from "./helpers.mjs";
import { attribute } from "../../scripts/lib/perm.mjs";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import {
  budget,
  REPO_ROOT,
  commitFile,
  gitRun,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  seedGreen,
  seedRed
} from "./helpers.mjs";

function manualContentFp(repoRoot, excludeDirs = [], skipRel = null) {
  const files = listFiles(repoRoot);
  const hash = crypto.createHash("sha256");
  for (const p of files) {
    if (excludeDirs.some((d) => p === d || p.startsWith(`${d}/`))) continue;
    if (skipRel && p === skipRel) continue;
    const hex = crypto.createHash("sha256").update(fs.readFileSync(path.join(repoRoot, p))).digest("hex");
    hash.update(`${p}\0${hex}\n`, "utf8");
  }
  return `sha256:${hash.digest("hex")}`;
}

describe("AC-2..AC-7 / TC-01..TC-06, TC-10, Contracts §8 D1/D5/D6: tasks, reviews, close gate, plan amend", () => {
  test("AC-2 / TC-01, TC-02, TC-03, TC-05: task start check order, plan models override, re-dispatch, and dispatch payload", async (t) => {
    const models = loadModels(REPO_ROOT);
    const normalEntry = models.weights.normal[0];

    // 1. E_NO_RUN
    {
      const { repoRoot } = makeTempRepo(t);
      const res = runSwarmCli(["task", "start", "t-1", "--model", normalEntry.model, "--token", "a".repeat(64), "--json"], {
        cwd: repoRoot
      });
      assert.equal(res.status, 2);
      assert.equal(res.json.code, "E_NO_RUN");
    }

    // 2. Check order: E_NOT_OWNER -> E_PAUSED -> E_PLAN_CHANGED -> E_USAGE -> state/deps/model
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          { id: "t-seed", role: "test-agent", globs: ["tests/seed.test.mjs"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-2", role: "test-agent", globs: ["tests/other/**"], weight: "normal", deps: ["t-1"], acs: ["AC-1"] }
        ]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      // Pause AND edit plan.md: wrong token still triggers E_NOT_OWNER first
      await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      const origPlanMd = fs.readFileSync(path.join(planDir, "plan.md"), "utf8");
      fs.writeFileSync(path.join(planDir, "plan.md"), "# Modified\n", "utf8");

      const rNotOwner = runSwarmCli(
        ["task", "start", "t-1", "--model", normalEntry.model, "--token", "0".repeat(64), "--json"],
        { cwd: repoRoot }
      );
      assert.equal(rNotOwner.status, 2);
      assert.equal(rNotOwner.json.code, "E_NOT_OWNER");

      // Valid token while PAUSED (even with plan changed) -> E_PAUSED
      const rPaused = runSwarmCli(
        ["task", "start", "t-1", "--model", normalEntry.model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(rPaused.status, 2);
      assert.equal(rPaused.json.code, "E_PAUSED");

      // Resume -> valid token while plan changed (even for unknown task) -> E_PLAN_CHANGED
      const resumed = await ownerCmd.resume(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(resumed.exitCode, 0);
      const tok2 = resumed.result.token;

      const rPlanChanged = runSwarmCli(
        ["task", "start", "no-such-task", "--model", normalEntry.model, "--token", tok2, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(rPlanChanged.status, 2);
      assert.equal(rPlanChanged.json.code, "E_PLAN_CHANGED");

      // Restore plan.md -> unknown task -> E_USAGE (64), missing --model -> E_USAGE (64)
      fs.writeFileSync(path.join(planDir, "plan.md"), origPlanMd, "utf8");
      const rUnknown = runSwarmCli(
        ["task", "start", "no-such-task", "--model", normalEntry.model, "--token", tok2, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(rUnknown.status, 64);
      assert.equal(rUnknown.json.code, "E_USAGE");

      const rMissingModel = runSwarmCli(["task", "start", "t-1", "--token", tok2, "--json"], { cwd: repoRoot });
      assert.equal(rMissingModel.status, 64);
      assert.equal(rMissingModel.json.code, "E_USAGE");

      // Open dep -> E_DEPS_OPEN with details.open
      const rDeps = runSwarmCli(
        ["task", "start", "t-2", "--model", normalEntry.model, "--token", tok2, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(rDeps.status, 2);
      assert.equal(rDeps.json.code, "E_DEPS_OPEN");
      assert.deepEqual(rDeps.json.details.open, ["t-1"]);

      // Bad model / injection string / wrong effort -> E_MODEL_NOT_ALLOWED with details.allowed
      for (const extraArgs of [
        ["--model", "agy:x;rm"],
        ["--model", normalEntry.model, "--effort", normalEntry.effort === "low" ? "high" : "low"]
      ]) {
        const rBadModel = runSwarmCli(["task", "start", "t-1", ...extraArgs, "--token", tok2, "--json"], {
          cwd: repoRoot
        });
        assert.equal(rBadModel.status, 2);
        assert.equal(rBadModel.json.code, "E_MODEL_NOT_ALLOWED");
        assert.equal(rBadModel.json.rule, "R-023");
        assert.ok(Array.isArray(rBadModel.json.details.allowed) && rBadModel.json.details.allowed.length >= 1);
      }

      // Happy path start
      seedRed(repoRoot, tok2, { taskId: "t-seed" });
      const s1 = runSwarmCli(
        ["task", "start", "t-1", "--model", normalEntry.model, "--token", tok2, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(s1.status, 0, s1.stdout || s1.stderr);
      assert.equal(s1.json.ok, true);
      assert.equal(s1.json.task, "t-1");
      assert.equal(s1.json.model, normalEntry.model);
      assert.equal(s1.json.effort, normalEntry.effort ?? null);
      assert.deepEqual(s1.json.dispatch, dispatchFor(normalEntry));

      // Re-dispatch running task counts no attempt (TC-03)
      const sAgain = runSwarmCli(
        ["task", "start", "t-1", "--model", normalEntry.model, "--token", tok2, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(sAgain.status, 0);
      const t1 = readRun(resolveRun(repoRoot)).run.tasks.find((x) => x.id === "t-1");
      assert.equal(t1.state, "running");
      assert.equal(t1.attempts, 0);
      assert.equal(t1.history.filter((h) => h.event === "start").length, 2);

      // Done task -> E_BAD_TASK_STATE
      seedGreen(repoRoot, tok2);
      assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok2, "--json"], { cwd: repoRoot }).status, 0);
      const sDone = runSwarmCli(
        ["task", "start", "t-1", "--model", normalEntry.model, "--token", tok2, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(sDone.status, 2);
      assert.equal(sDone.json.code, "E_BAD_TASK_STATE");
      assert.equal(sDone.json.rule, "R-036");
    }

    // 3. Plan `models` override takes precedence over bundle models.json
    {
      const plan = makePlanObject({
        id: "01-demo",
        models: {
          normal: [{ model: "generic:custom-override", effort: "low" }]
        }
      });
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);

      const deniedDefault = runSwarmCli(
        ["task", "start", "t-1", "--model", normalEntry.model, "--token", started.json.token, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(deniedDefault.status, 2);
      assert.equal(deniedDefault.json.code, "E_MODEL_NOT_ALLOWED");
      assert.deepEqual(deniedDefault.json.details.allowed, ["generic:custom-override"]);

      seedRed(repoRoot, started.json.token);
      const okOverride = runSwarmCli(
        ["task", "start", "t-1", "--model", "generic:custom-override", "--effort", "low", "--token", started.json.token, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(okOverride.status, 0, okOverride.stdout || okOverride.stderr);
      assert.deepEqual(okOverride.json.dispatch, { harness: "generic", model: "custom-override" });
    }
  });

  test("AC-3 / TC-03, TC-04, TC-05, TC-06: task done, attribute() 6 rules, deleted files, 3 MB hashOf, and 2000x20 scale budget", (t) => {
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    // 1. Unit check of all 6 attribute() rules
    {
      const hashes = {
        "done/kept.js": "sha256:aaa",
        "done/edited.js": "sha256:bbb-new",
        "done/deleted.js": null,
        "done/reverted.js": "sha256:base-orig"
      };
      const fakeRun = {
        planDir: "docs/specs/2026-12-20-demo/plans/01-demo",
        tasks: [
          {
            id: "t-done",
            role: "code-agent",
            globs: ["done/**"],
            state: "done",
            files: {
              "done/kept.js": "sha256:aaa",
              "done/edited.js": "sha256:bbb",
              "done/deleted.js": "sha256:ccc",
              "done/reverted.js": "sha256:ddd"
            }
          },
          { id: "t-run", role: "code-agent", globs: ["run/**", "overlap/**"], state: "running" },
          { id: "t-pend", role: "test-agent", globs: ["pend/**", "overlap/**"], state: "pending" }
        ]
      };
      const changed = [
        "docs/specs/2026-12-20-demo/design.md",
        "overlap/x.js",
        "done/kept.js",
        "done/edited.js",
        "done/new-extra.js",
        "done/deleted.js",
        "pend/p.js",
        "run/ok.js",
        "stray/u.js"
      ];
      // Note: done/reverted.js is NOT in changed, but IS in t-done.files -> still checked!
      const res = attribute(fakeRun, changed, { hashOf: (p) => hashes[p] ?? null });
      assert.deepEqual(res.byTask, { "t-done": [], "t-run": ["run/ok.js"], "t-pend": [] });
      assert.deepEqual(res.strays, [
        { path: "done/deleted.js", reason: "done-task-changed" },
        { path: "done/edited.js", reason: "done-task-changed" },
        { path: "done/new-extra.js", reason: "done-task-changed" },
        { path: "done/reverted.js", reason: "done-task-changed" },
        { path: "overlap/x.js", reason: "ambiguous" },
        { path: "pend/p.js", reason: "pending-task" },
        { path: "stray/u.js", reason: "unowned" }
      ]);
    }

    // 2. CLI task done: specDir ignored, deleted file recorded as null, second done -> E_BAD_TASK_STATE, HEAD moved -> E_HEAD_MOVED
    {
      const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
        extraFiles: { "src/to-delete.js": "bye\n" }
      });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      // task done while pending -> E_BAD_TASK_STATE
      const notRunning = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(notRunning.status, 2);
      assert.equal(notRunning.json.code, "E_BAD_TASK_STATE");

      seedRed(repoRoot, tok);
      assert.equal(
        runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      // Edit file under specDir (must not stray and must not enter task.files) + delete tracked file under running task
      fs.writeFileSync(path.join(specDir, "design.md"), "# Spec notes\n", "utf8");
      fs.unlinkSync(path.join(repoRoot, "src", "to-delete.js"));

      seedGreen(repoRoot, tok);
      const done1 = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(done1.status, 0, done1.stdout || done1.stderr);
      assert.equal(done1.json.files, 2);

      const t1 = readRun(resolveRun(repoRoot)).run.tasks.find((x) => x.id === "t-1");
      assert.equal(t1.state, "done");
      assert.deepEqual(Object.keys(t1.files).sort(), ["src/app.js", "src/to-delete.js"]);
      assert.equal(t1.files["src/to-delete.js"], null);
      assert.match(t1.files["src/app.js"], /^sha256:[0-9a-f]{64}$/);

      // Second task done -> E_BAD_TASK_STATE (TC-03)
      const done2 = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(done2.status, 2);
      assert.equal(done2.json.code, "E_BAD_TASK_STATE");
    }

    // 3. HEAD moved -> E_HEAD_MOVED on task done
    {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;
      seedRed(repoRoot, tok);
      assert.equal(
        runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      commitFile(repoRoot, "src/committed.js", "x\n");
      const movedRes = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(movedRes.status, 2);
      assert.equal(movedRes.json.code, "E_HEAD_MOVED");
    }

    // 4. 3 MB file hashOf equals crypto.createHash over whole file (TC-06)
    {
      const dir = makeTempDir(t, "swarm-3mb-");
      const buf = Buffer.alloc(3 * 1024 * 1024, 0x61);
      buf[0] = 0x42;
      buf[buf.length - 1] = 0x5a;
      fs.writeFileSync(path.join(dir, "big.bin"), buf);
      const expected = `sha256:${crypto.createHash("sha256").update(buf).digest("hex")}`;
      assert.equal(hashOf(dir)("big.bin"), expected);
      assert.equal(hashOf(dir)("missing.bin"), null);
    }

    // 5. TC-04 scale test: 2,000 changed paths x 20 tasks <= 2s, complete and sorted
    {
      const tasks = Array.from({ length: 20 }, (_, i) => ({
        id: `t-${String(i + 1).padStart(2, "0")}`,
        role: "code-agent",
        globs: [`pkg${i}/**`],
        state: i === 0 ? "running" : "pending"
      }));
      const changed = [];
      for (let i = 0; i < 2000; i++) {
        const bucket = i % 25;
        changed.push(bucket < 20 ? `pkg${bucket}/file-${String(2000 - i).padStart(4, "0")}.js` : `stray-${bucket}/f-${i}.js`);
      }
      const runObj = { planDir: "docs/specs/s/plans/p", tasks };
      const t0 = performance.now();
      const res = attribute(runObj, changed, { hashOf: () => null });
      const elapsed = performance.now() - t0;

      assert.ok(elapsed <= budget(2000), `attribute() 2000x20 took ${elapsed.toFixed(1)} ms (> ${budget(2000)} ms)`);
      assert.equal(res.byTask["t-01"].length, 80); // 2000 / 25
      assert.equal(res.strays.length, 2000 - 80);
      for (let i = 1; i < res.strays.length; i++) {
        assert.ok(
          res.strays[i - 1].path < res.strays[i].path,
          `strays not sorted at index ${i}: ${res.strays[i - 1].path} >= ${res.strays[i].path}`
        );
      }
    }

    // 6. Regression (ENOTDIR): replacing tracked directory src/a/ (containing src/a/b.js) with regular file src/a
    {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
        extraFiles: { "src/a/b.js": "export const b = 1;\n" }
      });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      seedRed(repoRoot, tok);
      assert.equal(
        runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      fs.rmSync(path.join(repoRoot, "src", "a"), { recursive: true, force: true });
      fs.writeFileSync(path.join(repoRoot, "src", "a"), "now a file\n", "utf8");

      seedGreen(repoRoot, tok);
      const doneRes = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(doneRes.status, 0, doneRes.stdout || doneRes.stderr);

      const paths = resolveRun(repoRoot);
      const files = readRun(paths).run.tasks.find((x) => x.id === "t-1").files;
      assert.equal(files["src/a/b.js"], null);
      assert.match(files["src/a"], /^sha256:[0-9a-f]{64}$/);

      const revModel = models.reviewer.find((e) => e.model !== m).model;
      for (const kind of ["spec", "quality"]) {
        const revRes = runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], {
          cwd: repoRoot
        });
        assert.equal(revRes.status, 0, revRes.stdout || revRes.stderr);
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
      }

      fs.writeFileSync(
        path.join(repoRoot, planRelDir, "handover.md"),
        "## Pitfalls & Lessons\n- fixture\nLessons: none — fixture\n",
        "utf8"
      );

      const closeRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(closeRes.status, 0, closeRes.stdout || closeRes.stderr);
      assert.equal(closeRes.json.ok, true);
    }
  });

  test("AC-4 / TC-02: task fail check order, exit kinds, attempts vs quotaRetries", async (t) => {
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;

    // Bad --exit -> E_USAGE (64)
    const badExit = runSwarmCli(["task", "fail", "t-1", "--exit", "bogus", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(badExit.status, 64);
    assert.equal(badExit.json.code, "E_USAGE");

    // Pending task -> E_BAD_TASK_STATE
    const notRunning = runSwarmCli(["task", "fail", "t-1", "--exit", "error", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(notRunning.status, 2);
    assert.equal(notRunning.json.code, "E_BAD_TASK_STATE");

    // model-unavailable increments quotaRetries only
    seedRed(repoRoot, tok);
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const unavail = runSwarmCli(["task", "fail", "t-1", "--exit", "model-unavailable", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(unavail.status, 0);
    assert.equal(unavail.json.state, "failed");
    assert.equal(unavail.json.attempts, 0);
    assert.equal(unavail.json.quotaRetries, 1);

    // 1st error -> failed (attempts 1); 2nd error -> blocked (attempts 2)
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const err1 = runSwarmCli(["task", "fail", "t-1", "--exit", "error", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(err1.status, 0);
    assert.equal(err1.json.state, "failed");
    assert.equal(err1.json.attempts, 1);
    assert.equal(err1.json.quotaRetries, 1);

    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const err2 = runSwarmCli(["task", "fail", "t-1", "--exit", "error", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(err2.status, 0);
    assert.equal(err2.json.state, "blocked");
    assert.equal(err2.json.attempts, 2);
    assert.equal(err2.json.quotaRetries, 1);
  });

  test("AC-5, AC-6 / TC-01, TC-02, TC-03, TC-05, TC-06, TC-10: review start, diversity, verdicts, staleness, and dynamic ui review", (t) => {
    // 1. Diversity (TC-10): done code-agent/docs-agent blocked; done test-agent allowed; failed quota attempt ignored
    {
      const revA = "claude:test-rev-a";
      const revB = "claude:test-rev-b";
      const revC = "claude:test-rev-c";
      const builderOnly = "agy:test-builder-a";
      const plan = makePlanObject({
        id: "01-demo",
        models: {
          normal: [
            { model: revA, effort: "high" },
            { model: revB, effort: "medium" },
            { model: builderOnly, effort: "medium" }
          ],
          reviewer: [
            { model: revA, effort: "high" },
            { model: revB, effort: "high" },
            { model: revC, effort: "high" }
          ]
        },
        tasks: [
          { id: "t-seed", role: "test-agent", globs: ["tests/seed.test.mjs"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-code", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-test", role: "test-agent", globs: ["tests/other/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-docs", role: "docs-agent", globs: ["docs-out/**"], weight: "normal", deps: [], acs: ["AC-1"] }
        ]
      });
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      // Invalid review kind -> E_USAGE
      const badKind = runSwarmCli(["review", "start", "bogus", "--model", revA, "--token", tok, "--json"], {
        cwd: repoRoot
      });
      assert.equal(badKind.status, 64);
      assert.equal(badKind.json.code, "E_USAGE");

      // Open tasks block review start -> E_TASKS_OPEN (R-008)
      const openRev = runSwarmCli(
        ["review", "start", "spec", "--model", revA, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(openRev.status, 2);
      assert.equal(openRev.json.code, "E_TASKS_OPEN");
      assert.equal(openRev.json.rule, "R-008");
      assert.deepEqual(openRev.json.details.open, ["t-seed", "t-code", "t-test", "t-docs"]);

      // t-code fails with quota on revA, then finishes with revB (which IS in reviewer list)
      seedRed(repoRoot, tok, { taskId: "t-seed", model: builderOnly });
      assert.equal(
        runSwarmCli(["task", "start", "t-code", "--model", revA, "--token", tok, "--json"], { cwd: repoRoot })
          .status,
        0
      );
      assert.equal(
        runSwarmCli(["task", "fail", "t-code", "--exit", "quota", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      assert.equal(
        runSwarmCli(["task", "start", "t-code", "--model", revB, "--token", tok, "--json"], {
          cwd: repoRoot
        }).status,
        0
      );
      seedGreen(repoRoot, tok);
      assert.equal(
        runSwarmCli(["task", "done", "t-code", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      // t-test finishes with revA (test-agent must NOT block revA as reviewer!)
      assert.equal(
        runSwarmCli(["task", "start", "t-test", "--model", revA, "--token", tok, "--json"], { cwd: repoRoot })
          .status,
        0
      );
      assert.equal(
        runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      // Finish t-docs with builderOnly so all tasks are done
      assert.equal(
        runSwarmCli(["task", "start", "t-docs", "--model", builderOnly, "--token", tok, "--json"], { cwd: repoRoot })
          .status,
        0
      );
      assert.equal(
        runSwarmCli(["task", "done", "t-docs", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      // Model not in reviewer list -> E_MODEL_NOT_ALLOWED
      const badRevModel = runSwarmCli(
        ["review", "start", "spec", "--model", builderOnly, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(badRevModel.status, 2);
      assert.equal(badRevModel.json.code, "E_MODEL_NOT_ALLOWED");

      // TC-10: done code-agent used revB -> review start with revB MUST fail with E_MODEL_DIVERSITY (R-024)
      const codeDivBlocked = runSwarmCli(
        ["review", "start", "spec", "--model", revB, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(codeDivBlocked.status, 2);
      assert.equal(codeDivBlocked.json.code, "E_MODEL_DIVERSITY");
      assert.equal(codeDivBlocked.json.rule, "R-024");
      assert.ok(codeDivBlocked.json.details.builders.includes(revB));

      // revA allowed because t-code's failed quota attempt is ignored AND t-test is test-agent
      const revOk1 = runSwarmCli(["review", "start", "spec", "--model", revA, "--token", tok, "--json"], {
        cwd: repoRoot
      });
      assert.equal(revOk1.status, 0, revOk1.stdout || revOk1.stderr);
      assert.equal(revOk1.json.kind, "spec");
      assert.match(revOk1.json.contentFp, /^sha256:[0-9a-f]{64}$/);

      // Second review start truncates previously written review file and replaces snapshot (TC-03)
      const paths = resolveRun(repoRoot);
      const specReviewPath = path.join(paths.currentDir, "reviews", "spec.md");
      fs.writeFileSync(specReviewPath, "old verdict\nVerdict: PASS\n", "utf8");
      const revOk2 = runSwarmCli(["review", "start", "spec", "--model", revC, "--token", tok, "--json"], {
        cwd: repoRoot
      });
      assert.equal(revOk2.status, 0);
      assert.equal(fs.readFileSync(specReviewPath, "utf8"), "");
      assert.equal(readRun(paths).run.reviews.spec.model, revC);

      // Reopen t-docs and finish with revA -> revA is blocked by E_MODEL_DIVERSITY (R-024)
      assert.equal(
        runSwarmCli(["task", "reopen", "t-docs", "--reason", "redraft", "--token", tok, "--json"], { cwd: repoRoot })
          .status,
        0
      );
      assert.equal(
        runSwarmCli(["task", "start", "t-docs", "--model", revA, "--token", tok, "--json"], { cwd: repoRoot })
          .status,
        0
      );
      assert.equal(
        runSwarmCli(["task", "done", "t-docs", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      const divBlocked = runSwarmCli(
        ["review", "start", "quality", "--model", revA, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(divBlocked.status, 2);
      assert.equal(divBlocked.json.code, "E_MODEL_DIVERSITY");
      assert.equal(divBlocked.json.rule, "R-024");
      assert.ok(divBlocked.json.details.builders.includes(revA));
    }

    // 2. Close gate verdicts: MISSING, NOT_PASS (first match wins), STALE, trailing space/CRLF, specDir & git add stability, dynamic uiGlobs
    {
      const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
        config: { uiGlobs: ["src/ui/**"] }
      });
      const paths = resolveRun(repoRoot);

      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;
      fs.writeFileSync(
        path.join(repoRoot, planRelDir, "handover.md"),
        "## Pitfalls & Lessons\n- fixture\nLessons: none — fixture\n",
        "utf8"
      );

      seedRed(repoRoot, tok);

      // Open task -> E_TASKS_OPEN with details.open (R-008)
      const openClose = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(openClose.status, 2);
      assert.equal(openClose.json.code, "E_TASKS_OPEN");
      assert.equal(openClose.json.rule, "R-008");
      const openFailure = openClose.json.details.failures.find((f) => f.code === "E_TASKS_OPEN");
      assert.ok(openFailure);
      assert.deepEqual(openFailure.open ?? openClose.json.details.open, ["t-1"]);

      // Finish t-1 with an edit matching src/ui/** so `ui` review becomes dynamically required
      const models = loadModels(REPO_ROOT);
      assert.equal(
        runSwarmCli(["task", "start", "t-1", "--model", models.weights.normal[0].model, "--token", tok, "--json"], {
          cwd: repoRoot
        }).status,
        0
      );
      fs.mkdirSync(path.join(repoRoot, "src", "ui"), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, "src", "ui", "button.js"), "export const Btn = 1;\n", "utf8");
      seedGreen(repoRoot, tok);
      assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

      const revModel = models.reviewer.find((e) => e.model !== models.weights.normal[0].model).model;
      for (const kind of ["spec", "quality"]) {
        assert.equal(
          runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot })
            .status,
          0
        );
      }

      const specFile = path.join(paths.currentDir, "reviews", "spec.md");
      const qualFile = path.join(paths.currentDir, "reviews", "quality.md");
      const uiFile = path.join(paths.currentDir, "reviews", "ui.md");

      // Empty file + lowercase verdict + missing ui -> MISSING; run.json byte-identical after gate failure (TC-06)
      fs.writeFileSync(specFile, "", "utf8");
      fs.writeFileSync(qualFile, "verdict: pass\n", "utf8");
      const runBeforeFail = fs.readFileSync(paths.runFile);
      const c1 = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(c1.status, 2);
      assert.equal(c1.json.code, "E_REVIEW_INVALID");
      assert.deepEqual(
        c1.json.details.failures.map((f) => [f.kind, f.reason]),
        [
          ["spec", "MISSING"],
          ["quality", "MISSING"],
          ["ui", "MISSING"]
        ]
      );
      assert.deepEqual(fs.readFileSync(paths.runFile), runBeforeFail);

      // Start ui review; test NOT_PASS with FAIL before PASS (TC-05 first match wins)
      assert.equal(
        runSwarmCli(["review", "start", "ui", "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot })
          .status,
        0
      );
      fs.writeFileSync(specFile, "Notes\nVerdict: FAIL\nVerdict: PASS\n", "utf8");
      fs.writeFileSync(qualFile, "Verdict: INCONCLUSIVE\n", "utf8");
      fs.writeFileSync(uiFile, "Verdict: PASS \r\nEvidence:\r\n- src/app.js:1\r\n", "utf8");

      const c2 = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(c2.status, 2);
      assert.deepEqual(
        c2.json.details.failures.map((f) => [f.kind, f.reason]),
        [
          ["spec", "NOT_PASS"],
          ["quality", "NOT_PASS"]
        ]
      );

      // Fix spec and quality with trailing space / CRLF; edit specDir & run git add -> NOT stale!
      fs.writeFileSync(specFile, "Looks good\nVerdict: PASS  \nEvidence:\n- src/app.js:1\n", "utf8");
      fs.writeFileSync(qualFile, "Verdict: PASS \r\nEvidence:\r\n- src/app.js:1\r\n", "utf8");
      fs.writeFileSync(path.join(specDir, "design.md"), "# Orchestrator edit after review\n", "utf8");
      gitRun(repoRoot, ["add", "src/ui/button.js"]);

      // Also verify STALE when a code file changes (temporarily edit an untracked file under src/ui? No, mutate a file and check STALE first)
      fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 99;\n", "utf8");
      const cStale = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(cStale.status, 2);
      assert.ok(cStale.json.details.failures.some((f) => f.code === "E_REVIEW_INVALID" && f.reason === "STALE"));

      // Revert src/app.js so contentFp matches snapshot again; verify STALE when snapshot planFp != run.planFp
      fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");
      {
        const { run: cur } = readRun(paths);
        const origSpecPlanFp = cur.reviews.spec.planFp;
        writeRun(
          paths,
          {
            ...cur,
            reviews: {
              ...cur.reviews,
              spec: { ...cur.reviews.spec, planFp: `sha256:${"0".repeat(64)}` }
            }
          },
          cur.rev
        );
        const cStalePlan = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
        assert.equal(cStalePlan.status, 2);
        assert.ok(
          cStalePlan.json.details.failures.some(
            (f) => f.code === "E_REVIEW_INVALID" && f.kind === "spec" && f.reason === "STALE"
          )
        );
        const { run: cur2 } = readRun(paths);
        writeRun(
          paths,
          {
            ...cur2,
            reviews: {
              ...cur2.reviews,
              spec: { ...cur2.reviews.spec, planFp: origSpecPlanFp }
            }
          },
          cur2.rev
        );
      }

      const cOk = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(cOk.status, 0, cOk.stdout || cOk.stderr);
      assert.equal(cOk.json.ok, true);
    }
  });

  test("AC-7 / TC-05: plan amend safe vs risky split, task merge, --reset-task, invalid plan, and snapshot crash recovery", async (t) => {
    const plan = makePlanObject({
      id: "01-demo",
      contracts: ["contracts/api.txt"],
      tasks: [
        { id: "t-seed", role: "test-agent", globs: ["tests/seed.test.mjs"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-2", role: "test-agent", globs: ["tests/other/**"], weight: "normal", deps: [], acs: ["AC-1"] }
      ]
    });
    const { repoRoot, specDir, planDir, planRelDir } = makeTestFirstRepo(t, {
      plan,
      contracts: { "contracts/api.txt": "v1\n" }
    });
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== m).model;

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);

    // Start t-1 and seed a spec review entry so we verify task state preservation + review clearing
    seedRed(repoRoot, tok, { taskId: "t-seed" });
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    {
      const { run: cur } = readRun(paths);
      writeRun(
        paths,
        {
          ...cur,
          reviews: {
            spec: {
              planFp: cur.planFp,
              contentFp: `sha256:${"9".repeat(64)}`,
              model: revModel,
              startedAt: "2026-12-20T12:05:00Z"
            }
          }
        },
        cur.rev
      );
    }

    // 1. Safe amend: update t-1 globs, remove pending t-2, add t-3, edit plan.md (exempt from E_PLAN_CHANGED)
    const safePlan = {
      ...plan,
      tasks: [
        { id: "t-seed", role: "test-agent", globs: ["tests/seed.test.mjs"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-1", role: "code-agent", globs: ["src/**", "lib/**"], weight: "heavy", deps: [], acs: ["AC-1"] },
        { id: "t-3", role: "docs-agent", globs: ["docs-out/**"], weight: "light", deps: ["t-1"], acs: ["AC-1"] }
      ]
    };
    fs.writeFileSync(path.join(planDir, "plan.json"), JSON.stringify(safePlan, null, 2), "utf8");
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Amended prose\n", "utf8");

    const safeRes = runSwarmCli(["plan", "amend", "--reason", "expand globs", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(safeRes.status, 0, safeRes.stdout || safeRes.stderr);
    assert.equal(safeRes.json.ok, true);
    assert.equal(safeRes.json.human, false);
    assert.deepEqual(safeRes.json.reset, []);

    const afterSafe = readRun(paths).run;
    assert.notEqual(afterSafe.reviews.spec.planFp, afterSafe.planFp); // kept for its count only
    assert.equal(afterSafe.amendments.length, 1);
    assert.equal(afterSafe.amendments[0].human, false);
    assert.equal(afterSafe.tasks.length, 3);
    const t1After = afterSafe.tasks.find((x) => x.id === "t-1");
    assert.ok(t1After);
    assert.equal(t1After.state, "running"); // preserved!
    assert.equal(t1After.model, m); // preserved!
    assert.deepEqual(t1After.globs, ["src/**", "lib/**"]); // updated!
    assert.equal(t1After.weight, "heavy"); // updated!
    const t3After = afterSafe.tasks.find((x) => x.id === "t-3");
    assert.ok(t3After);
    assert.equal(t3After.state, "pending");

    const snap = JSON.parse(fs.readFileSync(path.join(paths.currentDir, "plan.snapshot.json"), "utf8"));
    assert.equal(snap.planFp, afterSafe.planFp);

    // 2. Removing a non-pending task (t-1 is running) -> E_BAD_TASK_STATE
    fs.writeFileSync(
      path.join(planDir, "plan.json"),
      JSON.stringify({ ...safePlan, tasks: safePlan.tasks.filter((x) => x.id !== "t-1") }, null, 2),
      "utf8"
    );
    const removeRunning = runSwarmCli(["plan", "amend", "--reason", "drop running", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(removeRunning.status, 2);
    assert.equal(removeRunning.json.code, "E_BAD_TASK_STATE");
    fs.writeFileSync(path.join(planDir, "plan.json"), JSON.stringify(safePlan, null, 2), "utf8");

    // 3. --reset-task on non-blocked task -> E_BAD_TASK_STATE
    const resetNonBlocked = runSwarmCli(
      ["plan", "amend", "--reason", "bad reset", "--reset-task", "t-3", "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(resetNonBlocked.status, 2);
    assert.equal(resetNonBlocked.json.code, "E_BAD_TASK_STATE");

    // 4. Invalid plan.json -> E_PLAN_INVALID
    fs.writeFileSync(path.join(planDir, "plan.json"), '{"schema":"wrong"}\n', "utf8");
    const invalidPlan = runSwarmCli(["plan", "amend", "--reason", "broken", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(invalidPlan.status, 2);
    assert.equal(invalidPlan.json.code, "E_PLAN_INVALID");
    fs.writeFileSync(path.join(planDir, "plan.json"), JSON.stringify(safePlan, null, 2), "utf8");

    // 5. Risky amend: editing referenced contract file content (TC-05) -> E_AMEND_NEEDS_HUMAN without TTY, passes with human TTY (no token)
    fs.writeFileSync(path.join(specDir, "contracts", "api.txt"), "v2 breaking\n", "utf8");
    const riskyNoTty = runSwarmCli(["plan", "amend", "--reason", "contract update", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(riskyNoTty.status, 2);
    assert.equal(riskyNoTty.json.code, "E_AMEND_NEEDS_HUMAN");
    assert.equal(riskyNoTty.json.rule, "R-006");

    const riskyHuman = await amendCmd.amend(
      ["--reason", "contract update", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) })
    );
    assert.equal(riskyHuman.exitCode, 0, JSON.stringify(riskyHuman));
    assert.equal(riskyHuman.result.ok, true);
    assert.equal(riskyHuman.result.human, true);

    // 6. Risky amend: changing acs/reviews -> E_AMEND_NEEDS_HUMAN without TTY, passes with human TTY
    const riskyPlan = {
      ...safePlan,
      reviews: ["spec", "quality", "security"]
    };
    fs.writeFileSync(path.join(planDir, "plan.json"), JSON.stringify(riskyPlan, null, 2), "utf8");
    const riskyRevNoTty = runSwarmCli(["plan", "amend", "--reason", "add security review", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(riskyRevNoTty.status, 2);
    assert.equal(riskyRevNoTty.json.code, "E_AMEND_NEEDS_HUMAN");

    const riskyRevHuman = await amendCmd.amend(
      ["--reason", "add security review", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) })
    );
    assert.equal(riskyRevHuman.exitCode, 0);
    assert.deepEqual(readRun(paths).run.requiredReviews, ["spec", "quality", "security"]);

    // 7. Crash between step 1 (writeRun) and step 2 (plan.snapshot.json): stale snapshot planFp forces next amend to be risky
    const snapPath = path.join(paths.currentDir, "plan.snapshot.json");
    const curSnap = JSON.parse(fs.readFileSync(snapPath, "utf8"));
    fs.writeFileSync(snapPath, JSON.stringify({ ...curSnap, planFp: `sha256:${"0".repeat(64)}` }, null, 2), "utf8");
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Benign prose edit after crash\n", "utf8");

    const afterCrashNoTty = runSwarmCli(["plan", "amend", "--reason", "prose only", "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(afterCrashNoTty.status, 2);
    assert.equal(afterCrashNoTty.json.code, "E_AMEND_NEEDS_HUMAN");

    const afterCrashHuman = await amendCmd.amend(
      ["--reason", "recover snapshot", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) })
    );
    assert.equal(afterCrashHuman.exitCode, 0);
    assert.equal(afterCrashHuman.result.human, true);
  });

  test("TC-06 / Contracts §8 D1: planDir containment refuses ../x, /abs, a\\\\b, and outside symlink in close and status", async (t) => {
    const outsideDir = makeTempDir(t, "swarm-d1-outside-");

    for (const [label, makeBadPlanDir] of [
      ["parent traversal", () => "../outside"],
      ["absolute path", () => outsideDir],
      ["backslash path", () => "docs\\specs\\x"],
      [
        "symlink escaping repo",
        (repoRoot) => {
          const link = path.join(repoRoot, "evil-plan-link");
          fs.symlinkSync(outsideDir, link);
          return "evil-plan-link";
        }
      ]
    ]) {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paths = resolveRun(repoRoot);
      const { run } = readRun(paths);

      const badPlanDir = makeBadPlanDir(repoRoot);
      writeRun(paths, { ...run, planDir: badPlanDir }, run.rev);

      const stRes = await statusCmd.run(["--json"], makeCmdCtx(repoRoot));
      assert.equal(stRes.exitCode, 2, `status (${label}) must exit 2`);
      assert.equal(stRes.result.code, "E_STATE_CORRUPT", `status (${label}) must refuse E_STATE_CORRUPT`);

      const clRes = await closeCmd.run(["--token", started.json.token, "--json"], makeCmdCtx(repoRoot));
      assert.equal(clRes.exitCode, 2, `close (${label}) must exit 2`);
      assert.equal(clRes.result.code, "E_STATE_CORRUPT", `close (${label}) must refuse E_STATE_CORRUPT`);
      assert.equal(fs.existsSync(path.join(outsideDir, "handover.md")), false);
    }
  });

  test("TC-06 / Contracts §8 D5: contentFp handles 200 KB multi-chunk files and skips ENOENT on openSync", (t) => {
    const { repoRoot } = makeTempRepo(t);
    const bigRel = "src/big-200k.bin";
    const bigBuf = Buffer.alloc(200 * 1024, 0x58);
    bigBuf[0] = 0x01;
    bigBuf[70000] = 0x02;
    bigBuf[199999] = 0x03;
    fs.writeFileSync(path.join(repoRoot, bigRel), bigBuf);

    // 1. Multi-chunk 200 KB file matches manual whole-file sha256 fold
    assert.equal(
      contentFp(repoRoot, { excludeDirs: [".swarm"] }),
      manualContentFp(repoRoot, [".swarm"])
    );

    // 2. Stubbed openSync throwing ENOENT for src/app.js skips it without throwing
    const targetAbs = path.resolve(repoRoot, "src", "app.js");
    const enoentFs = {
      openSync(p, flags) {
        if (path.resolve(p) === targetAbs) {
          const e = new Error("ENOENT: disappeared");
          e.code = "ENOENT";
          throw e;
        }
        return fs.openSync(p, flags);
      }
    };
    const fpWithRace = contentFp(repoRoot, { excludeDirs: [".swarm"], fs: enoentFs });
    assert.equal(fpWithRace, manualContentFp(repoRoot, [".swarm"], "src/app.js"));
  });

  test("TC-06 / Contracts §8 D6: archiveRun EXDEV rolls back outcome so status and subsequent close succeed", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);

    seedClosable(repoRoot, tok);

    const exdevFs = {
      ...fs,
      renameSync() {
        const e = new Error("EXDEV: cross-device link not permitted");
        e.code = "EXDEV";
        throw e;
      }
    };
    const failedClose = await closeCmd.run(["--token", tok, "--json"], makeCmdCtx(repoRoot, { fs: exdevFs }));
    assert.equal(failedClose.exitCode, 2);
    assert.equal(failedClose.result.code, "E_ARCHIVE_FAILED");

    // outcome was rolled back via CAS writeRun
    const afterFail = readRun(paths).run;
    assert.equal(afterFail.outcome, undefined);
    assert.equal(afterFail.status, "ACTIVE");

    // status still accepts the run
    const st = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(st.status, 0);
    assert.equal(st.json.active, true);
    assert.equal(st.json.corrupt, false);

    // Second close with working rename succeeds
    const secondClose = await closeCmd.run(["--token", tok, "--json"], makeCmdCtx(repoRoot));
    assert.equal(secondClose.exitCode, 0, JSON.stringify(secondClose));
    assert.equal(secondClose.result.ok, true);
    assert.equal(fs.existsSync(paths.currentDir), false);
    assert.equal(fs.existsSync(path.join(planDir, "handover.md")), true);
  });
});
