import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as amendCmd from "../../../scripts/lib/cmd/amend.mjs";
import { MAX_FILE_BYTES } from "../../../scripts/lib/cmd/common.mjs";
import * as ownerCmd from "../../../scripts/lib/cmd/owner.mjs";
import { loadModels } from "../../../scripts/lib/models.mjs";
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

function writeRepoFile(repoRoot, relPath, content) {
  const full = path.join(repoRoot, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

describe("P4 AC-4 (review round 1): evidence lifetime, snapshot integrity, and timer cap", () => {
  test("AC-4: risky plan amend changing verify.test clears run.verify and close refuses E_NO_EVIDENCE (MISSING)", async (t) => {
    const { repoRoot, planDir, planRelDir, planId } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    seedClosable(repoRoot, token);
    assert.ok(
      readRun(paths).run.verify.some((e) => e.mode === "green" && e.ok === true),
      "precondition: green verify evidence must exist before amend"
    );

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
    assert.deepEqual(afterAmend.verify, []);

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
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\n", "utf8");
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

  test("AC-4: safe plan amend editing plan.md clears run.verify", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    seedClosable(repoRoot, token);
    assert.ok(readRun(paths).run.verify.length > 0, "precondition: verify evidence must exist before amend");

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
    assert.deepEqual(readRun(paths).run.verify, []);
  });

  test("AC-4: resume from PAUSED that rebases base to HEAD clears run.verify", async (t) => {
    const { repoRoot, planRelDir, planId } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    seedClosable(repoRoot, token);
    assert.ok(readRun(paths).run.verify.length > 0, "precondition: verify evidence must exist before rebase");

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
    assert.deepEqual(afterRebase.verify, []);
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
          testFile: [process.execPath, "--test", "{file}"],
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
    assert.deepEqual(readRun(paths).run.verify ?? [], []);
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
          testFile: [process.execPath, "--test", "{file}"],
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
    assert.deepEqual(readRun(paths).run.verify ?? [], []);
  });

  test("AC-4, AC-6 / TC-05: damaged plan.snapshot.json returns E_STATE_CORRUPT from verify --red, builder task start, task brief, and close with run.json unchanged", (t) => {
    const models = loadModels(REPO_ROOT);
    const builderModel = models.weights.normal[0].model;

    const makeBasePlan = (extra = {}) =>
      makePlanObject({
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
        ],
        ...extra
      });

    const cases = [
      {
        label: "deleted snapshot",
        setup() {
          const repo = makeTestFirstRepo(t, { plan: makeBasePlan() });
          const { token } = startRun(repo.repoRoot, repo.planRelDir);
          const paths = resolveRun(repo.repoRoot);
          fs.unlinkSync(path.join(paths.currentDir, "plan.snapshot.json"));
          return { repoRoot: repo.repoRoot, paths, token };
        }
      },
      {
        label: "empty object snapshot {}",
        setup() {
          const repo = makeTestFirstRepo(t, { plan: makeBasePlan() });
          const { token } = startRun(repo.repoRoot, repo.planRelDir);
          const paths = resolveRun(repo.repoRoot);
          fs.writeFileSync(path.join(paths.currentDir, "plan.snapshot.json"), "{}\n", "utf8");
          return { repoRoot: repo.repoRoot, paths, token };
        }
      },
      {
        label: "invalid JSON snapshot",
        setup() {
          const repo = makeTestFirstRepo(t, { plan: makeBasePlan() });
          const { token } = startRun(repo.repoRoot, repo.planRelDir);
          const paths = resolveRun(repo.repoRoot);
          fs.writeFileSync(path.join(paths.currentDir, "plan.snapshot.json"), "{not-json", "utf8");
          return { repoRoot: repo.repoRoot, paths, token };
        }
      },
      {
        label: "over 1 MB snapshot from two 600 KB contracts",
        setup() {
          const chunk = 600 * 1024;
          const repo = makeTestFirstRepo(t, {
            plan: makeBasePlan({ contracts: ["contracts/c1.txt", "contracts/c2.txt"] }),
            contracts: {
              "contracts/c1.txt": "a".repeat(chunk),
              "contracts/c2.txt": "b".repeat(chunk)
            }
          });
          const { token } = startRun(repo.repoRoot, repo.planRelDir);
          const paths = resolveRun(repo.repoRoot);
          const snapSize = fs.statSync(path.join(paths.currentDir, "plan.snapshot.json")).size;
          assert.ok(snapSize > MAX_FILE_BYTES, `expected snapshot > ${MAX_FILE_BYTES} bytes, got ${snapSize}`);
          return { repoRoot: repo.repoRoot, paths, token };
        }
      }
    ];

    for (const c of cases) {
      const { repoRoot, paths, token } = c.setup();
      writeRepoFile(
        repoRoot,
        "tests/ac1.test.mjs",
        "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('AC-1: fails at base', () => { assert.equal(1, 2); });\n"
      );
      const runBytesBefore = fs.readFileSync(paths.runFile);

      const checks = [
        ["verify --red", ["verify", "--red", "--token", token, "--json"]],
        ["builder task start", ["task", "start", "t-1", "--model", builderModel, "--token", token, "--json"]],
        ["task brief", ["task", "brief", "t-1", "--json"]],
        ["close", ["close", "--token", token, "--json"]]
      ];

      for (const [cmdLabel, argv] of checks) {
        const res = runCli(repoRoot, argv);
        assert.equal(
          res.status,
          2,
          `${c.label} / ${cmdLabel}: expected exit 2, got ${res.status} (${res.stdout} ${res.stderr})`
        );
        assert.equal(res.json?.ok, false, `${c.label} / ${cmdLabel}: expected ok=false`);
        assert.equal(
          res.json?.code,
          "E_STATE_CORRUPT",
          `${c.label} / ${cmdLabel}: expected E_STATE_CORRUPT, got ${res.json?.code}`
        );
        assert.deepEqual(
          fs.readFileSync(paths.runFile),
          runBytesBefore,
          `${c.label} / ${cmdLabel}: run.json bytes must be unchanged`
        );
      }
    }
  });

  test("AC-2, AC-4 / TC-02: verify.timeoutSec 3000000 does not overflow timer and reports E_VACUOUS_TEST", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "--test"],
          testFile: [process.execPath, "--test", "{file}"],
          timeoutSec: 3000000
        }
      }
    });
    const paths = resolveRun(repoRoot);
    const { token } = startRun(repoRoot, planRelDir);

    writeRepoFile(
      repoRoot,
      "tests/vacuous-large-timeout.test.mjs",
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'test("AC-1: passes at base", () => { assert.equal(1, 1); });',
        ""
      ].join("\n")
    );

    const res = runCli(repoRoot, ["verify", "--red", "--token", token, "--json"]);
    assert.equal(
      res.status,
      2,
      `expected E_VACUOUS_TEST (exit 2), got ${res.status}: ${res.stdout} ${res.stderr}`
    );
    assert.equal(res.json?.ok, false);
    assert.equal(res.json?.code, "E_VACUOUS_TEST");
    assert.equal(res.json?.rule, "R-002");
    assert.deepEqual(res.json?.details?.files, ["tests/vacuous-large-timeout.test.mjs"]);

    const redEntry = readRun(paths).run.verify.find((e) => e.mode === "red");
    assert.ok(redEntry);
    assert.equal(redEntry.ok, false);
    assert.equal(redEntry.timedOut, false);
  });
});
