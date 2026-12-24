import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { abort as runAbort } from "../../../scripts/lib/cmd/abort.mjs";
import { contentFp } from "../../../scripts/lib/git.mjs";
import { loadModels } from "../helpers.mjs";
import { readRun, resolveRun, writeRun } from "../../../scripts/lib/run.mjs";
import { isPidAlive } from "../../../scripts/lib/lock.mjs";
import {
  REPO_ROOT,
  SWARM_CLI,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTempDir,
  makeTestFirstRepo,
  runSwarmCli
} from "../helpers.mjs";

function runCli(repoRoot, args, extraEnv = {}) {
  return runSwarmCli(args, {
    cwd: repoRoot,
    env: { NODE_TEST_CONTEXT: undefined, ...extraEnv }
  });
}

function runVerify(repoRoot, args = [], extraEnv = {}) {
  return runCli(repoRoot, ["verify", ...args], extraEnv);
}

function spawnVerifyAsync(repoRoot, args = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [SWARM_CLI, "verify", ...args], {
    cwd: repoRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    stdout += d;
  });
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => {
      let json = null;
      const trimmed = stdout.trim();
      if (trimmed.startsWith("{")) {
        try {
          json = JSON.parse(trimmed);
        } catch {}
      }
      resolve({ status, stdout, stderr, json });
    });
  });
  return { child, done };
}

async function waitForFile(filePath, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for marker file: ${filePath}`);
}

async function waitUntil(predicate, timeoutMs = 2000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

function startRun(repoRoot, planRelDir) {
  const res = runCli(repoRoot, ["start", planRelDir, "--as", "claude", "--json"]);
  assert.equal(res.status, 0, `start failed: ${res.stdout} ${res.stderr}`);
  return { token: res.json.token, runId: res.json.runId };
}

function writeConfig(repoRoot, configObj) {
  const paths = resolveRun(repoRoot);
  fs.mkdirSync(paths.swarmDir, { recursive: true });
  const text = typeof configObj === "string" ? configObj : `${JSON.stringify(configObj, null, 2)}\n`;
  fs.writeFileSync(paths.configFile, text, "utf8");
}

function makeGateScript(dir, startedMarker, releaseMarker) {
  const scriptPath = path.join(dir, "gate-verify.mjs");
  fs.writeFileSync(
    scriptPath,
    [
      "import fs from 'node:fs';",
      `const started = ${JSON.stringify(startedMarker)};`,
      `const release = ${JSON.stringify(releaseMarker)};`,
      "fs.writeFileSync(started, String(process.pid), 'utf8');",
      "const deadline = Date.now() + 15000;",
      "const iv = setInterval(() => {",
      "  if (fs.existsSync(release)) { clearInterval(iv); process.exit(0); }",
      "  if (Date.now() > deadline) { clearInterval(iv); process.exit(1); }",
      "}, 20);"
    ].join("\n"),
    "utf8"
  );
  return scriptPath;
}

describe("AC-1 / TC-01, TC-03, TC-05, TC-06: verify CLI (v3.1 green-only)", () => {
  test("AC-1 / TC-05: verify enforces exact check order E_NO_RUN -> E_NOT_OWNER -> E_PAUSED -> E_PLAN_CHANGED -> E_PLAN_INVALID -> E_LOCK_BUSY", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);

    // 1. E_NO_RUN
    const noRun = runVerify(repoRoot, ["--token", "a".repeat(64), "--json"]);
    assert.equal(noRun.status, 2);
    assert.equal(noRun.json?.ok, false);
    assert.equal(noRun.json?.code, "E_NO_RUN");

    const { token } = startRun(repoRoot, planRelDir);
    const validConfigText = fs.readFileSync(paths.configFile, "utf8");
    const origPlanMd = fs.readFileSync(path.join(planDir, "plan.md"), "utf8");

    // Set PAUSED + mutated plan + invalid config + live verify.lock all at once
    const { run } = readRun(paths);
    writeRun(paths, { ...run, status: "PAUSED" }, run.rev);
    fs.writeFileSync(path.join(planDir, "plan.md"), `${origPlanMd}\nmutated\n`, "utf8");
    writeConfig(repoRoot, "{invalid json");
    const verifyLock = path.join(paths.currentDir, "verify.lock");
    fs.writeFileSync(
      verifyLock,
      JSON.stringify({ pid: process.pid, host: os.hostname(), token: "live", at: new Date().toISOString() }),
      "utf8"
    );

    // 2. E_NOT_OWNER beats E_PAUSED, E_PLAN_CHANGED, E_PLAN_INVALID, E_LOCK_BUSY
    const notOwner = runVerify(repoRoot, ["--token", "0".repeat(64), "--json"]);
    assert.equal(notOwner.status, 2);
    assert.equal(notOwner.json?.code, "E_NOT_OWNER");

    // 3. E_PAUSED beats E_PLAN_CHANGED, E_PLAN_INVALID, E_LOCK_BUSY
    const paused = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(paused.status, 2);
    assert.equal(paused.json?.code, "E_PAUSED");

    // 4. Unpause -> E_PLAN_CHANGED beats E_PLAN_INVALID, E_LOCK_BUSY
    const r2 = readRun(paths).run;
    writeRun(paths, { ...r2, status: "ACTIVE" }, r2.rev);
    const planChanged = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(planChanged.status, 2);
    assert.equal(planChanged.json?.code, "E_PLAN_CHANGED");

    // 5. Restore plan.md -> E_PLAN_INVALID beats E_LOCK_BUSY (also check schema-invalid config)
    fs.writeFileSync(path.join(planDir, "plan.md"), origPlanMd, "utf8");
    const badJsonCfg = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(badJsonCfg.status, 2);
    assert.equal(badJsonCfg.json?.code, "E_PLAN_INVALID");

    writeConfig(repoRoot, { schema: "d3n-swarm/config@1", unknownField: true });
    const badSchemaCfg = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(badSchemaCfg.status, 2);
    assert.equal(badSchemaCfg.json?.code, "E_PLAN_INVALID");

    // 6. Restore valid config -> E_LOCK_BUSY (exit 73)
    writeConfig(repoRoot, validConfigText);
    const busy = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(busy.status, 73);
    assert.equal(busy.json?.ok, false);
    assert.equal(busy.json?.code, "E_LOCK_BUSY");
  });

  test("AC-1 / TC-01: missing config.json allows green verify (schema default timeout) and removed --red flag refuses with E_USAGE", (t) => {
    const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
      config: null,
      plan: makePlanObject({
        verify: { test: [process.execPath, "-e", "console.log('no-config-green')"] }
      })
    });
    const paths = resolveRun(repoRoot);
    assert.equal(fs.existsSync(paths.configFile), false);

    const { token } = startRun(repoRoot, planRelDir);
    const expectedFp = contentFp(repoRoot, {
      excludeDirs: [paths.swarmDir, specDir, "docs/LESSONS.md"]
    });

    // Green succeeds with no config.json
    const green = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(green.status, 0, `green verify failed: ${green.stdout} ${green.stderr}`);
    assert.equal(green.json?.ok, true);
    assert.equal(green.json?.mode, "green");
    assert.equal(green.json?.pass, true);
    assert.equal(green.json?.exit, 0);
    assert.equal(green.json?.timedOut, false);
    assert.equal(green.json?.treeChanged, false);
    assert.equal(green.json?.contentFp, expectedFp);
    assert.equal(typeof green.json?.log, "string");
    const logPath = path.join(paths.currentDir, "orchestrator", "verify-green.log");
    assert.equal(fs.existsSync(logPath), true);
    assert.match(fs.readFileSync(logPath, "utf8"), /no-config-green/);

    const runAfterGreen = readRun(paths).run;
    assert.equal(runAfterGreen.verify.ok, true);
    assert.equal(runAfterGreen.verify.exit, 0);
    assert.equal(runAfterGreen.verify.timedOut, false);
    assert.equal(runAfterGreen.verify.contentFp, expectedFp);

    // Removed --red flag -> E_USAGE (exit 64)
    const redRemoved = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(redRemoved.status, 64);
    assert.equal(redRemoved.json?.ok, false);
    assert.equal(redRemoved.json?.code, "E_USAGE");
  });

  test("AC-1: failing green suite exits 0 with pass=false and replaces run.verify object", (t) => {
    const scratch = makeTempDir(t, "swarm-verify-toggle-");
    const flagFile = path.join(scratch, "should-pass");
    const script = path.join(scratch, "toggle.mjs");
    fs.writeFileSync(
      script,
      `import fs from "node:fs"; process.exit(fs.existsSync(${JSON.stringify(flagFile)}) ? 0 : 1);\n`,
      "utf8"
    );

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, script],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const failRes = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(failRes.status, 0);
    assert.equal(failRes.json?.ok, true);
    assert.equal(failRes.json?.pass, false);
    assert.equal(failRes.json?.exit, 1);
    assert.equal(failRes.json?.timedOut, false);
    assert.equal(failRes.json?.treeChanged, false);

    let entry = readRun(paths).run.verify;
    assert.equal(entry.ok, false);
    assert.equal(entry.exit, 1);

    fs.writeFileSync(flagFile, "ok", "utf8");
    const passRes = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(passRes.status, 0);
    assert.equal(passRes.json?.pass, true);
    assert.equal(passRes.json?.exit, 0);

    entry = readRun(paths).run.verify;
    assert.equal(entry.ok, true);
    assert.equal(entry.exit, 0);
  });

  test("AC-1 / TC-06: verify writing an untracked file sets treeChanged=true, pass=false, and records fpBefore with ok=false", (t) => {
    const scratch = makeTempDir(t, "swarm-verify-mutate-");
    const mutateScript = path.join(scratch, "mutate.mjs");
    fs.writeFileSync(
      mutateScript,
      'import fs from "node:fs";\nfs.writeFileSync("src/mutated-during-verify.js", "export const x = 1;\\n", "utf8");\n',
      "utf8"
    );

    const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, mutateScript],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);
    const fpBefore = contentFp(repoRoot, {
      excludeDirs: [paths.swarmDir, specDir, "docs/LESSONS.md"]
    });

    const res = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(res.status, 0);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.exit, 0);
    assert.equal(res.json?.timedOut, false);
    assert.equal(res.json?.treeChanged, true);
    assert.equal(res.json?.pass, false);
    assert.equal(res.json?.contentFp, fpBefore);

    const fpAfter = contentFp(repoRoot, {
      excludeDirs: [paths.swarmDir, specDir, "docs/LESSONS.md"]
    });
    assert.notEqual(fpAfter, fpBefore);

    const greenEntry = readRun(paths).run.verify;
    assert.equal(greenEntry.ok, false);
    assert.equal(greenEntry.exit, 0);
    assert.equal(greenEntry.contentFp, fpBefore);
  });

  test("AC-1 / TC-06: green verify timeout kills grandchild process (Linux), returns exit 124, timedOut=true, pass=false", async (t) => {
    const scratch = makeTempDir(t, "swarm-verify-to-");
    const pidFile = path.join(scratch, "gc.pid");
    const slowScript = path.join(scratch, "slow-grandchild.mjs");
    fs.writeFileSync(
      slowScript,
      [
        "import { spawn } from 'node:child_process';",
        "import fs from 'node:fs';",
        `const pidFile = ${JSON.stringify(pidFile)};`,
        "const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });",
        "fs.writeFileSync(pidFile + '.tmp', String(gc.pid), 'utf8');",
        "fs.renameSync(pidFile + '.tmp', pidFile);",
        "setInterval(() => {}, 10000);"
      ].join("\n"),
      "utf8"
    );

    let gcPid = null;
    t.after(() => {
      if (Number.isInteger(gcPid) && gcPid > 0) {
        try {
          process.kill(gcPid, "SIGKILL");
        } catch {}
      }
    });

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, slowScript],
          timeoutSec: 1
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const res = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(res.status, 0);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.timedOut, true);
    assert.equal(res.json?.exit, 124);
    assert.equal(res.json?.pass, false);

    const entry = readRun(paths).run.verify;
    assert.equal(entry.ok, false);
    assert.equal(entry.timedOut, true);
    assert.equal(entry.exit, 124);

    if (process.platform !== "win32") {
      assert.equal(fs.existsSync(pidFile), true, "expected slow script to record grandchild pid");
      gcPid = Number(fs.readFileSync(pidFile, "utf8").trim());
      assert.ok(Number.isInteger(gcPid) && gcPid > 0);
      const dead = await waitUntil(() => !isPidAlive(gcPid), 2000, 25);
      assert.equal(dead, true, `grandchild pid ${gcPid} should be dead after verify timeout`);
    }
  });

  test("AC-1 / TC-05: verify refuses git verifyCmd and symlinked verify-green.log", (t) => {
    const repoGit = makeTestFirstRepo(t, {
      plan: makePlanObject({ verify: { test: ["git", "status"] } })
    });
    const { token: tokGit } = startRun(repoGit.repoRoot, repoGit.planRelDir);
    const gitRes = runVerify(repoGit.repoRoot, ["--token", tokGit, "--json"]);
    assert.notEqual(gitRes.status, 0);
    assert.equal(gitRes.json?.ok, false);

    if (process.platform === "win32") {
      t.skip("POSIX symlink log check skipped on win32");
      return;
    }
    const repoSym = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "-e", "console.log('should-not-write')"],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoSym.repoRoot);
    const { token: tokSym } = startRun(repoSym.repoRoot, repoSym.planRelDir);
    const external = path.join(makeTempDir(t, "swarm-log-target-"), "target.log");
    fs.writeFileSync(external, "untouched\n", "utf8");
    fs.symlinkSync(external, path.join(paths.currentDir, "orchestrator", "verify-green.log"));

    const symRes = runVerify(repoSym.repoRoot, ["--token", tokSym, "--json"]);
    assert.notEqual(symRes.status, 0);
    assert.equal(symRes.json?.ok, false);
    assert.equal(fs.readFileSync(external, "utf8"), "untouched\n");
  });

  test("AC-1 / TC-03: concurrent verify returns exit 73 E_LOCK_BUSY while task fail succeeds and verify retries on E_STALE_REV", async (t) => {
    const scratch = makeTempDir(t, "swarm-verify-conc-");
    const started = path.join(scratch, "started");
    const release = path.join(scratch, "release");
    const gateScript = makeGateScript(scratch, started, release);

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, gateScript],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const models = loadModels(REPO_ROOT);
    const testTask = readRun(paths).run.tasks.find((x) => x.role === "test-agent");
    const testModel = models.weights[testTask.weight][0].model;
    const startTask = runCli(repoRoot, [
      "task",
      "start",
      testTask.id,
      "--model",
      testModel,
      "--token",
      token,
      "--json"
    ]);
    assert.equal(startTask.status, 0, `task start failed: ${startTask.stdout} ${startTask.stderr}`);
    const revBeforeVerify = readRun(paths).run.rev;

    const first = spawnVerifyAsync(repoRoot, ["--token", token, "--json"]);
    try {
      await waitForFile(started);

      const second = runVerify(repoRoot, ["--token", token, "--json"]);
      assert.equal(second.status, 73);
      assert.equal(second.json?.ok, false);
      assert.equal(second.json?.code, "E_LOCK_BUSY");

      const st = runCli(repoRoot, ["status", "--json"]);
      assert.equal(st.status, 0);

      const failTask = runCli(repoRoot, [
        "task",
        "fail",
        testTask.id,
        "--exit",
        "quota",
        "--token",
        token,
        "--json"
      ]);
      assert.equal(failTask.status, 0, `task fail during verify failed: ${failTask.stdout} ${failTask.stderr}`);
      assert.equal(readRun(paths).run.rev, revBeforeVerify + 1);
    } finally {
      fs.writeFileSync(release, "go", "utf8");
    }

    const firstRes = await first.done;
    assert.equal(firstRes.status, 0, `first verify failed: ${firstRes.stdout} ${firstRes.stderr}`);
    assert.equal(firstRes.json?.ok, true);
    assert.equal(firstRes.json?.pass, true);

    const finalRun = readRun(paths).run;
    assert.equal(finalRun.rev, revBeforeVerify + 2);
    assert.equal(finalRun.tasks.find((x) => x.id === testTask.id).state, "failed");
    assert.equal(finalRun.verify?.ok, true);
  });

  test("AC-1 / TC-06: abort during long verify causes verify final write to return E_NO_RUN while archive stays intact", { skip: process.platform === "win32" && "Windows cannot move a folder with an open log; abort then answers E_ARCHIVE_FAILED" }, async (t) => {
    const scratch = makeTempDir(t, "swarm-verify-abort-");
    const started = path.join(scratch, "started");
    const release = path.join(scratch, "release");
    const gateScript = makeGateScript(scratch, started, release);

    const { repoRoot, planRelDir, planId } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, gateScript],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const first = spawnVerifyAsync(repoRoot, ["--token", token, "--json"]);
    let archivedRel;
    try {
      await waitForFile(started);
      const abortRes = await runAbort(
        ["--json"],
        makeCmdCtx(repoRoot, { io: makeMockIo([planId], { isTTY: true }) })
      );
      assert.equal(abortRes.exitCode, 0, `abort failed: ${JSON.stringify(abortRes.result)}`);
      archivedRel = abortRes.result.archived;
      assert.equal(fs.existsSync(paths.currentDir), false);
    } finally {
      fs.writeFileSync(release, "go", "utf8");
    }

    const firstRes = await first.done;
    assert.equal(firstRes.status, 2);
    assert.equal(firstRes.json?.ok, false);
    assert.equal(firstRes.json?.code, "E_NO_RUN");

    assert.equal(fs.existsSync(paths.currentDir), false, "verify must not recreate current/");
    const archivedRun = JSON.parse(
      fs.readFileSync(path.join(repoRoot, archivedRel, "run.json"), "utf8")
    );
    assert.equal(archivedRun.outcome, "aborted");
  });
});
