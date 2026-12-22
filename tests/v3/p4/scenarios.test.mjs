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
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  seedRed
} from "../helpers.mjs";

const VERIFY_ENV = { NODE_TEST_CONTEXT: undefined };

describe("P4 / v3.1 end-to-end failure-recovery scenarios", () => {
  test("TC-07(a): test-agent finishes -> builder starts and finishes without red/green deadlock -> verify green -> close", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== model).model;

    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);

    seedRed(repoRoot, tok);
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");
    assert.equal(
      runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    const green = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(green.status, 0, green.stdout || green.stderr);
    assert.equal(green.json?.pass, true);

    for (const kind of ["spec", "quality"]) {
      assert.equal(
        runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status,
        0
      );
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
    }
    fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- ok\nLessons: none - clean run\n", "utf8");

    const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closed.status, 0, closed.stdout || closed.stderr);
    assert.equal(closed.json?.ok, true);
  });

  test("TC-07(b): failing green verify records ok=false and blocks close with E_NO_EVIDENCE(NOT_OK)", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== model).model;

    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);

    seedRed(repoRoot, tok);
    assert.equal(runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    const badGreen = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(badGreen.status, 0);
    assert.equal(badGreen.json?.pass, false);
    assert.equal(readRun(paths).run.verify.ok, false);

    for (const kind of ["spec", "quality"]) {
      assert.equal(runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
    }
    fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- fail\nLessons: none - test\n", "utf8");

    const closeRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closeRes.status, 2);
    assert.equal(closeRes.json?.code, "E_NO_EVIDENCE");
    assert.equal(closeRes.json?.details?.failures?.[0]?.reason, "NOT_OK");
  });

  test("TC-07(d): green run, then reopen & edit -> close refuses E_NO_EVIDENCE(STALE), re-verify & re-review -> close succeeds", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const revModel = models.reviewer.find((e) => e.model !== model).model;

    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);

    seedRed(repoRoot, tok);
    assert.equal(runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    const green1 = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(green1.status, 0);
    assert.equal(green1.json?.pass, true);

    // Reopen t-1, edit src/app.js, finish t-1 without re-running verify
    assert.equal(runSwarmCli(["task", "reopen", "t-1", "--reason", "extra export", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    assert.equal(runSwarmCli(["task", "start", "t-1", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\nexport const extra = 1;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    for (const kind of ["spec", "quality"]) {
      assert.equal(runSwarmCli(["review", "start", kind, "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
    }
    fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- edit\nLessons: none - test\n", "utf8");

    const stale = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(stale.status, 2);
    assert.equal(stale.json?.code, "E_NO_EVIDENCE");
    assert.equal(stale.json?.rule, "R-001");
    assert.equal(stale.json?.details?.failures?.[0]?.reason, "STALE");

    // Re-verify -> close succeeds
    const green2 = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(green2.status, 0);
    assert.equal(green2.json?.pass, true);

    const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closed.status, 0, closed.stdout || closed.stderr);
    assert.equal(closed.json?.ok, true);
  });

  test("TC-07(f): task brief while PAUSED without a token succeeds, lists testFiles, and leaves rev unchanged", async (t) => {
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
    assert.deepEqual(brief.json?.testFiles, ["tests/seed.test.mjs"]);

    assert.equal(readRun(paths).run.rev, revBefore);
    assert.deepEqual(fs.readFileSync(paths.runFile), bytesBefore);
  });

  test("TC-07(g): uiGlobs match only inside the spec folder requires no ui review at close", (t) => {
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
