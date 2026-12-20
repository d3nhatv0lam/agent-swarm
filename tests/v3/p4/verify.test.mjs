import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { abort as runAbort } from "../../../scripts/lib/cmd/abort.mjs";
import { contentFp } from "../../../scripts/lib/git.mjs";
import { loadModels } from "../../../scripts/lib/models.mjs";
import { readRun, resolveRun, writeRun } from "../../../scripts/lib/run.mjs";
import { isPidAlive } from "../../../scripts/run-locked.mjs";
import {
  REPO_ROOT,
  SWARM_CLI,
  gitRun,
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

function writeRepoFile(repoRoot, relPath, content) {
  const full = path.join(repoRoot, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

function writeConfig(repoRoot, configObj) {
  const paths = resolveRun(repoRoot);
  fs.mkdirSync(paths.swarmDir, { recursive: true });
  const text = typeof configObj === "string" ? configObj : `${JSON.stringify(configObj, null, 2)}\n`;
  fs.writeFileSync(paths.configFile, text, "utf8");
}

function worktreeCount(repoRoot) {
  const res = gitRun(repoRoot, ["worktree", "list", "--porcelain"]);
  return res.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .length;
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

describe("AC-1, AC-2, AC-3 / TC-01, TC-02, TC-03, TC-05, TC-06: verify CLI", () => {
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

    writeConfig(repoRoot, { schema: "d3n-swarm/config@1", verify: {} });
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

  test("AC-1, AC-2 / TC-01: missing config.json allows green verify (schema default timeout) and refuses --red with E_USAGE; bad testFile refuses with E_USAGE", (t) => {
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
    assert.equal(runAfterGreen.verify.length, 1);
    assert.equal(runAfterGreen.verify[0].mode, "green");
    assert.equal(runAfterGreen.verify[0].ok, true);
    assert.equal(runAfterGreen.verify[0].exit, 0);
    assert.equal(runAfterGreen.verify[0].timedOut, false);
    assert.equal(runAfterGreen.verify[0].contentFp, expectedFp);

    // --red without config.json -> E_USAGE (exit 64)
    const redNoCfg = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(redNoCfg.status, 64);
    assert.equal(redNoCfg.json?.ok, false);
    assert.equal(redNoCfg.json?.code, "E_USAGE");

    // --red with missing testFile, 0 placeholders, 2 placeholders, or non-exact placeholder -> E_USAGE
    const badConfigs = [
      { schema: "d3n-swarm/config@1", verify: { test: [process.execPath, "--test"] } },
      {
        schema: "d3n-swarm/config@1",
        verify: { test: [process.execPath, "--test"], testFile: [process.execPath, "--test"] }
      },
      {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "--test"],
          testFile: [process.execPath, "--test", "{file}", "{file}"]
        }
      },
      {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "--test"],
          testFile: [process.execPath, "--test", "--file={file}"]
        }
      }
    ];
    for (const cfg of badConfigs) {
      writeConfig(repoRoot, cfg);
      const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
      assert.equal(res.status, 64, `expected E_USAGE for testFile=${JSON.stringify(cfg.verify.testFile)}`);
      assert.equal(res.json?.code, "E_USAGE");
    }
  });

  test("AC-1: failing green suite exits 0 with pass=false and replaces earlier green entry (one entry per mode)", (t) => {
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
          testFile: [process.execPath, "--test", "{file}"],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    // Failing green run: exit 0, pass: false, recorded with ok: false
    const failRes = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(failRes.status, 0);
    assert.equal(failRes.json?.ok, true);
    assert.equal(failRes.json?.mode, "green");
    assert.equal(failRes.json?.pass, false);
    assert.equal(failRes.json?.exit, 1);
    assert.equal(failRes.json?.timedOut, false);
    assert.equal(failRes.json?.treeChanged, false);

    let entries = readRun(paths).run.verify.filter((e) => e.mode === "green");
    assert.equal(entries.length, 1);
    assert.equal(entries[0].ok, false);
    assert.equal(entries[0].exit, 1);

    // Passing green run replaces previous green entry
    fs.writeFileSync(flagFile, "ok", "utf8");
    const passRes = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(passRes.status, 0);
    assert.equal(passRes.json?.pass, true);
    assert.equal(passRes.json?.exit, 0);

    entries = readRun(paths).run.verify.filter((e) => e.mode === "green");
    assert.equal(entries.length, 1);
    assert.equal(entries[0].ok, true);
    assert.equal(entries[0].exit, 0);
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
          testFile: [process.execPath, "--test", "{file}"],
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
    assert.equal(res.json?.mode, "green");
    assert.equal(res.json?.exit, 0);
    assert.equal(res.json?.timedOut, false);
    assert.equal(res.json?.treeChanged, true);
    assert.equal(res.json?.pass, false);
    assert.equal(res.json?.contentFp, fpBefore);

    const fpAfter = contentFp(repoRoot, {
      excludeDirs: [paths.swarmDir, specDir, "docs/LESSONS.md"]
    });
    assert.notEqual(fpAfter, fpBefore);

    const greenEntry = readRun(paths).run.verify.find((e) => e.mode === "green");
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
          testFile: [process.execPath, "--test", "{file}"],
          timeoutSec: 1
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const res = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(res.status, 0);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.mode, "green");
    assert.equal(res.json?.timedOut, true);
    assert.equal(res.json?.exit, 124);
    assert.equal(res.json?.pass, false);

    const entry = readRun(paths).run.verify.find((e) => e.mode === "green");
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
    // verifyCmd: ["git", "status"] refused by proc.mjs
    const repoGit = makeTestFirstRepo(t, {
      plan: makePlanObject({ verify: { test: ["git", "status"] } })
    });
    const { token: tokGit } = startRun(repoGit.repoRoot, repoGit.planRelDir);
    const gitRes = runVerify(repoGit.repoRoot, ["--token", tokGit, "--json"]);
    assert.notEqual(gitRes.status, 0);
    assert.equal(gitRes.json?.ok, false);

    // Pre-created symlink at verify-green.log refused (POSIX)
    if (process.platform === "win32") {
      t.skip("POSIX symlink log check skipped on win32");
      return;
    }
    const repoSym = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "-e", "console.log('should-not-write')"],
          testFile: [process.execPath, "--test", "{file}"],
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
          testFile: [process.execPath, "--test", "{file}"],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    // Start t-test so we can run task fail while verify is in flight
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

      // Concurrent second verify -> exit 73 E_LOCK_BUSY
      const second = runVerify(repoRoot, ["--token", token, "--json"]);
      assert.equal(second.status, 73);
      assert.equal(second.json?.ok, false);
      assert.equal(second.json?.code, "E_LOCK_BUSY");

      // Non-verify commands (status, task fail) are NOT blocked by verify.lock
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

    // Verify retried on E_STALE_REV and preserved task fail state
    const finalRun = readRun(paths).run;
    assert.equal(finalRun.rev, revBeforeVerify + 2);
    assert.equal(finalRun.tasks.find((x) => x.id === testTask.id).state, "failed");
    assert.equal(finalRun.verify.find((e) => e.mode === "green")?.ok, true);
  });

  test("AC-1 / TC-06: abort during long verify causes verify final write to return E_NO_RUN while archive stays intact", async (t) => {
    const scratch = makeTempDir(t, "swarm-verify-abort-");
    const started = path.join(scratch, "started");
    const release = path.join(scratch, "release");
    const gateScript = makeGateScript(scratch, started, release);

    const { repoRoot, planRelDir, planId } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, gateScript],
          testFile: [process.execPath, "--test", "{file}"],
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

  test("AC-2, AC-3 / TC-03: verify --red passes for failing AC test, removes worktree, and keeps one entry per mode", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    writeRepoFile(
      repoRoot,
      "tests/feature.test.mjs",
      [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { version } from '../src/app.js';",
        "test('AC-1: expects version 2', () => { assert.equal(version, 2); });"
      ].join("\n") + "\n"
    );

    const r1 = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(r1.status, 0, `verify --red failed: ${r1.stdout} ${r1.stderr}`);
    assert.equal(r1.json?.ok, true);
    assert.equal(r1.json?.mode, "red");
    assert.equal(r1.json?.pass, true);
    assert.deepEqual(r1.json?.files, ["tests/feature.test.mjs"]);
    assert.equal(typeof r1.json?.log, "string");
    assert.equal(worktreeCount(repoRoot), 1);

    // Second red run replaces the earlier red entry (TC-03)
    const r2 = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(r2.status, 0);
    assert.equal(worktreeCount(repoRoot), 1);

    const runAfterRed = readRun(paths).run;
    const redEntries = runAfterRed.verify.filter((e) => e.mode === "red");
    assert.equal(redEntries.length, 1);
    assert.equal(redEntries[0].ok, true);
    assert.equal(redEntries[0].exit, 0);
    assert.deepEqual(redEntries[0].files, ["tests/feature.test.mjs"]);

    // Green verify coexists with red entry (one per mode)
    const g1 = runVerify(repoRoot, ["--token", token, "--json"]);
    assert.equal(g1.status, 0);
    assert.equal(g1.json?.mode, "green");
    assert.equal(g1.json?.pass, false);
    const both = readRun(paths).run.verify;
    assert.equal(both.length, 2);
    assert.equal(both.filter((e) => e.mode === "red").length, 1);
    assert.equal(both.filter((e) => e.mode === "green").length, 1);
  });

  test("AC-2, AC-3 / TC-01: verify --red refuses vacuous tests (E_VACUOUS_TEST) and missing ACs (E_AC_UNTESTED), records entry in every case, and removes worktree", (t) => {
    const plan = makePlanObject({
      acs: [
        { id: "AC-1", ears: "WHEN x THE SYSTEM SHALL y.", rules: ["R-001"] },
        { id: "AC-2", ears: "WHEN a THE SYSTEM SHALL b.", rules: ["R-002"] }
      ]
    });
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    // TC-01: zero runnable files -> E_AC_UNTESTED listing all ACs, entry recorded with ok=false
    const emptyRed = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(emptyRed.status, 2);
    assert.equal(emptyRed.json?.ok, false);
    assert.equal(emptyRed.json?.code, "E_AC_UNTESTED");
    assert.equal(emptyRed.json?.rule, "R-003");
    assert.deepEqual(emptyRed.json?.details?.missing, ["AC-1", "AC-2"]);
    assert.equal(worktreeCount(repoRoot), 1);

    let redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.equal(redEntry?.ok, false);
    assert.deepEqual(redEntry?.files, []);

    // Partial coverage (only AC-1) -> E_AC_UNTESTED listing AC-2, entry recorded with ok=false
    writeRepoFile(
      repoRoot,
      "tests/ac1.test.mjs",
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('AC-1: fails at base', () => { assert.equal(1, 2); });\n"
    );
    const partialRed = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(partialRed.status, 2);
    assert.equal(partialRed.json?.code, "E_AC_UNTESTED");
    assert.deepEqual(partialRed.json?.details?.missing, ["AC-2"]);
    assert.equal(worktreeCount(repoRoot), 1);

    redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.equal(redEntry?.ok, false);
    assert.deepEqual(redEntry?.files, ["tests/ac1.test.mjs"]);

    // Add vacuous test for AC-2 -> E_VACUOUS_TEST, entry recorded with ok=false, exit=1
    writeRepoFile(
      repoRoot,
      "tests/ac2-vacuous.test.mjs",
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('AC-2: passes at base', () => { assert.equal(1, 1); });\n"
    );
    const vacRed = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(vacRed.status, 2);
    assert.equal(vacRed.json?.ok, false);
    assert.equal(vacRed.json?.code, "E_VACUOUS_TEST");
    assert.equal(vacRed.json?.rule, "R-002");
    assert.deepEqual(vacRed.json?.details?.files, ["tests/ac2-vacuous.test.mjs"]);
    assert.deepEqual(vacRed.json?.details?.missing, []);
    assert.deepEqual(vacRed.json?.details?.skipped, []);
    assert.equal(typeof vacRed.json?.details?.log, "string");
    assert.equal(worktreeCount(repoRoot), 1);

    redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.equal(redEntry?.ok, false);
    assert.equal(redEntry?.exit, 1);
    assert.deepEqual(redEntry?.files, ["tests/ac1.test.mjs", "tests/ac2-vacuous.test.mjs"]);
  });

  test("AC-2 / TC-02: verify --red copies support files, deletes deleted files, and skips maintenance test edits without AC ids", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      extraFiles: {
        "tests/old-helper.mjs": "export const OLD = true;\n",
        "tests/obsolete.test.mjs": "import { test } from 'node:test';\ntest('old', () => {});\n",
        "tests/legacy.test.mjs": "import { test } from 'node:test';\ntest('legacy passes', () => {});\n"
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    // Maintenance edit without AC id (passes at base) -> copied as support, not red-checked, not vacuous
    writeRepoFile(
      repoRoot,
      "tests/legacy.test.mjs",
      "import { test } from 'node:test';\ntest('legacy maintenance edit', () => {});\n"
    );
    // New support file
    writeRepoFile(repoRoot, "tests/new-helper.mjs", "export const NEW_SUPPORT = 42;\n");
    // Delete base test-glob files
    fs.unlinkSync(path.join(repoRoot, "tests", "old-helper.mjs"));
    fs.unlinkSync(path.join(repoRoot, "tests", "obsolete.test.mjs"));

    // New AC-1 test fails red ONLY when new-helper.mjs was copied AND old files were deleted in wt
    writeRepoFile(
      repoRoot,
      "tests/verify-wt.test.mjs",
      [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        "const dir = path.dirname(fileURLToPath(import.meta.url));",
        "test('AC-1: fails red only when support copied and deleted files removed', () => {",
        "  const supportOk = fs.existsSync(path.join(dir, 'new-helper.mjs')) &&",
        "    fs.readFileSync(path.join(dir, 'new-helper.mjs'), 'utf8').includes('NEW_SUPPORT = 42');",
        "  const deletedGone = !fs.existsSync(path.join(dir, 'old-helper.mjs')) &&",
        "    !fs.existsSync(path.join(dir, 'obsolete.test.mjs'));",
        "  if (supportOk && deletedGone) {",
        "    assert.fail('expected red failure at base');",
        "  }",
        "});"
      ].join("\n") + "\n"
    );

    const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(res.status, 0, `verify --red failed: ${res.stdout} ${res.stderr}`);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.pass, true);
    assert.deepEqual(res.json?.files, ["tests/verify-wt.test.mjs"]);
    assert.equal(worktreeCount(repoRoot), 1);

    const redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.equal(redEntry?.ok, true);
    assert.deepEqual(redEntry?.files, ["tests/verify-wt.test.mjs"]);
  });

  test("AC-2 / TC-02: timed-out red test records timedOut=true and is not treated as vacuous", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "--test"],
          testFile: [process.execPath, "{file}"],
          timeoutSec: 1
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    writeRepoFile(
      repoRoot,
      "tests/timeout-red.test.mjs",
      "// AC-1\nsetTimeout(() => process.exit(0), 10000);\n"
    );

    const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(res.status, 0, `timed-out red run should not be vacuous: ${res.stdout} ${res.stderr}`);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.pass, true);
    assert.deepEqual(res.json?.files, ["tests/timeout-red.test.mjs"]);
    assert.equal(worktreeCount(repoRoot), 1);

    const redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.equal(redEntry?.ok, true);
    assert.equal(redEntry?.timedOut, true);
    assert.equal(redEntry?.exit, 0);
  });

  test("AC-2 / TC-05: symlinked test file is skipped with ok=false and worktree removed", (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX symlink test");
      return;
    }
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const externalDir = makeTempDir(t, "swarm-ext-test-");
    const marker = path.join(externalDir, "executed");
    const extTest = path.join(externalDir, "ext.test.mjs");
    fs.writeFileSync(
      extTest,
      `// AC-1\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\nprocess.exit(1);\n`,
      "utf8"
    );

    // Valid red test covering AC-1 plus a symlinked test file
    writeRepoFile(
      repoRoot,
      "tests/real.test.mjs",
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('AC-1: real red', () => { assert.equal(1, 2); });\n"
    );
    fs.symlinkSync(extTest, path.join(repoRoot, "tests", "sym.test.mjs"));

    const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(worktreeCount(repoRoot), 1);
    assert.equal(fs.existsSync(marker), false, "symlinked test file must not execute");

    const redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.ok(redEntry, "red entry must be recorded");
    assert.equal(redEntry.ok, false);
    assert.deepEqual(redEntry.files, ["tests/real.test.mjs"]);

    assert.equal(res.status, 0);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.pass, false);
    assert.ok(Array.isArray(res.json?.skipped));
    assert.ok(res.json.skipped.includes("tests/sym.test.mjs"));
  });

  test("AC-2 / TC-05: committed symlinked tests directory at base refuses copy by containment", (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX symlink containment test");
      return;
    }
    const outsideDir = makeTempDir(t, "swarm-wt-escape-");
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);

    // Commit a symlinked `tests` directory at base before starting the run
    fs.symlinkSync(outsideDir, path.join(repoRoot, "tests"));
    gitRun(repoRoot, ["add", "tests"]);
    gitRun(repoRoot, ["commit", "-m", "commit symlinked tests dir"]);

    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    // Replace symlink with a real directory holding a regular test file in repoRoot;
    // in the base worktree `wt`, `wt/tests` is still the committed symlink to outsideDir.
    fs.unlinkSync(path.join(repoRoot, "tests"));
    writeRepoFile(
      repoRoot,
      "tests/escape.test.mjs",
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('AC-1: escape attempt', () => { assert.equal(1, 2); });\n"
    );

    const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(worktreeCount(repoRoot), 1);
    assert.equal(
      fs.existsSync(path.join(outsideDir, "escape.test.mjs")),
      false,
      "containment must refuse copying file outside worktree"
    );

    const redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.ok(redEntry, "red entry must be recorded");
    assert.equal(redEntry.ok, false);

    assert.equal(res.status, 0);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.pass, false);
    assert.ok(Array.isArray(res.json?.skipped));
    assert.ok(res.json.skipped.includes("tests/escape.test.mjs"));
  });

  test("AC-2 / TC-05: leading-dash test file -x.test.mjs is passed to testFile as ./-x.test.mjs", (t) => {
    const scratch = makeTempDir(t, "swarm-dash-arg-");
    const argLog = path.join(scratch, "arg.txt");
    const runner = path.join(scratch, "capture-arg.mjs");
    fs.writeFileSync(
      runner,
      [
        "import fs from 'node:fs';",
        `fs.writeFileSync(${JSON.stringify(argLog)}, String(process.argv[2] ?? ''), 'utf8');`,
        "process.exit(1);"
      ].join("\n"),
      "utf8"
    );

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "--test"],
          testFile: [process.execPath, runner, "{file}"],
          timeoutSec: 30
        }
      }
    });
    const { token } = startRun(repoRoot, planRelDir);

    writeRepoFile(repoRoot, "-x.test.mjs", "// AC-1\n");

    const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(res.status, 0, `verify --red for -x.test.mjs failed: ${res.stdout} ${res.stderr}`);
    assert.equal(res.json?.pass, true);
    assert.deepEqual(res.json?.files, ["-x.test.mjs"]);
    assert.equal(fs.readFileSync(argLog, "utf8"), "./-x.test.mjs");
    assert.equal(worktreeCount(repoRoot), 1);
  });

  test("AC-2 / TC-06: test runner crash mid-red still removes temporary worktree", (t) => {
    const crashScript =
      process.platform === "win32"
        ? "process.exit(2)"
        : "process.kill(process.pid, 'SIGKILL')";
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "--test"],
          testFile: [process.execPath, "-e", crashScript, "{file}"],
          timeoutSec: 30
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    writeRepoFile(repoRoot, "tests/crash.test.mjs", "// AC-1\n");

    const res = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(res.status, 0);
    assert.equal(res.json?.pass, true);
    assert.equal(worktreeCount(repoRoot), 1);

    const redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.ok(redEntry);
    assert.equal(redEntry.ok, true);

    // Also verify missing runner executable (ENOENT -> 127) cleans up the worktree
    writeConfig(repoRoot, {
      schema: "d3n-swarm/config@1",
      verify: {
        test: [process.execPath, "--test"],
        testFile: [path.join(makeTempDir(t, "swarm-missing-bin-"), "no-such-runner"), "{file}"],
        timeoutSec: 30
      }
    });
    const resMissing = runVerify(repoRoot, ["--red", "--token", token, "--json"]);
    assert.equal(resMissing.status, 0);
    assert.equal(worktreeCount(repoRoot), 1);
  });
});
