import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { loadModels } from "../../../scripts/lib/models.mjs";
import {
  REPO_ROOT,
  gitRun,
  makePlanObject,
  makeTempDir,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  seedGreen,
  seedRed
} from "../helpers.mjs";

const VERIFY_ENV = { NODE_TEST_CONTEXT: undefined };

function bestOf(n, fn) {
  let best = Infinity;
  let lastResult;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    lastResult = fn(i);
    const elapsed = performance.now() - t0;
    if (elapsed < best) best = elapsed;
  }
  return { bestMs: best, result: lastResult };
}

describe("P4 AC-7 / TC-04, TC-08 & NFR: git-spawn caps and Linux scale/latency budgets", () => {
  test("AC-7 / TC-08: git-spawn counts for brief (1), task start builder (<= 3), task done (<= 5), close (<= 5)", (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX git wrapper shim");
      return;
    }

    const whichRes = spawnSync("which", ["git"], { encoding: "utf8" });
    const realGit = String(whichRes.stdout ?? "").trim();
    assert.ok(realGit, "real git binary must be locatable");

    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    const binDir = makeTempDir(t, "swarm-p4-git-count-");
    const countFile = path.join(binDir, "count.log");
    const shimPath = path.join(binDir, "git");
    fs.writeFileSync(
      shimPath,
      `#!/bin/sh\necho 1 >> "${countFile}"\nexec "${realGit}" "$@"\n`,
      "utf8"
    );
    fs.chmodSync(shimPath, 0o755);

    const shimEnv = { PATH: `${binDir}:${process.env.PATH ?? ""}` };
    const measure = (args) => {
      fs.writeFileSync(countFile, "", "utf8");
      const res = runSwarmCli(args, { cwd: repoRoot, env: shimEnv });
      const count = fs.readFileSync(countFile, "utf8").split("\n").filter(Boolean).length;
      return { res, count };
    };

    // Seeding outside measure()
    seedRed(repoRoot, tok);

    // 1. task brief -> exactly 1 git spawn
    const br = measure(["task", "brief", "t-1", "--json"]);
    assert.equal(br.res.status, 0, br.res.stdout || br.res.stderr);
    assert.equal(br.count, 1, `task brief spawned git ${br.count} times (expected 1)`);

    // 2. task start (builder) -> <= 3 git spawns
    const ts = measure(["task", "start", "t-1", "--model", model, "--token", tok, "--json"]);
    assert.equal(ts.res.status, 0, ts.res.stdout || ts.res.stderr);
    assert.ok(ts.count <= 3, `builder task start spawned git ${ts.count} times (> 3)`);

    // Seeding green evidence outside measure()
    seedGreen(repoRoot, tok);

    // 3. task done (builder) -> <= 5 git spawns
    const td = measure(["task", "done", "t-1", "--token", tok, "--json"]);
    assert.equal(td.res.status, 0, td.res.stdout || td.res.stderr);
    assert.ok(td.count <= 5, `builder task done spawned git ${td.count} times (> 5)`);

    // Seeding reviews & handover outside measure()
    seedClosable(repoRoot, tok);

    // 4. close -> <= 5 git spawns
    const cl = measure(["close", "--token", tok, "--json"]);
    assert.equal(cl.res.status, 0, cl.res.stdout || cl.res.stderr);
    assert.ok(cl.count <= 5, `close spawned git ${cl.count} times (> 5)`);
  });

  test("AC-7 / TC-04: evidence.mjs AC scan over 2,000 changed paths (200 runnable x 15 ACs) <= 200 ms (Linux, best of 3)", async (t) => {
    if (process.platform !== "linux") {
      t.skip("Linux-only timing benchmark");
      return;
    }

    const evidence = await import("../../../scripts/lib/evidence.mjs");
    const tmpDir = makeTempDir(t, "swarm-p4-acscan-");
    fs.mkdirSync(path.join(tmpDir, "tests"), { recursive: true });

    const acIds = Array.from({ length: 15 }, (_, i) => `AC-${i + 1}`);
    const testGlobs = ["tests/**", "**/*.test.*", "**/*.spec.*"];
    const changed = [];
    const existingSet = new Set();

    for (let i = 0; i < 200; i++) {
      const rel = `tests/suite-${String(i).padStart(3, "0")}.test.mjs`;
      const acId = acIds[i % acIds.length];
      fs.writeFileSync(
        path.join(tmpDir, rel),
        `// ${acId} scale benchmark test file ${i}\n${"const pad = 1;\n".repeat(40)}`,
        "utf8"
      );
      changed.push(rel);
      existingSet.add(rel);
    }
    for (let i = 0; i < 1800; i++) {
      changed.push(`src/mod-${String(i).padStart(4, "0")}.js`);
    }
    assert.equal(changed.length, 2000);

    const { bestMs, result } = bestOf(3, () => {
      const { runnable } = evidence.splitTestFiles(changed, testGlobs, (rel) => existingSet.has(rel));
      const missing = evidence.unreferencedAcs(acIds, runnable, (rel) => evidence.readCapped(tmpDir, rel));
      return { runnableCount: runnable.length, missing };
    });

    assert.equal(result.runnableCount, 200);
    assert.deepEqual(result.missing, []);
    assert.ok(bestMs <= 200, `AC scan best-of-3 took ${bestMs.toFixed(1)} ms (> 200 ms)`);
  });

  test("AC-7 / TC-04 / NFR: 2,000-file repo green verify overhead <= 1.5 s, red setup+teardown <= 3 s, brief <= 300 ms, task start <= 500 ms (Linux, best of 3)", (t) => {
    if (process.platform !== "linux") {
      t.skip("Linux-only timing benchmark");
      return;
    }

    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const acs = Array.from({ length: 15 }, (_, i) => ({
      id: `AC-${i + 1}`,
      ears: `WHEN event ${i + 1} THE SYSTEM SHALL satisfy AC-${i + 1}.`
    }));
    const plan = makePlanObject({
      id: "01-demo",
      acs,
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "normal",
          deps: [],
          acs: acs.map((a) => a.id)
        },
        {
          id: "t-1",
          role: "code-agent",
          globs: ["src/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: acs.map((a) => a.id)
        }
      ]
    });

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      plan,
      config: {
        schema: "d3n-swarm/config@1",
        verify: {
          test: [process.execPath, "-e", "process.exit(0)"],
          testFile: [process.execPath, "-e", "process.exit(1)", "{file}"],
          timeoutSec: 60
        }
      }
    });

    // Seed 2,000 tracked files at base
    const bulkDir = path.join(repoRoot, "src", "bulk");
    fs.mkdirSync(bulkDir, { recursive: true });
    for (let i = 0; i < 2000; i++) {
      fs.writeFileSync(path.join(bulkDir, `f${String(i).padStart(4, "0")}.js`), `export const n = ${i};\n`, "utf8");
    }
    gitRun(repoRoot, ["add", "."]);
    gitRun(repoRoot, ["commit", "-m", "seed 2000 files"]);

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Add one runnable test referencing all 15 ACs and finish t-test
    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "tests", "all-acs.test.mjs"),
      `// ${acs.map((a) => a.id).join(" ")}\nexport const marker = true;\n`,
      "utf8"
    );
    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    // 1. Red worktree setup & teardown budget <= 3,000 ms (best of 3)
    const redBench = bestOf(3, () => {
      const res = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
        cwd: repoRoot,
        env: VERIFY_ENV
      });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json?.pass, true);
      return res;
    });
    assert.ok(
      redBench.bestMs <= 3000,
      `red verify setup+teardown best-of-3 took ${redBench.bestMs.toFixed(1)} ms (> 3000 ms)`
    );

    // 2. Green verify overhead budget <= 1,500 ms at 2,000 files (best of 3)
    const greenBench = bestOf(3, () => {
      const res = runSwarmCli(["verify", "--token", tok, "--json"], {
        cwd: repoRoot,
        env: VERIFY_ENV
      });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json?.pass, true);
      return res;
    });
    assert.ok(
      greenBench.bestMs <= 1500,
      `green verify overhead best-of-3 took ${greenBench.bestMs.toFixed(1)} ms (> 1500 ms)`
    );

    // 3. task brief budget <= 300 ms (best of 3)
    const briefBench = bestOf(3, () => {
      const res = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json?.ok, true);
      return res;
    });
    assert.ok(
      briefBench.bestMs <= 300,
      `task brief best-of-3 took ${briefBench.bestMs.toFixed(1)} ms (> 300 ms)`
    );

    // 4. non-verify command (builder task start) budget <= 500 ms (best of 3)
    const startBench = bestOf(3, () => {
      const res = runSwarmCli(
        ["task", "start", "t-1", "--model", model, "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json?.ok, true);
      return res;
    });
    assert.ok(
      startBench.bestMs <= 500,
      `builder task start best-of-3 took ${startBench.bestMs.toFixed(1)} ms (> 500 ms)`
    );
  });
});
