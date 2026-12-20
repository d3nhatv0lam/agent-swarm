import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FIX_HINTS, RULE_OF } from "../../../scripts/lib/cmd/common.mjs";
import * as ownerCmd from "../../../scripts/lib/cmd/owner.mjs";
import { loadModels } from "../../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  commitFile,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  seedGreen,
  seedRed
} from "../helpers.mjs";

const VERIFY_ENV = { NODE_TEST_CONTEXT: undefined };

describe("P4 AC-3, AC-4, AC-5: FIX_HINTS, RULE_OF, task start/done gates, close order & deferred ui finding", () => {
  test("AC-1, AC-2, AC-3, AC-4, AC-5: RULE_OF and FIX_HINTS cover the four P4 error codes", () => {
    const expectedRules = {
      E_NO_EVIDENCE: "R-001",
      E_VACUOUS_TEST: "R-002",
      E_AC_UNTESTED: "R-003",
      E_RED_REQUIRED: "R-007"
    };

    for (const [code, rule] of Object.entries(expectedRules)) {
      assert.equal(RULE_OF[code], rule, `RULE_OF.${code} must map to ${rule}`);
      assert.equal(typeof FIX_HINTS[code], "string", `FIX_HINTS.${code} must be a string`);
      assert.ok(FIX_HINTS[code].trim().length > 0, `FIX_HINTS.${code} must be non-empty`);
    }
  });

  test("AC-5 / TC-01, TC-02, TC-03: task start check 10 (E_RED_REQUIRED) order, all reasons, exemptions, and running re-dispatch", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;

    // 1. Check order (E_MODEL_NOT_ALLOWED before E_RED_REQUIRED), MISSING, NOT_OK, FILES_CHANGED (added & removed), and re-dispatch
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          {
            id: "t-test",
            role: "test-agent",
            globs: ["tests/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          },
          {
            id: "t-1",
            role: "code-agent",
            globs: ["src/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          },
          {
            id: "t-noglobs",
            role: "code-agent",
            globs: [],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          }
        ]
      });
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      // Exemptions: builder with no globs and test-agent start without red evidence
      const noGlobStart = runSwarmCli(
        ["task", "start", "t-noglobs", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(noGlobStart.status, 0, noGlobStart.stdout || noGlobStart.stderr);

      // Check 9 (E_MODEL_NOT_ALLOWED) runs before check 10 (E_RED_REQUIRED)
      const badModel = runSwarmCli(
        ["task", "start", "t-1", "--model", "nonexistent:model-xyz", "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(badModel.status, 2);
      assert.equal(badModel.json?.code, "E_MODEL_NOT_ALLOWED");

      // Check 10 reason: MISSING (no red entry)
      const revBeforeMissing = readRun(paths).run.rev;
      const missingRes = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(missingRes.status, 2);
      assert.equal(missingRes.json?.code, "E_RED_REQUIRED");
      assert.equal(missingRes.json?.rule, "R-007");
      assert.equal(missingRes.json?.details?.reason, "MISSING");
      assert.equal(readRun(paths).run.rev, revBeforeMissing);

      // Start test-agent (exempt from red check), write vacuous test, verify --red -> ok: false
      const testStart = runSwarmCli(
        ["task", "start", "t-test", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(testStart.status, 0, testStart.stdout || testStart.stderr);
      fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, "tests", "vac.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1 vacuous", () => { assert.equal(version, 1); });\n`,
        "utf8"
      );
      const vacRed = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
        cwd: repoRoot,
        env: VERIFY_ENV
      });
      assert.equal(vacRed.status, 2);
      assert.equal(vacRed.json?.code, "E_VACUOUS_TEST");

      // Mark t-test done so TEST_TASK_RUNNING does not interfere with NOT_OK check
      const testDoneVac = runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(testDoneVac.status, 0, testDoneVac.stdout || testDoneVac.stderr);

      // Check 10 reason: NOT_OK
      const notOkRes = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(notOkRes.status, 2);
      assert.equal(notOkRes.json?.code, "E_RED_REQUIRED");
      assert.equal(notOkRes.json?.rule, "R-007");
      assert.equal(notOkRes.json?.details?.reason, "NOT_OK");
    }

    // 2. FILES_CHANGED (added and removed) and re-dispatch of a running builder
    {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;

      seedRed(repoRoot, tok);

      // Add another AC-referencing runnable test file after red -> FILES_CHANGED (added)
      const extraTest = path.join(repoRoot, "tests", "extra.test.mjs");
      fs.writeFileSync(
        extraTest,
        `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("AC-1 extra", () => { assert.equal(1, 2); });\n`,
        "utf8"
      );
      const addedRes = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(addedRes.status, 2);
      assert.equal(addedRes.json?.code, "E_RED_REQUIRED");
      assert.equal(addedRes.json?.rule, "R-007");
      assert.equal(addedRes.json?.details?.reason, "FILES_CHANGED");
      assert.deepEqual(addedRes.json?.details?.added, ["tests/extra.test.mjs"]);
      assert.deepEqual(addedRes.json?.details?.removed, []);

      // Remove extraTest and temporarily remove seed.test.mjs -> FILES_CHANGED (removed)
      fs.unlinkSync(extraTest);
      const seedTestPath = path.join(repoRoot, "tests", "seed.test.mjs");
      const savedSeedTest = fs.readFileSync(seedTestPath, "utf8");
      fs.unlinkSync(seedTestPath);
      const removedRes = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(removedRes.status, 2);
      assert.equal(removedRes.json?.code, "E_RED_REQUIRED");
      assert.equal(removedRes.json?.rule, "R-007");
      assert.equal(removedRes.json?.details?.reason, "FILES_CHANGED");
      assert.deepEqual(removedRes.json?.details?.added, []);
      assert.deepEqual(removedRes.json?.details?.removed, ["tests/seed.test.mjs"]);

      // Restore seed.test.mjs -> builder starts cleanly
      fs.writeFileSync(seedTestPath, savedSeedTest, "utf8");
      const firstStart = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(firstStart.status, 0, firstStart.stdout || firstStart.stderr);

      // Re-dispatch of a running builder must ALSO enforce check 10
      fs.writeFileSync(
        extraTest,
        `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("AC-1 redispatch", () => { assert.equal(1, 2); });\n`,
        "utf8"
      );
      const redispatchFail = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(redispatchFail.status, 2);
      assert.equal(redispatchFail.json?.code, "E_RED_REQUIRED");
      assert.equal(redispatchFail.json?.rule, "R-007");
      assert.equal(redispatchFail.json?.details?.reason, "FILES_CHANGED");

      // Restoring test files allows running builder re-dispatch
      fs.unlinkSync(extraTest);
      const redispatchOk = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(redispatchOk.status, 0, redispatchOk.stdout || redispatchOk.stderr);
    }

    // 3. TEST_TASK_RUNNING -> refused while another test-agent task is running, passes once done
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          {
            id: "t-test-1",
            role: "test-agent",
            globs: ["tests/a/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          },
          {
            id: "t-test-2",
            role: "test-agent",
            globs: ["tests/b/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          },
          {
            id: "t-1",
            role: "code-agent",
            globs: ["src/**"],
            weight: "normal",
            deps: ["t-test-1"],
            acs: ["AC-1"]
          }
        ]
      });
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;

      assert.equal(
        runSwarmCli(["task", "start", "t-test-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.mkdirSync(path.join(repoRoot, "tests", "a"), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, "tests", "a", "ac1.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../../src/app.js";\ntest("AC-1", () => { assert.equal(version, 2); });\n`,
        "utf8"
      );
      assert.equal(
        runSwarmCli(["task", "done", "t-test-1", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      const red = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
        cwd: repoRoot,
        env: VERIFY_ENV
      });
      assert.equal(red.status, 0, red.stdout || red.stderr);
      assert.equal(red.json?.pass, true);

      // Start second test-agent task (leaving red entry ok and files matching)
      assert.equal(
        runSwarmCli(["task", "start", "t-test-2", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      const runningTestFail = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(runningTestFail.status, 2);
      assert.equal(runningTestFail.json?.code, "E_RED_REQUIRED");
      assert.equal(runningTestFail.json?.rule, "R-007");
      assert.equal(runningTestFail.json?.details?.reason, "TEST_TASK_RUNNING");

      // Once t-test-2 is done, t-1 starts cleanly
      assert.equal(
        runSwarmCli(["task", "done", "t-test-2", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      const okStart = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(okStart.status, 0, okStart.stdout || okStart.stderr);
    }
  });

  test("AC-4 / TC-01: task done check 9 (E_NO_EVIDENCE) order, MISSING/NOT_OK/STALE reasons, and exemptions", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;

    const plan = makePlanObject({
      id: "01-demo",
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "normal",
          deps: [],
          acs: ["AC-1"]
        },
        {
          id: "t-noglobs",
          role: "code-agent",
          globs: [],
          weight: "normal",
          deps: [],
          acs: ["AC-1"]
        },
        {
          id: "t-1",
          role: "code-agent",
          globs: ["src/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: ["AC-1"]
        }
      ]
    });
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Exemption 1: builder with no globs reaches done with no green evidence
    assert.equal(
      runSwarmCli(["task", "start", "t-noglobs", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const noGlobDone = runSwarmCli(["task", "done", "t-noglobs", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(noGlobDone.status, 0, noGlobDone.stdout || noGlobDone.stderr);

    // Exemption 2: test-agent task reaches done with no green evidence (exercised inside seedRed)
    seedRed(repoRoot, tok);

    // Start builder t-1
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    // Check 8 (E_OUT_OF_SCOPE) runs before check 9 (E_NO_EVIDENCE)
    const strayPath = path.join(repoRoot, "stray.txt");
    fs.writeFileSync(strayPath, "out of scope\n", "utf8");
    const scopeFirst = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(scopeFirst.status, 2);
    assert.equal(scopeFirst.json?.code, "E_OUT_OF_SCOPE");
    fs.unlinkSync(strayPath);

    // Reason 1: MISSING
    const missingDone = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(missingDone.status, 2);
    assert.equal(missingDone.json?.code, "E_NO_EVIDENCE");
    assert.equal(missingDone.json?.rule, "R-001");
    assert.equal(missingDone.json?.details?.reason, "MISSING");

    // Reason 2: NOT_OK (run green verify while src/app.js still exports version 1 -> pass: false)
    const failGreen = runSwarmCli(["verify", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(failGreen.status, 0, failGreen.stdout || failGreen.stderr);
    assert.equal(failGreen.json?.pass, false);

    const notOkDone = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(notOkDone.status, 2);
    assert.equal(notOkDone.json?.code, "E_NO_EVIDENCE");
    assert.equal(notOkDone.json?.rule, "R-001");
    assert.equal(notOkDone.json?.details?.reason, "NOT_OK");

    // Reason 3: STALE (green passes, then edit src/app.js before task done)
    const green = seedGreen(repoRoot, tok);
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\nexport const edited = 1;\n", "utf8");
    const staleDone = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(staleDone.status, 2);
    assert.equal(staleDone.json?.code, "E_NO_EVIDENCE");
    assert.equal(staleDone.json?.rule, "R-001");
    assert.equal(staleDone.json?.details?.reason, "STALE");
    assert.match(staleDone.json?.details?.expected ?? "", /^sha256:[0-9a-f]{64}$/);
    assert.match(staleDone.json?.details?.actual ?? "", /^sha256:[0-9a-f]{64}$/);
    assert.notEqual(staleDone.json?.details?.expected, staleDone.json?.details?.actual);
    assert.equal(staleDone.json?.details?.expected, green.contentFp);

    // Re-verify -> task done succeeds
    const reGreen = runSwarmCli(["verify", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(reGreen.status, 0, reGreen.stdout || reGreen.stderr);
    assert.equal(reGreen.json?.pass, true);
    const okDone = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(okDone.status, 0, okDone.stdout || okDone.stderr);
  });

  test("AC-3, AC-4: close failure order ends with E_REVIEW_INVALID, E_NO_EVIDENCE, E_AC_UNTESTED, E_NO_LESSONS", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    commitFile(repoRoot, "drift.txt", "moved\n");
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Plan changed\n", "utf8");

    const res = runSwarmCli(["close", "--token", "0".repeat(64), "--json"], { cwd: repoRoot });
    assert.equal(res.status, 2);
    assert.equal(res.json?.code, "E_NOT_OWNER");

    const failures = res.json?.details?.failures ?? [];
    assert.deepEqual(
      failures.map((f) => f.code),
      [
        "E_NOT_OWNER",
        "E_PAUSED",
        "E_TASKS_OPEN",
        "E_HEAD_MOVED",
        "E_PLAN_CHANGED",
        "E_OUT_OF_SCOPE",
        "E_REVIEW_INVALID",
        "E_REVIEW_INVALID",
        "E_NO_EVIDENCE",
        "E_AC_UNTESTED",
        "E_NO_LESSONS"
      ]
    );

    const noEv = failures.find((f) => f.code === "E_NO_EVIDENCE");
    assert.equal(noEv?.rule, "R-001");
    assert.equal(noEv?.reason, "MISSING");

    const acUntested = failures.find((f) => f.code === "E_AC_UNTESTED");
    assert.equal(acUntested?.rule, "R-003");
    assert.deepEqual(acUntested?.missing, ["AC-1"]);

    const noLessons = failures[failures.length - 1];
    assert.equal(noLessons?.code, "E_NO_LESSONS");
    assert.equal(noLessons?.rule, "R-009");
    assert.equal(noLessons?.reason, "NO_HANDOVER");
  });

  test("AC-3, AC-4 / TC-01: close E_NO_EVIDENCE (MISSING, NOT_OK, STALE) and E_AC_UNTESTED (partial & zero runnable)", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== model).model;

    // 1. close E_NO_EVIDENCE MISSING and NOT_OK, plus E_AC_UNTESTED (partial and zero runnable)
    {
      const plan = makePlanObject({
        id: "01-demo",
        acs: [
          { id: "AC-1", ears: "WHEN one THE SYSTEM SHALL pass one." },
          { id: "AC-2", ears: "WHEN two THE SYSTEM SHALL pass two." }
        ],
        tasks: [
          {
            id: "t-test",
            role: "test-agent",
            globs: ["tests/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1", "AC-2"]
          }
        ]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      // Write a non-runnable support file only -> zero runnable files
      assert.equal(
        runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, "tests", "helper.mjs"), "export const h = 1;\n", "utf8");
      assert.equal(
        runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      for (const kind of ["spec", "quality"]) {
        assert.equal(
          runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status,
          0
        );
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\n", "utf8");
      }
      fs.writeFileSync(
        path.join(planDir, "handover.md"),
        "## Pitfalls & Lessons\n- test\nLessons: none — test\n",
        "utf8"
      );

      // Missing green evidence AND zero runnable files -> E_NO_EVIDENCE (MISSING) + E_AC_UNTESTED (all ACs)
      const missRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(missRes.status, 2);
      assert.equal(missRes.json?.code, "E_NO_EVIDENCE");
      const missFailures = missRes.json?.details?.failures ?? [];
      assert.deepEqual(missFailures.map((f) => f.code), ["E_NO_EVIDENCE", "E_AC_UNTESTED"]);
      assert.equal(missFailures[0].reason, "MISSING");
      assert.equal(missFailures[1].rule, "R-003");
      assert.deepEqual(missFailures[1].missing, ["AC-1", "AC-2"]);
    }

    // 2. close E_NO_EVIDENCE NOT_OK and E_AC_UNTESTED (partial AC missing)
    {
      const plan = makePlanObject({
        id: "01-demo",
        acs: [
          { id: "AC-1", ears: "WHEN one THE SYSTEM SHALL pass one." },
          { id: "AC-2", ears: "WHEN two THE SYSTEM SHALL pass two." }
        ],
        tasks: [
          {
            id: "t-test",
            role: "test-agent",
            globs: ["tests/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1", "AC-2"]
          }
        ]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      assert.equal(
        runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
      // Failing test referencing only AC-1
      const testFile = path.join(repoRoot, "tests", "partial.test.mjs");
      fs.writeFileSync(
        testFile,
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 2); });\n`,
        "utf8"
      );
      const failGreen = runSwarmCli(["verify", "--token", tok, "--json"], {
        cwd: repoRoot,
        env: VERIFY_ENV
      });
      assert.equal(failGreen.status, 0);
      assert.equal(failGreen.json?.pass, false);

      assert.equal(
        runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      for (const kind of ["spec", "quality"]) {
        assert.equal(
          runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status,
          0
        );
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\n", "utf8");
      }
      fs.writeFileSync(
        path.join(planDir, "handover.md"),
        "## Pitfalls & Lessons\n- test\nLessons: none — test\n",
        "utf8"
      );

      const notOkRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(notOkRes.status, 2);
      assert.equal(notOkRes.json?.code, "E_NO_EVIDENCE");
      const notOkFailures = notOkRes.json?.details?.failures ?? [];
      assert.deepEqual(notOkFailures.map((f) => f.code), ["E_NO_EVIDENCE", "E_AC_UNTESTED"]);
      assert.equal(notOkFailures[0].reason, "NOT_OK");
      assert.deepEqual(notOkFailures[1].missing, ["AC-2"]);
    }

    // 3. close E_NO_EVIDENCE STALE (sole failure)
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          {
            id: "t-test-1",
            role: "test-agent",
            globs: ["tests/a/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          },
          {
            id: "t-test-2",
            role: "test-agent",
            globs: ["tests/b/**"],
            weight: "normal",
            deps: [],
            acs: ["AC-1"]
          }
        ]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      assert.equal(
        runSwarmCli(["task", "start", "t-test-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.mkdirSync(path.join(repoRoot, "tests", "a"), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, "tests", "a", "ac1.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../../src/app.js";\ntest("AC-1", () => { assert.equal(version, 1); });\n`,
        "utf8"
      );
      assert.equal(
        runSwarmCli(["task", "done", "t-test-1", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      // Green verify at fp1
      const green = runSwarmCli(["verify", "--token", tok, "--json"], {
        cwd: repoRoot,
        env: VERIFY_ENV
      });
      assert.equal(green.status, 0);
      assert.equal(green.json?.pass, true);

      // Second test task adds a helper (changes contentFp to fp2, exempt from green check on done)
      assert.equal(
        runSwarmCli(["task", "start", "t-test-2", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.mkdirSync(path.join(repoRoot, "tests", "b"), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, "tests", "b", "helper.mjs"), "export const x = 2;\n", "utf8");
      assert.equal(
        runSwarmCli(["task", "done", "t-test-2", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );

      // Reviews bound to fp2 -> PASS; handover present -> ONLY green verify is STALE
      for (const kind of ["spec", "quality"]) {
        assert.equal(
          runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status,
          0
        );
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\n", "utf8");
      }
      fs.writeFileSync(
        path.join(planDir, "handover.md"),
        "## Pitfalls & Lessons\n- stale test\nLessons: none — stale test\n",
        "utf8"
      );

      const staleRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(staleRes.status, 2);
      assert.equal(staleRes.json?.code, "E_NO_EVIDENCE");
      assert.equal(staleRes.json?.rule, "R-001");
      const staleFailures = staleRes.json?.details?.failures ?? [];
      assert.equal(staleFailures.length, 1);
      assert.equal(staleFailures[0].reason, "STALE");
      assert.match(staleFailures[0].expected ?? "", /^sha256:[0-9a-f]{64}$/);
      assert.match(staleFailures[0].actual ?? "", /^sha256:[0-9a-f]{64}$/);
      assert.notEqual(staleFailures[0].expected, staleFailures[0].actual);
    }
  });

  test("AC-4: deferred ui finding — uiGlobs match only inside specDir requires no ui review, match outside specDir requires ui review", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;

    // 1. uiGlobs match ONLY inside specDir -> close succeeds without ui review
    {
      const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
        config: { uiGlobs: ["**/*.css", "**/*.html"] }
      });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;

      seedClosable(repoRoot, tok);
      fs.writeFileSync(path.join(specDir, "mockup.html"), "<h1>Spec Mockup</h1>\n", "utf8");

      const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(closed.status, 0, closed.stdout || closed.stderr);
      assert.equal(closed.json?.ok, true);
    }

    // 2. uiGlobs match outside specDir -> close requires ui review (E_REVIEW_INVALID kind: ui)
    {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
        config: { uiGlobs: ["**/*.css", "**/*.html"] }
      });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;

      seedRed(repoRoot, tok);
      assert.equal(
        runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.writeFileSync(path.join(repoRoot, "src", "view.html"), "<main>UI</main>\n", "utf8");
      seedGreen(repoRoot, tok);
      assert.equal(
        runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      seedClosable(repoRoot, tok);

      const res = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_REVIEW_INVALID");
      assert.ok(
        res.json?.details?.failures?.some(
          (f) => f.code === "E_REVIEW_INVALID" && f.kind === "ui" && f.reason === "MISSING"
        ),
        `expected missing ui review failure, got ${JSON.stringify(res.json)}`
      );
    }
  });
});
