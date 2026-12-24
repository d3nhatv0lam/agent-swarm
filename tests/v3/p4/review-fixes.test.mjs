import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as amendCmd from "../../../scripts/lib/cmd/amend.mjs";
import * as ownerCmd from "../../../scripts/lib/cmd/owner.mjs";
import { loadModels } from "../helpers.mjs";
import { readRun, resolveRun, writeRun } from "../../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  SWARM_CLI,
  commitFile,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTempDir,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable
} from "../helpers.mjs";

function runCli(repoRoot, args, extraEnv = {}) {
  return runSwarmCli(args, {
    cwd: repoRoot,
    env: { NODE_TEST_CONTEXT: undefined, ...extraEnv }
  });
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

function startRun(repoRoot, planRelDir) {
  const res = runCli(repoRoot, ["start", planRelDir, "--as", "claude", "--json"]);
  assert.equal(res.status, 0, `start failed: ${res.stdout} ${res.stderr}`);
  return { token: res.json.token, runId: res.json.runId };
}

describe("P4 / v3.1 review-fixes: evidence lifetime, snapshot integrity, and timer cap", () => {
  test("AC-4: risky plan amend changing verify.test clears run.verify to null and close refuses E_NO_EVIDENCE (MISSING)", async (t) => {
    const { repoRoot, planDir, planRelDir, planId } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    seedClosable(repoRoot, token);
    assert.equal(readRun(paths).run.verify?.ok, true, "precondition: green verify evidence must exist before amend");

    const planPath = path.join(planDir, "plan.json");
    const planObj = JSON.parse(fs.readFileSync(planPath, "utf8"));
    planObj.verify = { test: [process.execPath, "-e", "process.exit(0)"] };
    fs.writeFileSync(planPath, `${JSON.stringify(planObj, null, 2)}\n`, "utf8");

    const amendRes = await amendCmd.amend(
      ["--reason", "change verify.test", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo([planId, planId]) })
    );
    assert.equal(amendRes.exitCode, 0, JSON.stringify(amendRes));
    assert.equal(amendRes.result?.ok, true);
    assert.equal(amendRes.result?.human, true);

    const afterAmend = readRun(paths).run;
    assert.equal(afterAmend.verify, null);

    const models = loadModels(REPO_ROOT);
    const builderModels = new Set(
      afterAmend.tasks
        .filter((task) => (task.role === "code-agent" || task.role === "docs-agent") && task.model)
        .map((task) => task.model)
    );
    const revEntry = models.reviewer.find((e) => !builderModels.has(e.model));
    assert.ok(revEntry, "expected a diverse reviewer model");

    for (const kind of afterAmend.requiredReviews) {
      const revRes = runCli(repoRoot, [
        "review",
        "start",
        kind,
        "--model",
        revEntry.model,
        "--token",
        token,
        "--json"
      ]);
      assert.equal(revRes.status, 0, `review start ${kind} failed: ${revRes.stdout} ${revRes.stderr}`);
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
    }

    const closeRes = runCli(repoRoot, ["close", "--token", token, "--json"]);
    assert.equal(closeRes.status, 2);
    assert.equal(closeRes.json?.ok, false);
    assert.equal(closeRes.json?.code, "E_NO_EVIDENCE");
    assert.equal(closeRes.json?.rule, "R-001");
    const failures = closeRes.json?.details?.failures ?? [];
    assert.ok(
      failures.some((f) => f.code === "E_NO_EVIDENCE" && f.rule === "R-001" && f.reason === "MISSING"),
      `expected E_NO_EVIDENCE (MISSING) in failures, got ${JSON.stringify(failures)}`
    );
  });

  test("v3.1: safe plan amend editing plan.md preserves run.verify", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    seedClosable(repoRoot, token);
    const verifyBefore = readRun(paths).run.verify;
    assert.equal(verifyBefore?.ok, true, "precondition: verify evidence must exist before amend");

    fs.writeFileSync(path.join(planDir, "plan.md"), "# Demo Plan\n\nSafe prose update.\n", "utf8");

    const amendRes = runCli(repoRoot, [
      "plan",
      "amend",
      "--reason",
      "prose update",
      "--token",
      token,
      "--json"
    ]);
    assert.equal(amendRes.status, 0, amendRes.stdout || amendRes.stderr);
    assert.equal(amendRes.json?.ok, true);
    assert.equal(amendRes.json?.human, false);
    assert.deepEqual(readRun(paths).run.verify, verifyBefore);
  });

  test("a safe amend drops the green result when it takes a new test command from the config", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);
    seedClosable(repoRoot, token);
    const test = [process.execPath, "-e", "process.exit(1)"];
    const config = fs.existsSync(paths.configFile) ? JSON.parse(fs.readFileSync(paths.configFile, "utf8")) : { schema: "d3n-swarm/config@1" };
    fs.writeFileSync(paths.configFile, JSON.stringify({ ...config, verify: { test } }), "utf8");
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Demo Plan\n\nSafe prose update.\n", "utf8");

    const res = runCli(repoRoot, ["plan", "amend", "--reason", "prose update", "--token", token, "--json"]);
    assert.equal(res.json?.human, false, res.stdout);
    const { run } = readRun(paths);
    assert.deepEqual(run.verifyCmd, test);
    assert.equal(run.verify, null, "the old command proves nothing about the new one");
  });

  test("AC-4: resume from PAUSED that rebases base to HEAD clears run.verify to null", async (t) => {
    const { repoRoot, planRelDir, planId } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    seedClosable(repoRoot, token);
    assert.equal(readRun(paths).run.verify?.ok, true, "precondition: verify evidence must exist before rebase");

    const paused = await ownerCmd.pause(
      ["--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo([planId]) })
    );
    assert.equal(paused.exitCode, 0, JSON.stringify(paused));

    const oldBase = readRun(paths).run.base;
    const newHead = commitFile(repoRoot, "side-commit.txt", "hello\n");

    const resumed = await ownerCmd.resume(
      ["--as", "claude", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo([planId, "y"]) })
    );
    assert.equal(resumed.exitCode, 0, JSON.stringify(resumed));
    assert.equal(resumed.result?.ok, true);

    const afterRebase = readRun(paths).run;
    assert.equal(afterRebase.status, "ACTIVE");
    assert.equal(afterRebase.base, newHead);
    assert.deepEqual(afterRebase.reviews, {});
    assert.equal(afterRebase.amendments[afterRebase.amendments.length - 1]?.rebasedFrom, oldBase);
    assert.equal(afterRebase.verify, null);
  });

  test("AC-1, AC-4 / TC-03: green verify during which plan is amended exits 2 with E_PLAN_CHANGED and records nothing", async (t) => {
    const scratch = makeTempDir(t, "swarm-verify-mid-amend-");
    const started = path.join(scratch, "started");
    const release = path.join(scratch, "release");
    const gateScript = makeGateScript(scratch, started, release);

    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, {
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
    try {
      await waitForFile(started);
      fs.writeFileSync(path.join(planDir, "plan.md"), "# Demo Plan\n\nAmended mid-verify.\n", "utf8");
      const amendRes = runCli(repoRoot, [
        "plan",
        "amend",
        "--reason",
        "amend during verify",
        "--token",
        token,
        "--json"
      ]);
      assert.equal(amendRes.status, 0, amendRes.stdout || amendRes.stderr);
    } finally {
      fs.writeFileSync(release, "go", "utf8");
    }

    const verifyRes = await first.done;
    assert.equal(verifyRes.status, 2);
    assert.equal(verifyRes.json?.ok, false);
    assert.equal(verifyRes.json?.code, "E_PLAN_CHANGED");
    assert.equal(readRun(paths).run.verify ?? null, null);
  });

  test("AC-1, AC-4 / TC-03: green verify during which run.base changes exits 2 with E_HEAD_MOVED and records nothing", async (t) => {
    const scratch = makeTempDir(t, "swarm-verify-mid-base-");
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

    const first = spawnVerifyAsync(repoRoot, ["--token", token, "--json"]);
    try {
      await waitForFile(started);
      const { run: cur } = readRun(paths);
      const movedBase = cur.base === "a".repeat(40) ? "b".repeat(40) : "a".repeat(40);
      writeRun(paths, { ...cur, base: movedBase }, cur.rev);
    } finally {
      fs.writeFileSync(release, "go", "utf8");
    }

    const verifyRes = await first.done;
    assert.equal(verifyRes.status, 2);
    assert.equal(verifyRes.json?.ok, false);
    assert.equal(verifyRes.json?.code, "E_HEAD_MOVED");
    assert.equal(readRun(paths).run.verify ?? null, null);
  });

  test("AC-6 / TC-05: start refuses >1 MB plan.snapshot.json and damaged snapshot returns E_STATE_CORRUPT from task brief with run.json unchanged", (t) => {
    const makeBasePlan = (extra = {}) =>
      makePlanObject({
        id: "01-demo",
        tasks: [
          { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] }
        ],
        ...extra
      });

    // 1. Over 1 MB serialized plan.snapshot.json from two 600 KB contracts -> refused at start with E_PLAN_INVALID
    {
      const chunk = 600 * 1024;
      const repo = makeTestFirstRepo(t, {
        plan: makeBasePlan({ contracts: ["contracts/c1.txt", "contracts/c2.txt"] }),
        contracts: {
          "contracts/c1.txt": "a".repeat(chunk),
          "contracts/c2.txt": "b".repeat(chunk)
        }
      });
      const res = runCli(repo.repoRoot, ["start", repo.planRelDir, "--as", "claude", "--json"]);
      assert.equal(res.status, 2);
      assert.equal(res.json?.ok, false);
      assert.equal(res.json?.code, "E_PLAN_INVALID");
      assert.equal(fs.existsSync(resolveRun(repo.repoRoot).currentDir), false);
    }

    // 2. Damaged snapshot on disk -> task brief returns E_STATE_CORRUPT and leaves run.json unchanged
    const cases = [
      {
        label: "deleted snapshot",
        corrupt(paths) {
          fs.unlinkSync(path.join(paths.currentDir, "plan.snapshot.json"));
        }
      },
      {
        label: "empty object snapshot {}",
        corrupt(paths) {
          fs.writeFileSync(path.join(paths.currentDir, "plan.snapshot.json"), "{}\n", "utf8");
        }
      },
      {
        label: "invalid JSON snapshot",
        corrupt(paths) {
          fs.writeFileSync(path.join(paths.currentDir, "plan.snapshot.json"), "{not-json", "utf8");
        }
      }
    ];

    for (const c of cases) {
      const repo = makeTestFirstRepo(t, { plan: makeBasePlan() });
      startRun(repo.repoRoot, repo.planRelDir);
      const paths = resolveRun(repo.repoRoot);
      c.corrupt(paths);
      const runBytesBefore = fs.readFileSync(paths.runFile);

      const res = runCli(repo.repoRoot, ["task", "brief", "t-1", "--json"]);
      assert.equal(res.status, 2, `${c.label}: expected exit 2, got ${res.status}`);
      assert.equal(res.json?.ok, false);
      assert.equal(res.json?.code, "E_STATE_CORRUPT");
      assert.deepEqual(fs.readFileSync(paths.runFile), runBytesBefore);
    }
  });

  test("AC-1 / TC-02: verify.timeoutSec 3000000 does not overflow timer and completes green verify cleanly", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "-e", "process.exit(0)"],
          timeoutSec: 3000000
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    const res = runCli(repoRoot, ["verify", "--token", token, "--json"]);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.pass, true);
    assert.equal(res.json?.timedOut, false);

    const entry = readRun(paths).run.verify;
    assert.equal(entry.ok, true);
    assert.equal(entry.timedOut, false);
  });
});
