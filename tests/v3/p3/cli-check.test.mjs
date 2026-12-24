import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as ownerCmd from "../../../scripts/lib/cmd/owner.mjs";
import { loadModels } from "../helpers.mjs";
import { readRun, resolveRun } from "../../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  gitRun,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeSpecObject,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  seedRed,
  toPosix
} from "../helpers.mjs";

function writePlan(specDir, id, planObj, { planMd = "# Plan\n" } = {}) {
  const dir = path.join(specDir, "plans", id);
  fs.mkdirSync(dir, { recursive: true });
  if (planObj !== null) {
    const raw = typeof planObj === "string" ? planObj : `${JSON.stringify(planObj, null, 2)}\n`;
    fs.writeFileSync(path.join(dir, "plan.json"), raw, "utf8");
  }
  if (planMd !== null) {
    fs.writeFileSync(path.join(dir, "plan.md"), planMd, "utf8");
  }
  return dir;
}

function withTestTask(planObj) {
  const testTask = {
    id: "t-tests",
    role: "test-agent",
    globs: ["tests/**"],
    weight: "normal",
    deps: [],
    acs: planObj.acs.map((ac) => ac.id)
  };
  const builders = planObj.tasks.map((task) => ({ ...task, deps: [...(task.deps ?? []), testTask.id] }));
  return { ...planObj, tasks: [...builders, testTask] };
}

describe("P3 AC-1, AC-2, AC-3, AC-4 / TC-01..TC-08: plan check, spec check, spec status, start, and R-004 CLI", () => {
  test("AC-1, AC-2, AC-3 / TC-02, TC-08: plan check exits 0/2, warns 11-15 ACs, rejects 16, and separates E_TEST_GLOB_IN_BUILDER", async (t) => {
    // 1. Valid plan (builder src/**) -> exit 0, {ok: true, planId, warnings: []}
    {
      const { repoRoot, planRelDir } = makeTempRepo(t, { plan: withTestTask(makePlanObject()) });
      const res = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json?.ok, true);
      assert.equal(res.json?.planId, "01-demo");
      assert.deepEqual(res.json?.warnings, []);
    }

    // 2. AC count boundaries: 10 no warning, 11 and 15 warn, 16 -> E_PLAN_INVALID
    for (const count of [10, 11, 15, 16]) {
      const acs = Array.from({ length: count }, (_, i) => ({
        id: `AC-${i + 1}`,
        ears: `WHEN event ${i + 1} occurs THE SYSTEM SHALL satisfy AC-${i + 1}.`
      }));
      const { repoRoot, planRelDir } = makeTempRepo(t, {
        plan: withTestTask(makePlanObject({ id: "01-demo", acs }))
      });
      const res = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      if (count <= 10) {
        assert.equal(res.status, 0);
        assert.deepEqual(res.json?.warnings, []);
      } else if (count <= 15) {
        assert.equal(res.status, 0);
        assert.deepEqual(res.json?.warnings, [{ kind: "ac-count", count }]);
      } else {
        assert.equal(res.status, 2);
        assert.equal(res.json?.code, "E_PLAN_INVALID");
      }
    }

    // 3. TC-08: builder tests/** alone -> E_TEST_GLOB_IN_BUILDER (R-004) from plan check AND start
    {
      const { repoRoot, planRelDir } = makeTempRepo(t, {
        plan: makePlanObject({
          id: "01-demo",
          tasks: [{ id: "t-1", role: "code-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      });
      const chk = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(chk.status, 2);
      assert.equal(chk.json?.code, "E_TEST_GLOB_IN_BUILDER");
      assert.equal(chk.json?.rule, "R-004");
      assert.equal(chk.json?.details?.planId, "01-demo");
      assert.ok(chk.json?.details?.errors?.some((e) => e.kind === "test-glob" && e.task === "t-1"));

      const st = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(st.status, 2);
      assert.equal(st.json?.code, "E_TEST_GLOB_IN_BUILDER");
      assert.equal(st.json?.rule, "R-004");
      assert.equal(fs.existsSync(resolveRun(repoRoot).currentDir), false);
    }

    // 4. test-glob PLUS another error -> E_PLAN_INVALID (not E_TEST_GLOB_IN_BUILDER)
    {
      const { repoRoot, planRelDir } = makeTempRepo(t, {
        plan: makePlanObject({
          id: "01-demo",
          tasks: [
            { id: "t-1", role: "code-agent", globs: ["tests/**"], weight: "normal", deps: ["missing"], acs: ["AC-1"] }
          ]
        })
      });
      const chk = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(chk.status, 2);
      assert.equal(chk.json?.code, "E_PLAN_INVALID");
      assert.ok(chk.json?.details?.errors?.some((e) => e.kind === "test-glob"));
      assert.ok(chk.json?.details?.errors?.some((e) => e.kind === "unknown-dep"));
    }

    // 5. Read-only, tokenless, and works while PAUSED; invalid config.json -> E_PLAN_INVALID
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(paused.exitCode, 0);

      const chkPaused = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(chkPaused.status, 0, chkPaused.stdout || chkPaused.stderr);
      assert.equal(chkPaused.json?.ok, true);

      // Invalid config.json -> E_PLAN_INVALID (TC-05)
      const paths = resolveRun(repoRoot);
      fs.writeFileSync(paths.configFile, JSON.stringify({ schema: "bad@1" }), "utf8");
      const chkBadCfg = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(chkBadCfg.status, 2);
      assert.equal(chkBadCfg.json?.code, "E_PLAN_INVALID");
    }
  });

  test("ac-untested: plan check, spec check and start return the same warning and still accept the plan", (t) => {
    const { repoRoot, specDir, planRelDir } = makeTempRepo(t, { withSpecJson: true });
    const expected = [{ kind: "ac-untested", acs: ["AC-1"] }];

    const plan = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
    assert.equal(plan.status, 0, plan.stdout || plan.stderr);
    assert.deepEqual(plan.json?.warnings, expected);

    const specRel = toPosix(path.relative(repoRoot, specDir));
    const spec = runSwarmCli(["spec", "check", specRel, "--json"], { cwd: repoRoot });
    assert.equal(spec.status, 0, spec.stdout || spec.stderr);
    assert.deepEqual(spec.json?.plans?.find((p) => p.id === "01-demo")?.warnings, expected);

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    assert.deepEqual(started.json?.warnings, expected);
  });

  test("AC-1 / TC-01, TC-03: spec check validates spec.json, detects group overlap, and skips CLOSED plans", async (t) => {
    // 1. Missing spec.json -> E_PLAN_INVALID
    {
      const { repoRoot, specDir } = makeTempRepo(t, { withSpecJson: false });
      const specRel = toPosix(path.relative(repoRoot, specDir));
      const res = runSwarmCli(["spec", "check", specRel, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_PLAN_INVALID");
    }

    // 2. Group overlap across two plans sharing tests/v3/** (TC-03)
    {
      const { repoRoot, specDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({
          id: "2026-12-20-demo",
          plans: [
            { id: "01-demo", group: "g1" },
            { id: "02-peer", group: "g1" }
          ]
        }),
        plan: makePlanObject({
          id: "01-demo",
          tasks: [{ id: "t-1", role: "test-agent", globs: ["tests/v3/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      });
      writePlan(
        specDir,
        "02-peer",
        makePlanObject({
          id: "02-peer",
          tasks: [{ id: "t-2", role: "test-agent", globs: ["tests/v3/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      );
      const specRel = toPosix(path.relative(repoRoot, specDir));
      const res = runSwarmCli(["spec", "check", specRel, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_PLAN_INVALID");
      assert.equal(res.json?.details?.specId, "2026-12-20-demo");
      assert.equal(res.json?.details?.errors?.filter((e) => e.kind === "overlap").length, 1);
    }

    // 3. Valid spec with CLOSED broken plan skipped + works while PAUSED
    {
      const { repoRoot, specDir, planRelDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({
          id: "2026-12-20-demo",
          plans: [
            { id: "00-old" },
            { id: "01-demo", deps: ["00-old"] }
          ]
        })
      });
      const oldDir = writePlan(specDir, "00-old", "{broken-json");
      fs.writeFileSync(path.join(oldDir, "handover.md"), "Outcome: closed\n", "utf8");
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "add closed plan"]);

      const specRel = toPosix(path.relative(repoRoot, specDir));
      const chk = runSwarmCli(["spec", "check", specRel, "--json"], { cwd: repoRoot });
      assert.equal(chk.status, 0, chk.stdout || chk.stderr);
      assert.equal(chk.json?.ok, true);
      assert.equal(chk.json?.specId, "2026-12-20-demo");
      const p00 = chk.json?.plans?.find((p) => p.id === "00-old");
      assert.equal(p00?.closed, true);
      assert.deepEqual(p00?.errors, []);

      // Also works while PAUSED
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(paused.exitCode, 0);
      const chkPaused = runSwarmCli(["spec", "check", specRel, "--json"], { cwd: repoRoot });
      assert.equal(chkPaused.status, 0);
    }
  });

  test("AC-4 / TC-01, TC-05, TC-06, TC-07: spec status CLI derives statuses, waves, ACTIVE/PAUSED/corrupt run, and missing spec error", async (t) => {
    // 1. Missing spec.json -> E_PLAN_INVALID
    {
      const { repoRoot, specDir } = makeTempRepo(t, { withSpecJson: false });
      const specRel = toPosix(path.relative(repoRoot, specDir));
      const res = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_PLAN_INVALID");
    }

    // 2. Diamond DAG + missing plan dir + ACTIVE -> PAUSED -> corrupt run
    {
      const { repoRoot, specDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({
          id: "2026-12-20-demo",
          plans: [
            { id: "01-demo" },
            { id: "02-b", deps: ["01-demo"] },
            { id: "03-c", deps: ["01-demo"] },
            { id: "04-d", deps: ["02-b", "03-c"] }
          ]
        })
      });
      writePlan(specDir, "02-b", makePlanObject({ id: "02-b" }));
      writePlan(specDir, "03-c", makePlanObject({ id: "03-c" }));
      writePlan(specDir, "04-d", makePlanObject({ id: "04-d" }));
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "add diamond plans"]);

      const specRel = toPosix(path.relative(repoRoot, specDir));

      // No run -> run: null, waves [[01-demo],[02-b,03-c],[04-d]]
      const s0 = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
      assert.equal(s0.status, 0, s0.stdout || s0.stderr);
      assert.equal(s0.json?.ok, true);
      assert.equal(s0.json?.specId, "2026-12-20-demo");
      assert.equal(s0.json?.run, null);
      assert.deepEqual(s0.json?.waves, [["01-demo"], ["02-b", "03-c"], ["04-d"]]);
      assert.equal(s0.json?.plans?.find((p) => p.id === "01-demo")?.status, "READY");
      assert.equal(s0.json?.plans?.find((p) => p.id === "02-b")?.status, "BLOCKED");

      // Start 01-demo -> ACTIVE
      const p01Rel = toPosix(path.relative(repoRoot, path.join(specDir, "plans", "01-demo")));
      const started = runSwarmCli(["start", p01Rel, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);

      const sActive = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
      assert.equal(sActive.status, 0);
      assert.deepEqual(sActive.json?.run, { planId: "01-demo", status: "ACTIVE" });
      assert.equal(sActive.json?.plans?.find((p) => p.id === "01-demo")?.status, "ACTIVE");

      // Pause -> PAUSED
      const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(paused.exitCode, 0);
      const sPaused = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
      assert.equal(sPaused.status, 0);
      assert.deepEqual(sPaused.json?.run, { planId: "01-demo", status: "PAUSED" });
      assert.equal(sPaused.json?.plans?.find((p) => p.id === "01-demo")?.status, "PAUSED");

      // Corrupt run.json -> run: {corrupt: true}, no plan ACTIVE (TC-06)
      const paths = resolveRun(repoRoot);
      fs.writeFileSync(paths.runFile, "{corrupt", "utf8");
      const sCorrupt = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
      assert.equal(sCorrupt.status, 0);
      assert.deepEqual(sCorrupt.json?.run, { corrupt: true });
      assert.equal(sCorrupt.json?.plans?.some((p) => p.status === "ACTIVE"), false);
    }

    // 3. TC-05: spec.json listing a non-existent plan dir -> INVALID with wave: null
    {
      const { repoRoot, specDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({
          id: "2026-12-20-demo",
          plans: [{ id: "01-demo" }, { id: "02-ghost" }]
        })
      });
      const specRel = toPosix(path.relative(repoRoot, specDir));
      const res = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 0);
      const ghost = res.json?.plans?.find((p) => p.id === "02-ghost");
      assert.equal(ghost?.status, "INVALID");
      assert.equal(ghost?.wave, null);
    }
  });

  test("AC-3 / TC-06: start enforces checkPlan, spec.json membership, E_DEPS_OPEN, and AC warnings", (t) => {
    // 1. Plan not listed in spec.json -> E_PLAN_INVALID ({kind: "missing", file: "spec.json#plans"})
    {
      const { repoRoot, specDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({ id: "2026-12-20-demo", plans: [{ id: "01-demo" }] })
      });
      const unlistedDir = writePlan(specDir, "02-unlisted", makePlanObject({ id: "02-unlisted" }));
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "add unlisted plan"]);
      const rel = toPosix(path.relative(repoRoot, unlistedDir));

      const res = runSwarmCli(["start", rel, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_PLAN_INVALID");
      assert.ok(
        res.json?.details?.errors?.some((e) => e.kind === "missing" && e.file === "spec.json#plans"),
        `expected missing spec.json#plans, got ${JSON.stringify(res.json)}`
      );
      assert.equal(fs.existsSync(resolveRun(repoRoot).currentDir), false);
    }

    // 2. TC-06: dep 02-dep lacking Outcome: closed (missing handover and draft handover) -> E_DEPS_OPEN (rule: null), nothing created
    {
      const { repoRoot, specDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({
          id: "2026-12-20-demo",
          plans: [
            { id: "01-demo" },
            { id: "02-dep", deps: ["01-demo"] },
            { id: "03-next", deps: ["02-dep"] }
          ]
        })
      });
      const p02Dir = writePlan(specDir, "02-dep", makePlanObject({ id: "02-dep" }));
      const p03Dir = writePlan(specDir, "03-next", makePlanObject({ id: "03-next" }));
      fs.writeFileSync(path.join(specDir, "plans", "01-demo", "handover.md"), "Outcome: closed\n", "utf8");
      // 02-dep has only a draft handover (not closed!)
      fs.writeFileSync(path.join(p02Dir, "handover.md"), "## Pitfalls & Lessons\n- draft\n", "utf8");
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "add plans with draft dep"]);

      const p03Rel = toPosix(path.relative(repoRoot, p03Dir));
      const blocked = runSwarmCli(["start", p03Rel, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(blocked.status, 2);
      assert.equal(blocked.json?.code, "E_DEPS_OPEN");
      assert.equal(blocked.json?.rule, null);
      assert.deepEqual(blocked.json?.details?.open, ["02-dep"]);
      assert.equal(fs.existsSync(resolveRun(repoRoot).currentDir), false);

      // Once 02-dep has Outcome: closed -> start succeeds
      fs.writeFileSync(path.join(p02Dir, "handover.md"), "Outcome: closed\r\n", "utf8");
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "close dep 02"]);

      const ok = runSwarmCli(["start", p03Rel, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(ok.status, 0, ok.stdout || ok.stderr);
      assert.equal(ok.json?.ok, true);
    }

    // 3. AC-3: 11 ACs -> start succeeds with warnings: [{kind: "ac-count", count: 11}]; 16 ACs -> E_PLAN_INVALID
    {
      const acs11 = Array.from({ length: 11 }, (_, i) => ({
        id: `AC-${i + 1}`,
        ears: `WHEN event ${i + 1} THE SYSTEM SHALL satisfy AC-${i + 1}.`
      }));
      const { repoRoot, planRelDir } = makeTempRepo(t, {
        plan: withTestTask(makePlanObject({ id: "01-demo", acs: acs11 }))
      });
      const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.deepEqual(res.json?.warnings, [{ kind: "ac-count", count: 11 }]);

      const acs16 = Array.from({ length: 16 }, (_, i) => ({
        id: `AC-${i + 1}`,
        ears: `WHEN event ${i + 1} THE SYSTEM SHALL satisfy AC-${i + 1}.`
      }));
      const r16 = makeTempRepo(t, {
        plan: makePlanObject({ id: "01-demo", acs: acs16 })
      });
      const res16 = runSwarmCli(["start", r16.planRelDir, "--as", "claude", "--json"], { cwd: r16.repoRoot });
      assert.equal(res16.status, 2);
      assert.equal(res16.json?.code, "E_PLAN_INVALID");
      assert.equal(fs.existsSync(resolveRun(r16.repoRoot).currentDir), false);
    }
  });

  test("AC-2 / TC-08: builder src/** writing src/a.test.js fails task done with E_OUT_OF_SCOPE (unowned); test-agent src/*.test.js owns it", (t) => {
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    // 1. Builder src/** writes src/a.test.js -> E_OUT_OF_SCOPE unowned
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
      fs.writeFileSync(path.join(repoRoot, "src", "a.test.js"), "// test\n", "utf8");

      const doneRes = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(doneRes.status, 2);
      assert.equal(doneRes.json?.code, "E_OUT_OF_SCOPE");
      assert.equal(doneRes.json?.rule, "R-020");
      assert.ok(
        doneRes.json?.details?.paths?.some((p) => p.path === "src/a.test.js" && p.reason === "unowned"),
        `expected src/a.test.js unowned, got ${JSON.stringify(doneRes.json)}`
      );
    }

    // 2. test-agent task owning src/*.test.js receives src/a.test.js
    {
      const { repoRoot, planRelDir } = makeTempRepo(t, {
        plan: makePlanObject({
          id: "01-demo",
          tasks: [
            { id: "t-code", role: "code-agent", globs: ["lib/**"], weight: "normal", deps: [], acs: ["AC-1"] },
            { id: "t-test", role: "test-agent", globs: ["src/*.test.js"], weight: "normal", deps: [], acs: ["AC-1"] }
          ]
        })
      });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;

      assert.equal(
        runSwarmCli(["task", "start", "t-test", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.writeFileSync(path.join(repoRoot, "src", "a.test.js"), "// test\n", "utf8");

      const doneRes = runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(doneRes.status, 0, doneRes.stdout || doneRes.stderr);
      assert.equal(doneRes.json?.files, 1);

      const tTest = readRun(resolveRun(repoRoot)).run.tasks.find((task) => task.id === "t-test");
      assert.ok(Object.hasOwn(tTest.files, "src/a.test.js"));
    }
  });

  test("AC-1, AC-3, AC-4: non-object plan.json (null, [], 42) fails plan check and start; spec.json null fails spec check and spec status", (t) => {
    for (const raw of ["null", "[]", "42"]) {
      const { repoRoot, planRelDir } = makeTempRepo(t, { plan: `${raw}\n` });

      const chk = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(chk.status, 2, `plan check for plan.json=${raw} must exit 2`);
      assert.equal(chk.json?.code, "E_PLAN_INVALID");
      assert.ok(
        chk.json?.details?.errors?.some((e) => e.kind === "schema" && e.file === "plan.json"),
        `plan check for plan.json=${raw} must report schema error on plan.json, got ${JSON.stringify(chk.json)}`
      );

      const st = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(st.status, 2, `start for plan.json=${raw} must exit 2`);
      assert.equal(st.json?.code, "E_PLAN_INVALID");
      assert.equal(fs.existsSync(resolveRun(repoRoot).currentDir), false, `start for plan.json=${raw} must create nothing`);
    }

    // spec.json containing null -> spec check and spec status exit 2 with E_PLAN_INVALID
    const { repoRoot, specDir } = makeTempRepo(t, { withSpecJson: false });
    fs.writeFileSync(path.join(specDir, "spec.json"), "null\n", "utf8");
    const specRel = toPosix(path.relative(repoRoot, specDir));

    const specChk = runSwarmCli(["spec", "check", specRel, "--json"], { cwd: repoRoot });
    assert.equal(specChk.status, 2);
    assert.equal(specChk.json?.code, "E_PLAN_INVALID");

    const specSt = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
    assert.equal(specSt.status, 2);
    assert.equal(specSt.json?.code, "E_PLAN_INVALID");
  });

  test("AC-2: builder src/** run with stray src/a.test.js fails close with E_OUT_OF_SCOPE (unowned)", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    seedClosable(repoRoot, tok);
    fs.writeFileSync(path.join(repoRoot, "src", "a.test.js"), "// stray test\n", "utf8");

    const closeRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closeRes.status, 2);
    const oos = closeRes.json?.details?.failures?.find((f) => f.code === "E_OUT_OF_SCOPE");
    assert.ok(oos, `expected E_OUT_OF_SCOPE in close failures, got ${JSON.stringify(closeRes.json)}`);
    assert.equal(oos.rule, "R-020");
    assert.ok(
      oos.paths?.some((p) => p.path === "src/a.test.js" && p.reason === "unowned"),
      `expected src/a.test.js unowned in E_OUT_OF_SCOPE paths, got ${JSON.stringify(oos)}`
    );
  });

  test("AC-4: spec status CLI reports ACTIVE and PAUSED even when the running plan's plan.json is broken", async (t) => {
    const { repoRoot, specDir, planDir, planRelDir } = makeTempRepo(t, { withSpecJson: true });
    const specRel = toPosix(path.relative(repoRoot, specDir));

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    fs.writeFileSync(path.join(planDir, "plan.json"), "{broken", "utf8");

    const sActive = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
    assert.equal(sActive.status, 0, sActive.stdout || sActive.stderr);
    assert.equal(sActive.json?.plans?.find((p) => p.id === "01-demo")?.status, "ACTIVE");

    const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(paused.exitCode, 0);

    const sPaused = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
    assert.equal(sPaused.status, 0, sPaused.stdout || sPaused.stderr);
    assert.equal(sPaused.json?.plans?.find((p) => p.id === "01-demo")?.status, "PAUSED");
  });

  test("AC-3: start refuses malformed spec.json when dep is open (string deps, misspelled key, duplicate plan id)", (t) => {
    const cases = [
      {
        label: "string deps",
        expectedKind: "schema",
        plans: [
          { id: "01-demo" },
          { id: "02-dep", deps: ["01-demo"] },
          { id: "03-next", deps: "02-dep" }
        ]
      },
      {
        label: "misspelled depends key",
        expectedKind: "schema",
        plans: [
          { id: "01-demo" },
          { id: "02-dep", deps: ["01-demo"] },
          { id: "03-next", depends: ["02-dep"] }
        ]
      },
      {
        label: "duplicate plan id (first without deps, second with open dep)",
        expectedKind: "duplicate",
        plans: [
          { id: "01-demo" },
          { id: "02-dep", deps: ["01-demo"] },
          { id: "03-next" },
          { id: "03-next", deps: ["02-dep"] }
        ]
      }
    ];

    for (const { label, expectedKind, plans } of cases) {
      const { repoRoot, specDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({
          id: "2026-12-20-demo",
          plans
        })
      });
      const p02Dir = writePlan(specDir, "02-dep", makePlanObject({ id: "02-dep" }));
      const p03Dir = writePlan(specDir, "03-next", makePlanObject({ id: "03-next" }));
      fs.writeFileSync(path.join(specDir, "plans", "01-demo", "handover.md"), "Outcome: closed\n", "utf8");
      // 02-dep is NOT closed (draft handover only)
      fs.writeFileSync(path.join(p02Dir, "handover.md"), "## Pitfalls & Lessons\n- draft\n", "utf8");
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", `fixture: ${label}`]);

      const p03Rel = toPosix(path.relative(repoRoot, p03Dir));
      const res = runSwarmCli(["start", p03Rel, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2, `${label}: expected exit 2, got ${res.status} (${res.stdout || res.stderr})`);
      assert.equal(res.json?.code, "E_PLAN_INVALID", `${label}: expected E_PLAN_INVALID, got ${JSON.stringify(res.json)}`);
      assert.ok(
        res.json?.details?.errors?.some((e) => e.kind === expectedKind),
        `${label}: expected details.errors to include kind "${expectedKind}", got ${JSON.stringify(res.json)}`
      );
      assert.equal(
        fs.existsSync(resolveRun(repoRoot).currentDir),
        false,
        `${label}: currentDir must not be created`
      );
    }
  });

  test("AC-2: plan check rejects builder glob ./tests/** with exit 2 and E_TEST_GLOB_IN_BUILDER", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t, {
      plan: makePlanObject({
        id: "01-demo",
        tasks: [{ id: "t-1", role: "code-agent", globs: ["./tests/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
      })
    });
    const chk = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
    assert.equal(chk.status, 2, chk.stdout || chk.stderr);
    assert.equal(chk.json?.code, "E_TEST_GLOB_IN_BUILDER");
    assert.equal(chk.json?.rule, "R-004");
    assert.ok(
      chk.json?.details?.errors?.some((e) => e.kind === "test-glob" && e.task === "t-1" && e.glob === "./tests/**"),
      `expected test-glob for ./tests/**, got ${JSON.stringify(chk.json)}`
    );
  });

  test("AC-1: failing plan check without --json prints error kind and offending task id", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t, {
      plan: makePlanObject({
        id: "01-demo",
        tasks: [
          {
            id: "t-offender",
            role: "code-agent",
            globs: ["src/**"],
            weight: "normal",
            deps: ["t-missing"],
            acs: ["AC-1"]
          }
        ]
      })
    });
    const res = runSwarmCli(["plan", "check", planRelDir], { cwd: repoRoot });
    assert.equal(res.status, 2, res.stdout || res.stderr);
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.match(combined, /\bunknown-dep\b/, `expected error kind in human output, got:\n${combined}`);
    assert.match(combined, /\bt-offender\b/, `expected offending task id in human output, got:\n${combined}`);
  });
});

test("plan check and start agree on the spec id, from the folder name or from spec.json", (t) => {
  const { repoRoot, planDir } = makeTempRepo(t);
  const long = `2026-12-22-${"a".repeat(53)}`; // 64 characters
  const spec = (id) => JSON.stringify({ schema: "d3n-swarm/spec@1", id, title: "Demo", plans: [{ id: "01-demo" }] });
  const cases = [
    ["2026-12-22-demo", null, true],
    [long, null, true],
    [`${long}a`, null, false],
    ["demo", null, false],
    ["2026-12-22-Demo", null, false],
    ["demo", spec("2026-12-22-demo"), true],
    ["2026-12-22-demo", spec("demo"), false],
    ["2026-12-22-demo", spec(`${long}a`), false],
    ["2026-12-22-demo", "{", false],
    ["2026-12-22-demo", "null", false]
  ];
  cases.forEach(([folder, specJson, ok], i) => {
    const specDir = path.join(repoRoot, "docs", `case-${i}`, folder);
    fs.cpSync(planDir, path.join(specDir, "plans", "01-demo"), { recursive: true });
    if (specJson !== null) fs.writeFileSync(path.join(specDir, "spec.json"), specJson, "utf8");
    gitRun(repoRoot, ["add", "-A"]);
    gitRun(repoRoot, ["commit", "-q", "-m", `case ${i}`]);
    const label = `${folder} ${specJson}`;
    const plan = path.join(specDir, "plans", "01-demo");
    const chk = runSwarmCli(["plan", "check", plan, "--json"], { cwd: repoRoot });
    assert.equal(chk.status, ok ? 0 : 2, `plan check ${label}: ${chk.stdout}`);
    const start = runSwarmCli(["start", plan, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(start.status, ok ? 0 : 2, `start ${label}: ${start.stdout}`);
    if (!ok) assert.equal(start.json?.code, "E_PLAN_INVALID", label);
    if (specJson?.includes("aaa")) assert.equal(runSwarmCli(["spec", "check", specDir, "--json"], { cwd: repoRoot }).status, 2, label);
    fs.rmSync(path.join(repoRoot, ".swarm", "current"), { recursive: true, force: true });
  });
});
