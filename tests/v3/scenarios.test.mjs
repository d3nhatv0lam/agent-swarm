import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as abortCmd from "../../scripts/lib/cmd/abort.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { makeCmdCtx, makeMockIo, makeTempRepo, makeTestFirstRepo, runSwarmCli, seedClosable } from "./helpers.mjs";

describe("AC-9(a, b, c) / TC-07: v3 failure recovery scenarios", () => {
  test("AC-9(a): orchestrator death — start in child A, resume in child B rotates token and invalidates A", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);

    const startRes = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(startRes.status, 0, startRes.stderr || startRes.stdout);
    const oldToken = startRes.json.token;

    // Simulate a fresh orchestrator process resuming after session death
    const resumeRes = runSwarmCli(["resume", "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(resumeRes.status, 0, resumeRes.stderr || resumeRes.stdout);
    assert.equal(resumeRes.json.ok, true);
    assert.match(resumeRes.json.token, /^[0-9a-f]{64}$/);
    assert.notEqual(resumeRes.json.token, oldToken);
    assert.deepEqual(resumeRes.json.running, []);

    const oldClose = runSwarmCli(["close", "--token", oldToken, "--json"], { cwd: repoRoot });
    assert.equal(oldClose.status, 2);
    assert.equal(oldClose.json.code, "E_NOT_OWNER");

    const status = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(status.status, 0);
    assert.equal(status.json.active, true);
    assert.equal(status.json.runId, startRes.json.runId);
  });

  test("AC-9(b): contention — B resumes same harness, A close -> E_NOT_OWNER, B close succeeds", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);

    const aStart = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(aStart.status, 0, aStart.stderr || aStart.stdout);
    const tokA = aStart.json.token;

    const bResume = runSwarmCli(["resume", "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(bResume.status, 0, bResume.stderr || bResume.stdout);
    const tokB = bResume.json.token;
    assert.notEqual(tokB, tokA);

    const aClose = runSwarmCli(["close", "--token", tokA, "--json"], { cwd: repoRoot });
    assert.equal(aClose.status, 2);
    assert.equal(aClose.json.code, "E_NOT_OWNER");

    seedClosable(repoRoot, tokB);
    const bClose = runSwarmCli(["close", "--token", tokB, "--json"], { cwd: repoRoot });
    assert.equal(bClose.status, 0, bClose.stderr || bClose.stdout);
    assert.equal(bClose.json.ok, true);
    assert.equal(fs.existsSync(resolveRun(repoRoot).currentDir), false);
    assert.equal(fs.existsSync(path.join(planDir, "handover.md")), true);
  });

  test("AC-9(c): corrupt run.json recovered via human abort into _corrupt/", async (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);

    const paths = resolveRun(repoRoot);
    const rawCorrupt = Buffer.from('{"schema":"d3n-swarm/run@1","broken":', "utf8");
    fs.writeFileSync(paths.runFile, rawCorrupt);

    const status = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(status.status, 0);
    assert.equal(status.json.corrupt, true);

    const aborted = await abortCmd.abort(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["abort"]) }));
    assert.equal(aborted.exitCode, 0, JSON.stringify(aborted));
    assert.equal(aborted.result.ok, true);
    assert.match(aborted.result.archived, /\/_corrupt\/\d{8}T\d{6}Z$/);
    assert.equal(fs.existsSync(paths.currentDir), false);
    assert.deepEqual(
      fs.readFileSync(path.join(repoRoot, aborted.result.archived, "run.json")),
      rawCorrupt
    );
  });
});
