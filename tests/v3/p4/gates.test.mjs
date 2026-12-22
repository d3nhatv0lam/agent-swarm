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

describe("P4 / v3.1 gates: FIX_HINTS, RULE_OF, task start/done gates, close order & deferred ui finding", () => {
  test("RULE_OF and FIX_HINTS cover active v3.1 error codes and drop removed red/ac-untested codes", () => {
    const expectedRules = {
      E_NO_EVIDENCE: "R-001",
      E_TASKS_OPEN: "R-008",
      E_MODEL_DIVERSITY: "R-024",
      E_BAD_TASK_STATE: "R-036"
    };

    for (const [code, rule] of Object.entries(expectedRules)) {
      assert.equal(RULE_OF[code], rule, `RULE_OF.${code} must map to ${rule}`);
      assert.equal(typeof FIX_HINTS[code], "string", `FIX_HINTS.${code} must be a string`);
      assert.ok(FIX_HINTS[code].trim().length > 0, `FIX_HINTS.${code} must be non-empty`);
    }

    for (const removed of ["E_VACUOUS_TEST", "E_AC_UNTESTED", "E_RED_REQUIRED"]) {
      assert.equal(RULE_OF[removed], undefined, `RULE_OF.${removed} must be removed`);
      assert.equal(FIX_HINTS[removed], undefined, `FIX_HINTS.${removed} must be removed`);
    }
  });

  test("v3.1 task start & done enforce deps, model allowlist, HEAD, and scope without red/green verify deadlocks", (t) => {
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

    // t-1 blocked by open dep t-test -> E_DEPS_OPEN
    const depBlocked = runSwarmCli(
      ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(depBlocked.status, 2);
    assert.equal(depBlocked.json?.code, "E_DEPS_OPEN");

    // Finish t-test without verify --red
    seedRed(repoRoot, tok);

    // Invalid model still blocked -> E_MODEL_NOT_ALLOWED
    const badModel = runSwarmCli(
      ["task", "start", "t-1", "--model", "nonexistent:model-xyz", "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(badModel.status, 2);
    assert.equal(badModel.json?.code, "E_MODEL_NOT_ALLOWED");

    // Builder starts and finishes cleanly without verify (locking files and enforcing scope)
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    // Out of scope edit still refused on task done -> E_OUT_OF_SCOPE
    const strayPath = path.join(repoRoot, "stray.txt");
    fs.writeFileSync(strayPath, "out of scope\n", "utf8");
    const scopeFail = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(scopeFail.status, 2);
    assert.equal(scopeFail.json?.code, "E_OUT_OF_SCOPE");
    fs.unlinkSync(strayPath);

    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");
    const okDone = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(okDone.status, 0, okDone.stdout || okDone.stderr);
    const t1 = readRun(resolveRun(repoRoot)).run.tasks.find((x) => x.id === "t-1");
    assert.equal(t1.state, "done");
    assert.match(t1.files["src/app.js"], /^sha256:[0-9a-f]{64}$/);
  });

  test("AC-4: close failure order ends with E_REVIEW_INVALID, E_NO_EVIDENCE, E_NO_LESSONS", async (t) => {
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
        "E_NO_LESSONS"
      ]
    );

    const noEv = failures.find((f) => f.code === "E_NO_EVIDENCE");
    assert.equal(noEv?.rule, "R-001");
    assert.equal(noEv?.reason, "MISSING");

    const noLessons = failures[failures.length - 1];
    assert.equal(noLessons?.code, "E_NO_LESSONS");
    assert.equal(noLessons?.rule, "R-009");
    assert.equal(noLessons?.reason, "NO_HANDOVER");
  });

  test("AC-4 / TC-01: close E_NO_EVIDENCE covers MISSING, NOT_OK, and STALE", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== model).model;

    // 1. MISSING
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [{ id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      assert.equal(runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, "tests", "helper.mjs"), "export const h = 1;\n", "utf8");
      assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

      for (const kind of ["spec", "quality"]) {
        assert.equal(runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
      }
      fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- test\nLessons: none — test\n", "utf8");

      const missRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(missRes.status, 2);
      assert.equal(missRes.json?.code, "E_NO_EVIDENCE");
      assert.deepEqual(missRes.json?.details?.failures?.map((f) => [f.code, f.reason]), [["E_NO_EVIDENCE", "MISSING"]]);
    }

    // 2. NOT_OK
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [{ id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      assert.equal(runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, "tests", "failing.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 2); });\n`,
        "utf8"
      );
      const failGreen = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
      assert.equal(failGreen.status, 0);
      assert.equal(failGreen.json?.pass, false);

      assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      for (const kind of ["spec", "quality"]) {
        assert.equal(runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
      }
      fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- test\nLessons: none — test\n", "utf8");

      const notOkRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(notOkRes.status, 2);
      assert.equal(notOkRes.json?.code, "E_NO_EVIDENCE");
      assert.deepEqual(notOkRes.json?.details?.failures?.map((f) => [f.code, f.reason]), [["E_NO_EVIDENCE", "NOT_OK"]]);
    }

    // 3. STALE (sole failure)
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          { id: "t-test-1", role: "test-agent", globs: ["tests/a/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-test-2", role: "test-agent", globs: ["tests/b/**"], weight: "normal", deps: [], acs: ["AC-1"] }
        ]
      });
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const tok = started.json.token;
      const paths = resolveRun(repoRoot);

      assert.equal(runSwarmCli(["task", "start", "t-test-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.mkdirSync(path.join(repoRoot, "tests", "a"), { recursive: true });
      fs.writeFileSync(
        path.join(repoRoot, "tests", "a", "ac1.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../../src/app.js";\ntest("AC-1", () => { assert.equal(version, 1); });\n`,
        "utf8"
      );
      assert.equal(runSwarmCli(["task", "done", "t-test-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

      const green = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
      assert.equal(green.status, 0);
      assert.equal(green.json?.pass, true);

      assert.equal(runSwarmCli(["task", "start", "t-test-2", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.mkdirSync(path.join(repoRoot, "tests", "b"), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, "tests", "b", "helper.mjs"), "export const x = 2;\n", "utf8");
      assert.equal(runSwarmCli(["task", "done", "t-test-2", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

      for (const kind of ["spec", "quality"]) {
        assert.equal(runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
      }
      fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- stale test\nLessons: none — stale test\n", "utf8");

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
      assert.equal(runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.writeFileSync(path.join(repoRoot, "src", "view.html"), "<main>UI</main>\n", "utf8");
      seedGreen(repoRoot, tok);
      assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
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
