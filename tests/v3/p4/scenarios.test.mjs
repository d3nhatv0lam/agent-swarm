import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as ownerCmd from "../../../scripts/lib/cmd/owner.mjs";
import { loadModels } from "../../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  seedRed
} from "../helpers.mjs";

const VERIFY_ENV = { NODE_TEST_CONTEXT: undefined };

describe("P4 AC-7 / TC-07: end-to-end failure-recovery scenarios (a)–(g)", () => {
  test("AC-7 / TC-07(a): builder starts before red -> E_RED_REQUIRED, then after red it starts", (t) => {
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
          deps: [],
          acs: ["AC-1"]
        }
      ]
    });

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Builder starts before red -> E_RED_REQUIRED
    const blocked = runSwarmCli(
      ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(blocked.status, 2);
    assert.equal(blocked.json?.code, "E_RED_REQUIRED");
    assert.equal(blocked.json?.rule, "R-007");
    assert.equal(blocked.json?.details?.reason, "MISSING");

    // Author red test via test-agent and run verify --red
    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "tests", "ac1.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 2); });\n`,
      "utf8"
    );
    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const red = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(red.status, 0, red.stdout || red.stderr);
    assert.equal(red.json?.pass, true);

    // Builder now starts cleanly
    const ok = runSwarmCli(
      ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(ok.status, 0, ok.stdout || ok.stderr);
    assert.equal(ok.json?.ok, true);
  });

  test("AC-7 / TC-07(b): vacuous test -> E_VACUOUS_TEST and red entry recorded with ok: false", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;

    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "tests", "vacuous.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1 vacuous", () => { assert.equal(version, 1); });\n`,
      "utf8"
    );
    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    const red = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(red.status, 2);
    assert.equal(red.json?.code, "E_VACUOUS_TEST");
    assert.equal(red.json?.rule, "R-002");
    assert.deepEqual(red.json?.details?.files, ["tests/vacuous.test.mjs"]);

    const { run } = readRun(resolveRun(repoRoot));
    const redEntry = (run.verify ?? []).find((e) => e.mode === "red");
    assert.ok(redEntry, "red verify entry must be recorded even on E_VACUOUS_TEST");
    assert.equal(redEntry.ok, false);
    assert.equal(redEntry.exit, 1);

    // Builder remains blocked with NOT_OK
    const builderStart = runSwarmCli(
      ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(builderStart.status, 2);
    assert.equal(builderStart.json?.code, "E_RED_REQUIRED");
    assert.equal(builderStart.json?.details?.reason, "NOT_OK");
  });

  test("AC-7 / TC-07(c): unreferenced AC -> refused with E_AC_UNTESTED at verify --red and at close", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== model).model;

    const plan = makePlanObject({
      id: "01-demo",
      acs: [
        { id: "AC-1", ears: "WHEN one THE SYSTEM SHALL handle one." },
        { id: "AC-2", ears: "WHEN two THE SYSTEM SHALL handle two." }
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
    const testPath = path.join(repoRoot, "tests", "only-ac1.test.mjs");
    fs.writeFileSync(
      testPath,
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 2); });\n`,
      "utf8"
    );

    // 1. Refused at verify --red
    const red = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(red.status, 2);
    assert.equal(red.json?.code, "E_AC_UNTESTED");
    assert.equal(red.json?.rule, "R-003");
    assert.deepEqual(red.json?.details?.missing, ["AC-2"]);

    // 2. Make test pass green (still missing AC-2), complete task/reviews/handover, refused at close
    fs.writeFileSync(
      testPath,
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 1); });\n`,
      "utf8"
    );
    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const green = runSwarmCli(["verify", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(green.status, 0, green.stdout || green.stderr);
    assert.equal(green.json?.pass, true);

    for (const kind of ["spec", "quality"]) {
      assert.equal(
        runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\n", "utf8");
    }
    fs.writeFileSync(
      path.join(planDir, "handover.md"),
      "## Pitfalls & Lessons\n- ac untested\nLessons: none — test\n",
      "utf8"
    );

    const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closed.status, 2);
    assert.equal(closed.json?.code, "E_AC_UNTESTED");
    assert.equal(closed.json?.rule, "R-003");
    assert.ok(
      closed.json?.details?.failures?.some(
        (f) => f.code === "E_AC_UNTESTED" && f.rule === "R-003" && Array.isArray(f.missing) && f.missing.includes("AC-2")
      ),
      `expected E_AC_UNTESTED missing AC-2 at close, got ${JSON.stringify(closed.json)}`
    );
  });

  test("AC-7 / TC-07(d): green run, then builder edit -> E_NO_EVIDENCE(STALE), re-verify -> task done succeeds", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;

    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    seedRed(repoRoot, tok);
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    // Implement fix and verify green
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");
    const green1 = runSwarmCli(["verify", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(green1.status, 0, green1.stdout || green1.stderr);
    assert.equal(green1.json?.pass, true);

    // Edit after green -> task done refuses STALE
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\nexport const extra = 1;\n", "utf8");
    const stale = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(stale.status, 2);
    assert.equal(stale.json?.code, "E_NO_EVIDENCE");
    assert.equal(stale.json?.rule, "R-001");
    assert.equal(stale.json?.details?.reason, "STALE");

    // Re-verify -> task done succeeds
    const green2 = runSwarmCli(["verify", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(green2.status, 0, green2.stdout || green2.stderr);
    assert.equal(green2.json?.pass, true);

    const done = runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(done.status, 0, done.stdout || done.stderr);
    assert.equal(done.json?.ok, true);
  });

  test("AC-7 / TC-07(e): test task running -> E_RED_REQUIRED(TEST_TASK_RUNNING), passes once test task finishes", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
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

    // Start another test-agent task
    assert.equal(
      runSwarmCli(["task", "start", "t-test-2", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    const refused = runSwarmCli(
      ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(refused.status, 2);
    assert.equal(refused.json?.code, "E_RED_REQUIRED");
    assert.equal(refused.json?.rule, "R-007");
    assert.equal(refused.json?.details?.reason, "TEST_TASK_RUNNING");

    assert.equal(
      runSwarmCli(["task", "done", "t-test-2", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const startedBuilder = runSwarmCli(
      ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(startedBuilder.status, 0, startedBuilder.stdout || startedBuilder.stderr);
  });

  test("AC-7 / TC-07(f): task brief while PAUSED without a token succeeds and leaves rev unchanged", async (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    seedRed(repoRoot, tok);
    const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(paused.exitCode, 0);
    assert.equal(paused.result?.status, "PAUSED");

    const paths = resolveRun(repoRoot);
    const revBefore = readRun(paths).run.rev;
    const bytesBefore = fs.readFileSync(paths.runFile);

    const brief = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(brief.status, 0, brief.stdout || brief.stderr);
    assert.equal(brief.json?.ok, true);
    assert.equal(brief.json?.task, "t-1");
    assert.equal(brief.json?.redStatus, "ok");
    assert.deepEqual(brief.json?.redTests, ["tests/seed.test.mjs"]);

    assert.equal(readRun(paths).run.rev, revBefore);
    assert.deepEqual(fs.readFileSync(paths.runFile), bytesBefore);
  });

  test("AC-7 / TC-07(g): uiGlobs match only inside the spec folder requires no ui review at close", (t) => {
    const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
      config: { uiGlobs: ["**/*.css", "**/*.html"] }
    });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    seedClosable(repoRoot, tok);
    fs.writeFileSync(path.join(specDir, "diagram.html"), "<div>spec only</div>\n", "utf8");

    const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closed.status, 0, closed.stdout || closed.stderr);
    assert.equal(closed.json?.ok, true);

    const archivedRun = JSON.parse(
      fs.readFileSync(path.join(repoRoot, closed.json.archived, "run.json"), "utf8")
    );
    assert.equal(archivedRun.outcome, "closed");
    assert.equal(archivedRun.reviews.ui, undefined);
  });
});
