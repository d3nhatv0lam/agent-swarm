import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { loadModels } from "../helpers.mjs";
import {
  budget,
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

    // Both kinds of system config, so the count does not depend on the machine.
    for (const system of ["", "[core]\n\tautocrlf = true\n"]) {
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
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "${countFile}"\nexec "${realGit}" "$@"\n`,
        "utf8"
      );
      fs.chmodSync(shimPath, 0o755);

      const systemFile = path.join(binDir, "system.cfg");
      fs.writeFileSync(systemFile, system, "utf8");
      const shimEnv = {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GIT_CONFIG_SYSTEM: systemFile,
        GIT_CONFIG_NOSYSTEM: undefined
      };
      const measure = (args) => {
        fs.writeFileSync(countFile, "", "utf8");
        const res = runSwarmCli(args, { cwd: repoRoot, env: shimEnv });
        const calls = fs.readFileSync(countFile, "utf8").split("\n").filter(Boolean);
        const count = calls.filter((c) => !/ config /.test(c)).length;
        return { res, count, lookups: calls.length - count };
      };

      // Seeding outside measure()
      seedRed(repoRoot, tok);

      // 1. task brief -> exactly 1 git spawn
      const br = measure(["task", "brief", "t-1", "--json"]);
      assert.equal(br.res.status, 0, br.res.stdout || br.res.stderr);
      assert.equal(br.count, 1, `task brief spawned git ${br.count} times (expected 1)`);
      assert.equal(br.lookups, 0, `task brief looked the config up ${br.lookups} times (expected 0)`);

      // 2. task start (builder) -> <= 3 git spawns
      const ts = measure(["task", "start", "t-1", "--model", model, "--token", tok, "--json"]);
      assert.equal(ts.res.status, 0, ts.res.stdout || ts.res.stderr);
      assert.ok(ts.count <= 3, `builder task start spawned git ${ts.count} times (> 3)`);
      assert.ok(ts.lookups <= 2, `builder task start looked the config up ${ts.lookups} times (> 2)`);

      // Seeding green evidence outside measure()
      seedGreen(repoRoot, tok);

      // 3. task done (builder) -> <= 5 git spawns
      const td = measure(["task", "done", "t-1", "--token", tok, "--json"]);
      assert.equal(td.res.status, 0, td.res.stdout || td.res.stderr);
      assert.ok(td.count <= 5, `builder task done spawned git ${td.count} times (> 5)`);
      assert.ok(td.lookups <= 2, `builder task done looked the config up ${td.lookups} times (> 2)`);

      // Seeding reviews & handover outside measure()
      seedClosable(repoRoot, tok);

      // 4. close -> <= 5 git spawns
      const cl = measure(["close", "--token", tok, "--json"]);
      assert.equal(cl.res.status, 0, cl.res.stdout || cl.res.stderr);
      assert.ok(cl.count <= 5, `close spawned git ${cl.count} times (> 5)`);
      assert.ok(cl.lookups <= 2, `close looked the config up ${cl.lookups} times (> 2)`);
    }
  });

  test("AC-7 / TC-04 / NFR: 2,000-file repo green verify overhead <= 1.5 s, brief <= 300 ms, task start <= 500 ms (Linux, best of 3)", (t) => {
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

    // Finish t-test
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

    // 1. Green verify overhead budget <= 1,500 ms at 2,000 files (best of 3)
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
      greenBench.bestMs <= budget(1500),
      `green verify overhead best-of-3 took ${greenBench.bestMs.toFixed(1)} ms (> ${budget(1500)} ms)`
    );

    // 2. task brief budget <= 300 ms (best of 3)
    const briefBench = bestOf(3, () => {
      const res = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json?.ok, true);
      return res;
    });
    assert.ok(
      briefBench.bestMs <= budget(300),
      `task brief best-of-3 took ${briefBench.bestMs.toFixed(1)} ms (> ${budget(300)} ms)`
    );

    // 3. non-verify command (builder task start) budget <= 500 ms (best of 3)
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
      startBench.bestMs <= budget(500),
      `builder task start best-of-3 took ${startBench.bestMs.toFixed(1)} ms (> ${budget(500)} ms)`
    );
  });
});
