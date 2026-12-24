import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as abortCmd from "../../scripts/lib/cmd/abort.mjs";
import * as closeCmd from "../../scripts/lib/cmd/close.mjs";
import { hashToken } from "../../scripts/lib/cmd/common.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import * as startCmd from "../../scripts/lib/cmd/start.mjs";
import * as statusCmd from "../../scripts/lib/cmd/status.mjs";
import { head, planFp } from "../../scripts/lib/git.mjs";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  commitFile,
  gitRun,
  listFilesRecursive,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeSpecObject,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable
} from "./helpers.mjs";

function assertSwarmOnlyContains(swarmDir, allowed = []) {
  if (!fs.existsSync(swarmDir)) return;
  const allowedSet = new Set(allowed);
  const actual = fs.readdirSync(swarmDir).sort();
  for (const name of actual) {
    assert.ok(allowedSet.has(name), `unexpected leftover in swarmDir: ${name} (allowed: ${[...allowedSet]})`);
  }
}

describe("AC-1, AC-2, AC-5, AC-6, AC-7 / TC-01..TC-08: v3 lifecycle CLI", () => {
  test("AC-1: start happy path populates all literal run.json fields, snapshot, role dirs, and never writes token to disk", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTempRepo(t, {
      withSpecJson: makeSpecObject({ id: "2026-12-20-from-spec", plans: [{ id: "01-demo" }] }),
      contracts: {
        "contracts/api.txt": "v1 contract\n"
      },
      plan: makePlanObject({
        id: "01-demo",
        contracts: ["contracts/api.txt"],
        verify: { test: ["node", "--test"] }
      })
    });

    const baseSha = head(repoRoot);
    const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(res.status, 0, `start failed: ${res.stdout} ${res.stderr}`);
    assert.equal(res.json?.ok, true);
    assert.match(res.json.runId, /^01-demo-\d{8}T\d{6}Z$/);
    assert.match(res.json.token, /^[0-9a-f]{64}$/);

    const paths = resolveRun(repoRoot);
    const { run } = readRun(paths);
    assert.equal(run.schema, "d3n-swarm/run@1");
    assert.equal(run.rev, 1);
    assert.equal(run.runId, res.json.runId);
    assert.equal(run.specId, "2026-12-20-from-spec");
    assert.equal(run.planId, "01-demo");
    assert.equal(run.planDir, planRelDir);
    assert.equal(run.planFp, planFp(planDir, ["contracts/api.txt"]));
    assert.equal(run.base, baseSha);
    assert.equal(run.branch, "feat/test");
    assert.equal(run.status, "ACTIVE");
    assert.equal(run.owner.harness, "claude");
    assert.equal(run.owner.tokenHash, hashToken(res.json.token));
    assert.ok(!Number.isNaN(Date.parse(run.owner.since)));
    assert.ok(!Number.isNaN(Date.parse(run.createdAt)));
    assert.deepEqual(run.tasks, [
      {
        id: "t-1",
        role: "code-agent",
        globs: ["src/**"],
        weight: "normal",
        deps: [],
        state: "pending",
        attempts: 0,
        quotaRetries: 0,
        model: null,
        history: []
      }
    ]);
    assert.deepEqual(run.reviews, {});
    assert.deepEqual(run.amendments, []);
    assert.deepEqual(run.requiredReviews, ["spec", "quality"]);
    assert.deepEqual(run.verifyCmd, ["node", "--test"]);

    // Role directories from C-04
    for (const sub of ["orchestrator", "tasks", "reviews", "scratch"]) {
      assert.equal(fs.statSync(path.join(paths.currentDir, sub)).isDirectory(), true, `missing ${sub}/`);
    }

    // Snapshot holds raw planJson and planMd strings plus contracts
    const snap = JSON.parse(fs.readFileSync(path.join(paths.currentDir, "plan.snapshot.json"), "utf8"));
    assert.equal(typeof snap.planJson, "string");
    assert.equal(typeof snap.planMd, "string");
    assert.equal(snap.planJson, fs.readFileSync(path.join(planDir, "plan.json"), "utf8"));
    assert.equal(snap.planMd, fs.readFileSync(path.join(planDir, "plan.md"), "utf8"));
    assert.equal(snap.contracts["contracts/api.txt"], "v1 contract\n");

    // Token must not appear anywhere on disk under swarmDir
    for (const file of listFilesRecursive(paths.swarmDir)) {
      const text = fs.readFileSync(file, "utf8");
      assert.equal(text.includes(res.json.token), false, `token leaked into ${file}`);
    }
  });

  test("AC-1: start falls back to spec dir basename when spec.json is absent and defaults verifyCmd", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t, { withSpecJson: false });
    const res = runSwarmCli(["start", planRelDir, "--as", "agy", "--json"], { cwd: repoRoot });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const { run } = readRun(resolveRun(repoRoot));
    assert.equal(run.specId, "2026-12-20-demo");
    assert.equal(run.owner.harness, "agy");
    assert.deepEqual(run.verifyCmd, ["npm", "test"]);
  });

  test("AC-2 / TC-01: start refusals follow exact priority order and leave swarmDir clean", async (t) => {
    // 1. currentDir exists (even with corrupt run.json, dirty tree, on main, bad planDir) -> E_RUN_EXISTS
    {
      const { repoRoot } = makeTempRepo(t, { branch: "main" });
      const paths = resolveRun(repoRoot);
      fs.mkdirSync(paths.currentDir, { recursive: true });
      fs.writeFileSync(paths.runFile, "{corrupt", "utf8");
      fs.writeFileSync(path.join(repoRoot, "dirty.txt"), "dirty\n", "utf8");

      const res = runSwarmCli(["start", "nonexistent/plan", "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_RUN_EXISTS");
    }

    // 2. Dirty tree (before branch/plan checks) -> E_BAD_BASE. The branch check returns the same code, so check the reason too.
    for (const branch of ["main", "feat/test"]) {
      const { repoRoot, planRelDir } = makeTempRepo(t, { branch });
      const paths = resolveRun(repoRoot);
      fs.writeFileSync(path.join(repoRoot, "untracked.txt"), "dirty\n", "utf8");

      const planArg = branch === "main" ? "nonexistent/plan" : planRelDir;
      const res = runSwarmCli(["start", planArg, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_BAD_BASE");
      assert.equal(res.json.details.reason, "dirty working tree", branch);
      assertSwarmOnlyContains(paths.swarmDir, []);
    }

    // 3. Branch main, master, detached HEAD, and config.defaultBranch -> E_BAD_BASE
    for (const badBranch of ["main", "master"]) {
      const { repoRoot, planRelDir } = makeTempRepo(t, { defaultBranch: badBranch, branch: badBranch });
      const paths = resolveRun(repoRoot);
      const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2, `branch ${badBranch} should refuse`);
      assert.equal(res.json?.code, "E_BAD_BASE");
      assertSwarmOnlyContains(paths.swarmDir, []);

      gitRun(repoRoot, ["tag", badBranch]);
      const tagged = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(tagged.json?.details?.branch, badBranch, "a tag with the same name must not hide the branch");
    }

    {
      const { repoRoot, planRelDir } = makeTempRepo(t, { branch: "feat/test" });
      gitRun(repoRoot, ["checkout", "--detach", "HEAD"]);
      const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_BAD_BASE");
    }

    {
      const { repoRoot, planRelDir } = makeTempRepo(t, { defaultBranch: "main", branch: "develop" });
      const paths = resolveRun(repoRoot);
      fs.mkdirSync(paths.swarmDir, { recursive: true });
      fs.writeFileSync(
        paths.configFile,
        JSON.stringify({ schema: "d3n-swarm/config@1", verify: { test: ["npm", "test"] }, defaultBranch: "develop" }),
        "utf8"
      );
      const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_BAD_BASE");
      assertSwarmOnlyContains(paths.swarmDir, ["config.json"]);
    }

    // publish.protectedBranches: names or patterns, as in the hook and the group merge
    {
      const { repoRoot, planRelDir } = makeTempRepo(t, { branch: "release/1.0" });
      const paths = resolveRun(repoRoot);
      fs.mkdirSync(paths.swarmDir, { recursive: true });
      const start = (protectedBranches, ...flags) => {
        fs.writeFileSync(paths.configFile, JSON.stringify({ schema: "d3n-swarm/config@1", publish: { mode: "allow", protectedBranches } }), "utf8");
        return runSwarmCli(["start", planRelDir, "--as", "claude", ...flags], { cwd: repoRoot });
      };
      for (const pattern of ["release/*", "release/1.0"]) {
        const res = start(["main", pattern], "--json");
        assert.equal(res.status, 2, pattern);
        assert.equal(res.json?.code, "E_BAD_BASE");
        assert.deepEqual(res.json.details, { reason: "protected branch", branch: "release/1.0", protected: ["main", "master", pattern] });
        assertSwarmOnlyContains(paths.swarmDir, ["config.json"]);
      }
      const plain = start(["release/*"]);
      assert.match(plain.stdout + plain.stderr, /git switch -c <name>.*publish\.protectedBranches/s, "both ways out are named");
      const ok = start(["release", "hotfix/*"], "--json");
      assert.equal(ok.status, 0, ok.stdout || ok.stderr);
    }

    // 4. E_PLAN_INVALID cases (with details.errors[])
    const invalidCases = [
      {
        name: "planDir outside repo",
        setup: () => {
          const r = makeTempRepo(t);
          const outsideRoot = makeTempDir(t, "swarm-outside-plan-");
          const outside = path.join(outsideRoot, "01-outside");
          fs.mkdirSync(outside, { recursive: true });
          fs.writeFileSync(path.join(outside, "plan.json"), JSON.stringify(makePlanObject({ id: "01-outside" })), "utf8");
          fs.writeFileSync(path.join(outside, "plan.md"), "# outside\n", "utf8");
          return { repoRoot: r.repoRoot, arg: outside };
        }
      },
      {
        name: "missing plan.json",
        setup: () => {
          const r = makeTempRepo(t, { skipPlanJson: true });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "empty tasks array",
        setup: () => {
          const r = makeTempRepo(t, { plan: makePlanObject({ id: "01-demo", tasks: [] }) });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "extra key and non-array globs in plan.json",
        setup: () => {
          const p = makePlanObject({ id: "01-demo", extraKey: 1 });
          p.tasks[0].globs = "src/**";
          const r = makeTempRepo(t, { plan: p });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "plan id != dir basename",
        setup: () => {
          const r = makeTempRepo(t, { planId: "01-demo", plan: makePlanObject({ id: "02-other" }) });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "schema-invalid plan.json id",
        setup: () => {
          const r = makeTempRepo(t, { planId: "01-demo", plan: makePlanObject({ id: "Bad_ID!" }) });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "unparsable plan.json",
        setup: () => {
          const r = makeTempRepo(t, { plan: "{broken" });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "plan.json over 1 MB",
        setup: () => {
          const base = JSON.stringify(makePlanObject({ id: "01-demo" }));
          const big = base + " ".repeat(1024 * 1024 - Buffer.byteLength(base, "utf8") + 1);
          const r = makeTempRepo(t, { plan: big });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "invalid id inside spec.json",
        setup: () => {
          const r = makeTempRepo(t, { withSpecJson: makeSpecObject({ id: "INVALID_SPEC_ID" }) });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "date-prefixed specId over 64 chars in spec.json",
        setup: () => {
          const longSpecId = `2026-12-20-${"a".repeat(60)}`;
          const r = makeTempRepo(t, { withSpecJson: makeSpecObject({ id: longSpecId }) });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "date-prefixed inferred specId over 64 chars",
        setup: () => {
          const longSpecId = `2026-12-20-${"a".repeat(60)}`;
          const r = makeTempRepo(t, { specId: longSpecId, withSpecJson: false });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "missing plan.md",
        setup: () => {
          const r = makeTempRepo(t, { skipPlanMd: true });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "invalid specId dir basename",
        setup: () => {
          const r = makeTempRepo(t, { specId: "INVALID_SPEC", withSpecJson: false });
          return { repoRoot: r.repoRoot, arg: r.planRelDir };
        }
      },
      {
        name: "invalid config.json",
        setup: () => {
          const r = makeTempRepo(t);
          const paths = resolveRun(r.repoRoot);
          fs.mkdirSync(paths.swarmDir, { recursive: true });
          fs.writeFileSync(paths.configFile, JSON.stringify({ schema: "bad/config@1" }), "utf8");
          return { repoRoot: r.repoRoot, arg: r.planRelDir, allowed: ["config.json"] };
        }
      }
    ];

    for (const c of invalidCases) {
      const { repoRoot, arg, allowed = [] } = c.setup();
      const paths = resolveRun(repoRoot);
      const res = runSwarmCli(["start", arg, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2, `${c.name} must exit 2`);
      assert.equal(res.json?.code, "E_PLAN_INVALID", `${c.name} must return E_PLAN_INVALID, got ${JSON.stringify(res.json)}`);
      assert.ok(
        Array.isArray(res.json?.details?.errors) && res.json.details.errors.length > 0,
        `${c.name} must populate details.errors[]`
      );
      for (const e of res.json.details.errors) {
        assert.equal(typeof e.path, "string");
        assert.equal(typeof e.message, "string");
      }
      assertSwarmOnlyContains(paths.swarmDir, allowed);
    }

    // 4 before 5: invalid plan + bundle inside repo -> E_PLAN_INVALID (not E_BUNDLE_WRITE)
    {
      const { repoRoot, planRelDir } = makeTempRepo(t, { skipPlanMd: true });
      const insideBundle = path.join(repoRoot, "embedded-bundle");
      fs.cpSync(path.join(REPO_ROOT, "scripts", "schemas"), path.join(insideBundle, "scripts", "schemas"), {
        recursive: true
      });
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "add embedded bundle schemas"]);

      const out = await startCmd.run(
        [planRelDir, "--as", "claude", "--json"],
        makeCmdCtx(repoRoot, { bundleRoot: insideBundle })
      );
      assert.equal(out.exitCode, 2);
      assert.equal(out.result.code, "E_PLAN_INVALID");
    }

    // 5. Bundle equal to or inside repoRoot -> E_BUNDLE_WRITE
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const paths = resolveRun(repoRoot);
      const nestedBundle = path.join(repoRoot, "nested-bundle");
      fs.cpSync(path.join(REPO_ROOT, "scripts", "schemas"), path.join(repoRoot, "scripts", "schemas"), {
        recursive: true
      });
      fs.cpSync(path.join(REPO_ROOT, "scripts", "schemas"), path.join(nestedBundle, "scripts", "schemas"), {
        recursive: true
      });
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-m", "add bundle schemas"]);

      const outEq = await startCmd.run(
        [planRelDir, "--as", "claude", "--json"],
        makeCmdCtx(repoRoot, { bundleRoot: repoRoot })
      );
      assert.equal(outEq.exitCode, 2);
      assert.equal(outEq.result.code, "E_BUNDLE_WRITE");
      assertSwarmOnlyContains(paths.swarmDir, []);

      const outIn = await startCmd.run(
        [planRelDir, "--as", "claude", "--json"],
        makeCmdCtx(repoRoot, { bundleRoot: nestedBundle })
      );
      assert.equal(outIn.exitCode, 2);
      assert.equal(outIn.result.code, "E_BUNDLE_WRITE");
      assertSwarmOnlyContains(paths.swarmDir, []);
    }

    // Usage errors -> E_USAGE exit 64
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      for (const badArgs of [
        ["start", planRelDir, "--json"],
        ["start", planRelDir, "--as", "unknown-harness", "--json"],
        ["start", "--as", "claude", "--json"],
        ["start", planRelDir, "--as", "claude", "--bogus", "--json"]
      ]) {
        const res = runSwarmCli(badArgs, { cwd: repoRoot });
        assert.equal(res.status, 64, `expected exit 64 for ${badArgs.join(" ")}, got ${res.status}`);
        assert.equal(res.json?.code, "E_USAGE");
      }
    }
  });

  test("AC-3 / TC-01: status --json reports idle, corrupt, and active run fields including headMoved and planChanged", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTempRepo(t);

    // No run (CLI and direct module call)
    const idle = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(idle.status, 0);
    assert.deepEqual(idle.json, { ok: true, active: false });
    const idleDirect = await statusCmd.run(["--json"], makeCmdCtx(repoRoot));
    assert.equal(idleDirect.exitCode, 0);
    assert.deepEqual(idleDirect.result, { ok: true, active: false });

    // Start valid run
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);

    const active = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(active.status, 0);
    assert.equal(active.json.ok, true);
    assert.equal(active.json.active, true);
    assert.equal(active.json.corrupt, false);
    assert.equal(active.json.status, "ACTIVE");
    assert.equal(active.json.runId, started.json.runId);
    assert.equal(active.json.planId, "01-demo");
    assert.equal(active.json.ownerHarness, "claude");
    assert.equal(active.json.base, head(repoRoot));
    assert.equal(active.json.headMoved, false);
    assert.equal(active.json.planChanged, false);
    assert.equal(active.json.tasks.length, 1);
    assert.deepEqual(active.json.reviews, {});

    // Mutate plan.md -> planChanged: true; side commit -> headMoved: true
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Modified\n", "utf8");
    commitFile(repoRoot, "side.txt", "moved\n");
    const drifted = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(drifted.status, 0);
    assert.equal(drifted.json.planChanged, true);
    assert.equal(drifted.json.headMoved, true);

    // Corrupt run.json -> exit 0 with corrupt: true
    const paths = resolveRun(repoRoot);
    fs.writeFileSync(paths.runFile, "{broken json", "utf8");
    const corrupt = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(corrupt.status, 0);
    assert.equal(corrupt.json.ok, true);
    assert.equal(corrupt.json.active, true);
    assert.equal(corrupt.json.corrupt, true);
    assert.ok(corrupt.json.error, "corrupt status must include error detail");
  });

  test("TC-04: scale plan with 20 tasks and 15 ACs starts, run.json < 64 KB, status lists all 20", (t) => {
    const acs = Array.from({ length: 15 }, (_, i) => ({
      id: `AC-${i + 1}`,
      ears: `WHEN event ${i + 1} occurs THE SYSTEM SHALL satisfy AC-${i + 1}.`
    }));
    const tasks = Array.from({ length: 20 }, (_, i) => ({
      id: `task-${String(i + 1).padStart(2, "0")}`,
      role: i % 2 === 0 ? "code-agent" : "test-agent",
      globs: [`src/mod-${i + 1}/**`],
      weight: i % 3 === 0 ? "heavy" : i % 3 === 1 ? "normal" : "light",
      deps: i > 0 ? [`task-${String(i).padStart(2, "0")}`] : [],
      acs: [`AC-${(i % 15) + 1}`]
    }));

    const { repoRoot, planRelDir } = makeTempRepo(t, {
      plan: makePlanObject({ id: "01-demo", acs, tasks })
    });

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stderr || started.stdout);

    const paths = resolveRun(repoRoot);
    assert.ok(fs.statSync(paths.runFile).size < 65536, "run.json must be < 64 KB");

    const status = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(status.status, 0);
    assert.equal(status.json.tasks.length, 20);
  });

  test("AC-5 / TC-02, TC-07: token validation (64-hex vs 63/65/missing) and resume harness checks", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    const tok1 = started.json.token;

    // Missing, 63-hex, 65-hex, wrong 64-hex -> E_NOT_OWNER
    for (const args of [
      ["close", "--json"],
      ["close", "--token", tok1.slice(0, 63), "--json"],
      ["close", "--token", `${tok1}a`, "--json"],
      ["close", "--token", "0".repeat(64), "--json"]
    ]) {
      const res = runSwarmCli(args, { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json?.code, "E_NOT_OWNER");
    }

    // Resume from different harness -> E_TAKEOVER_REQUIRED (R-025)
    const wrongHarness = runSwarmCli(["resume", "--as", "codex", "--json"], { cwd: repoRoot });
    assert.equal(wrongHarness.status, 2);
    assert.equal(wrongHarness.json?.code, "E_TAKEOVER_REQUIRED");
    assert.equal(wrongHarness.json?.rule, "R-025");

    // Resume from owner harness rotates token
    const resumed = runSwarmCli(["resume", "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(resumed.status, 0);
    assert.equal(resumed.json.ok, true);
    assert.match(resumed.json.token, /^[0-9a-f]{64}$/);
    assert.notEqual(resumed.json.token, tok1);
    assert.deepEqual(resumed.json.running, []);

    // Old token refused, new token succeeds
    const oldClose = runSwarmCli(["close", "--token", tok1, "--json"], { cwd: repoRoot });
    assert.equal(oldClose.status, 2);
    assert.equal(oldClose.json?.code, "E_NOT_OWNER");

    seedClosable(repoRoot, resumed.json.token);
    const newClose = runSwarmCli(["close", "--token", resumed.json.token, "--json"], { cwd: repoRoot });
    assert.equal(newClose.status, 0, newClose.stdout || newClose.stderr);

    // Resume lists non-empty running tasks when a task state is "running"
    {
      const repo2 = makeTempRepo(t, {
        plan: makePlanObject({
          id: "01-demo",
          tasks: [
            {
              id: "t1",
              role: "code-agent",
              globs: ["src/**"],
              weight: "normal",
              deps: [],
              acs: ["AC-1"]
            }
          ]
        })
      });
      const started2 = runSwarmCli(["start", repo2.planRelDir, "--as", "claude", "--json"], { cwd: repo2.repoRoot });
      assert.equal(started2.status, 0);
      const paths2 = resolveRun(repo2.repoRoot);
      const { run: cur2 } = readRun(paths2);
      writeRun(
        paths2,
        {
          ...cur2,
          tasks: cur2.tasks.map((task) => (task.id === "t1" ? { ...task, state: "running" } : task))
        },
        cur2.rev
      );
      const resumed2 = runSwarmCli(["resume", "--as", "claude", "--json"], { cwd: repo2.repoRoot });
      assert.equal(resumed2.status, 0);
      assert.equal(resumed2.json.ok, true);
      assert.deepEqual(resumed2.json.running, ["t1"]);
    }
  });

  test("AC-6 / TC-08: human gate refuses piped stdio and wrong string, and supports pause, PAUSED resume/rebase, takeover", async (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    const tok1 = started.json.token;
    const paths = resolveRun(repoRoot);

    // Piped CLI always fails with E_HUMAN_REQUIRED (R-012) and leaves run.json byte-identical
    const beforeBytes = fs.readFileSync(paths.runFile);
    for (const cmdArgs of [
      ["pause", "--json"],
      ["takeover", "--as", "codex", "--json"],
      ["abort", "--json"]
    ]) {
      const res = runSwarmCli(cmdArgs, { cwd: repoRoot, input: "01-demo\n" });
      assert.equal(res.status, 2, `${cmdArgs[0]} piped must exit 2`);
      assert.equal(res.json?.code, "E_HUMAN_REQUIRED");
      assert.equal(res.json?.rule, "R-012");
      assert.deepEqual(fs.readFileSync(paths.runFile), beforeBytes);
    }

    // Wrong confirmation string via injected io -> E_HUMAN_REQUIRED & byte-identical
    const wrongPause = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["wrong-id"]) }));
    assert.equal(wrongPause.exitCode, 2);
    assert.equal(wrongPause.result.code, "E_HUMAN_REQUIRED");
    assert.deepEqual(fs.readFileSync(paths.runFile), beforeBytes);

    // Pause succeeds with matching planId
    const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(paused.exitCode, 0);
    assert.equal(paused.result.ok, true);
    assert.equal(paused.result.status, "PAUSED");

    // While PAUSED: close -> E_PAUSED (R-035); piped resume -> E_HUMAN_REQUIRED
    const closeWhilePaused = runSwarmCli(["close", "--token", tok1, "--json"], { cwd: repoRoot });
    assert.equal(closeWhilePaused.status, 2);
    assert.equal(closeWhilePaused.json?.code, "E_PAUSED");
    assert.equal(closeWhilePaused.json?.rule, "R-035");

    const pipedResumePaused = runSwarmCli(["resume", "--as", "claude", "--json"], {
      cwd: repoRoot,
      input: "01-demo\n"
    });
    assert.equal(pipedResumePaused.status, 2);
    assert.equal(pipedResumePaused.json?.code, "E_HUMAN_REQUIRED");

    // Seed a review entry and make a side commit so HEAD != base
    const { run: pausedRun } = readRun(paths);
    const oldBase = pausedRun.base;
    writeRun(
      paths,
      {
        ...pausedRun,
        reviews: {
          spec: {
            planFp: pausedRun.planFp,
            contentFp: `sha256:${"9".repeat(64)}`,
            model: "claude:opus",
            startedAt: "2026-12-20T12:05:00Z"
          }
        }
      },
      pausedRun.rev
    );
    const newHead = commitFile(repoRoot, "side-commit.txt", "hello\n");

    // Human resume answering "n" -> E_HEAD_MOVED, stays PAUSED
    const declineRebase = await ownerCmd.resume(
      ["--as", "claude", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo", "n"]) })
    );
    assert.equal(declineRebase.exitCode, 2);
    assert.equal(declineRebase.result.code, "E_HEAD_MOVED");
    assert.equal(readRun(paths).run.status, "PAUSED");
    assert.equal(readRun(paths).run.base, oldBase);

    // Human resume answering "y" -> rebases base to HEAD, appends amendment, clears reviews, ACTIVE + new token
    const acceptRebase = await ownerCmd.resume(
      ["--as", "claude", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo", "y"]) })
    );
    assert.equal(acceptRebase.exitCode, 0);
    assert.equal(acceptRebase.result.ok, true);
    assert.match(acceptRebase.result.token, /^[0-9a-f]{64}$/);
    const afterRebase = readRun(paths).run;
    assert.equal(afterRebase.status, "ACTIVE");
    assert.equal(afterRebase.base, newHead);
    assert.deepEqual(afterRebase.reviews, {});
    assert.equal(afterRebase.amendments.length, 1);
    assert.equal(afterRebase.amendments[0].reason, "rebase");
    assert.equal(afterRebase.amendments[0].human, true);
    assert.equal(afterRebase.amendments[0].rebasedFrom, oldBase);
    assert.equal(afterRebase.amendments[0].oldFp, afterRebase.planFp);
    assert.equal(afterRebase.amendments[0].newFp, afterRebase.planFp);

    // Takeover changes owner harness and rotates token
    const took = await ownerCmd.takeover(
      ["--as", "codex", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) })
    );
    assert.equal(took.exitCode, 0);
    assert.equal(took.result.ok, true);
    assert.match(took.result.token, /^[0-9a-f]{64}$/);
    assert.notEqual(took.result.token, acceptRebase.result.token);
    assert.equal(readRun(paths).run.owner.harness, "codex");

    // PAUSED resume when HEAD === base: transitions to ACTIVE, rotates token, skips rebase prompt, returns running
    {
      const pauseAgain = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(pauseAgain.exitCode, 0);
      const amendmentsBefore = readRun(paths).run.amendments.length;
      const io = makeMockIo(["01-demo"]);
      const resumedNoRebase = await ownerCmd.resume(["--json"], makeCmdCtx(repoRoot, { io }));
      assert.equal(resumedNoRebase.exitCode, 0);
      assert.equal(resumedNoRebase.result.ok, true);
      assert.match(resumedNoRebase.result.token, /^[0-9a-f]{64}$/);
      assert.notEqual(resumedNoRebase.result.token, took.result.token);
      assert.deepEqual(resumedNoRebase.result.running, []);
      assert.equal(io.prompts.length, 1, "PAUSED resume with HEAD === base must not ask rebase prompt");
      assert.equal(
        io.prompts.some((p) => /rebase/i.test(p)),
        false,
        `unexpected rebase prompt: ${JSON.stringify(io.prompts)}`
      );
      const after = readRun(paths).run;
      assert.equal(after.status, "ACTIVE");
      assert.equal(after.amendments.length, amendmentsBefore);
    }
  });

  test("AC-7 / TC-03, TC-06: close collects ordered failures, guards handover.md, archives cleanly, and refuses double close", async (t) => {
    // Multi-failure collection in exact order: E_NOT_OWNER, E_PAUSED, E_HEAD_MOVED, E_PLAN_CHANGED
    {
      const { repoRoot, planDir, planRelDir } = makeTempRepo(t);
      runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      commitFile(repoRoot, "drift.txt", "moved\n");
      fs.writeFileSync(path.join(planDir, "plan.md"), "# Plan changed\n", "utf8");

      const res = runSwarmCli(["close", "--token", "0".repeat(64), "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json.code, "E_NOT_OWNER");
      assert.deepEqual(
        res.json.details.failures.map((f) => f.code),
        ["E_NOT_OWNER", "E_PAUSED", "E_TASKS_OPEN", "E_HEAD_MOVED", "E_PLAN_CHANGED", "E_OUT_OF_SCOPE", "E_REVIEW_INVALID", "E_REVIEW_INVALID", "E_NO_EVIDENCE", "E_NO_LESSONS"]
      );
      for (const f of res.json.details.failures) {
        assert.ok(f.rule, `failure ${f.code} must carry rule id`);
      }
    }

    // Pre-existing handover.md refuses before any write
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      const paths = resolveRun(repoRoot);
      seedClosable(repoRoot, started.json.token);
      const revBefore = readRun(paths).run.rev;
      fs.writeFileSync(
        path.join(planDir, "handover.md"),
        "Outcome: closed\n## Pitfalls & Lessons\n- fixture\nLessons: none — fixture\n",
        "utf8"
      );

      const res = runSwarmCli(["close", "--token", started.json.token, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2);
      assert.equal(res.json.code, "E_ARCHIVE_FAILED");
      assert.equal(res.json.details.reason, "handover exists");
      assert.equal(fs.existsSync(paths.currentDir), true);
      assert.equal(readRun(paths).run.rev, revBefore);
    }

    // Happy path close + double close -> E_NO_RUN
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
      const baseSha = head(repoRoot);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      const paths = resolveRun(repoRoot);

      seedClosable(repoRoot, started.json.token);
      const closed = runSwarmCli(["close", "--token", started.json.token, "--json"], { cwd: repoRoot });
      assert.equal(closed.status, 0, closed.stdout || closed.stderr);
      assert.equal(closed.json.ok, true);
      assert.ok(closed.json.archived);
      assert.ok(closed.json.handover);
      assert.equal(fs.existsSync(paths.currentDir), false);

      const archivedRunPath = path.join(repoRoot, closed.json.archived, "run.json");
      const archivedRun = JSON.parse(fs.readFileSync(archivedRunPath, "utf8"));
      assert.equal(archivedRun.outcome, "closed");

      const handoverText = fs.readFileSync(path.join(planDir, "handover.md"), "utf8");
      assert.match(handoverText, /^Outcome: closed$/m);
      assert.match(handoverText, new RegExp(`^Run: ${started.json.runId}$`, "m"));
      assert.match(handoverText, new RegExp(`^Base: ${baseSha}$`, "m"));
      assert.match(handoverText, /^## Pitfalls & Lessons$/m);

      const second = runSwarmCli(["close", "--token", started.json.token, "--json"], { cwd: repoRoot });
      assert.equal(second.status, 2);
      assert.equal(second.json.code, "E_NO_RUN");
    }

    // handover.md write failure (EACCES) -> E_ARCHIVE_FAILED with reason "handover write failed" before archive
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paths = resolveRun(repoRoot);
      const eaccesFs = {
        ...fs,
        writeFileSync() {
          const e = new Error("EACCES: permission denied");
          e.code = "EACCES";
          throw e;
        }
      };

      seedClosable(repoRoot, started.json.token);
      const handoverPath = path.join(planDir, "handover.md");
      const originalDraft = fs.readFileSync(handoverPath, "utf8");
      const res = await closeCmd.run(
        ["--token", started.json.token, "--json"],
        makeCmdCtx(repoRoot, { fs: eaccesFs })
      );
      assert.equal(res.exitCode, 2);
      assert.equal(res.result.code, "E_ARCHIVE_FAILED");
      assert.equal(res.result.details.reason, "handover write failed");
      assert.equal(res.result.details.archived, undefined);
      assert.equal(fs.existsSync(paths.currentDir), true);
      assert.equal(fs.readFileSync(handoverPath, "utf8"), originalDraft);
    }

    // Concurrent token invalidation before close archives -> refuses E_STALE_REV or E_NOT_OWNER and never archives
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paths = resolveRun(repoRoot);
      const handoverPath = path.join(planDir, "handover.md");
      let simulated = false;
      const racingFs = {
        ...fs,
        existsSync(p) {
          if (!simulated && path.resolve(p) === path.resolve(handoverPath)) {
            simulated = true;
            const { run: cur } = readRun(paths);
            writeRun(
              paths,
              {
                ...cur,
                owner: {
                  ...cur.owner,
                  tokenHash: hashToken("f".repeat(64))
                }
              },
              cur.rev
            );
          }
          return fs.existsSync(p);
        }
      };

      seedClosable(repoRoot, started.json.token);
      const revAfterSeed = readRun(paths).run.rev;
      const res = await closeCmd.run(
        ["--token", started.json.token, "--json"],
        makeCmdCtx(repoRoot, { fs: racingFs })
      );
      assert.equal(simulated, true, "interleaved token rotation hook must have fired");
      assert.equal(res.exitCode, 2);
      assert.ok(
        res.result.code === "E_STALE_REV" || res.result.code === "E_NOT_OWNER",
        `expected E_STALE_REV or E_NOT_OWNER, got ${res.result.code}`
      );
      assert.equal(fs.existsSync(paths.currentDir), true, "currentDir must remain intact");
      assert.notEqual(
        fs.readFileSync(handoverPath, "utf8").split(/\r?\n/, 1)[0],
        "Outcome: closed",
        "handover.md must remain a draft"
      );
      assert.equal(readRun(paths).run.rev, revAfterSeed + 1);
    }
  });

  test("AC-3: close, resume, pause, and takeover return E_STATE_CORRUPT on unparsable and schema-invalid run.json", async (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    const validRun = readRun(paths).run;

    const corruptPayloads = [
      ["unparsable JSON", "{broken json"],
      ["schema-invalid JSON", JSON.stringify({ ...validRun, status: "CLOSED" })]
    ];

    for (const [label, raw] of corruptPayloads) {
      fs.writeFileSync(paths.runFile, raw, "utf8");

      const closeRes = await closeCmd.run(["--token", tok, "--json"], makeCmdCtx(repoRoot));
      assert.equal(closeRes.exitCode, 2, `close (${label}) must exit 2`);
      assert.equal(closeRes.result.code, "E_STATE_CORRUPT", `close (${label}) must return E_STATE_CORRUPT`);

      const resumeRes = await ownerCmd.resume(["--as", "claude", "--json"], makeCmdCtx(repoRoot));
      assert.equal(resumeRes.exitCode, 2, `resume (${label}) must exit 2`);
      assert.equal(resumeRes.result.code, "E_STATE_CORRUPT", `resume (${label}) must return E_STATE_CORRUPT`);

      const pauseRes = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(pauseRes.exitCode, 2, `pause (${label}) must exit 2`);
      assert.equal(pauseRes.result.code, "E_STATE_CORRUPT", `pause (${label}) must return E_STATE_CORRUPT`);

      const takeoverRes = await ownerCmd.takeover(
        ["--as", "codex", "--json"],
        makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) })
      );
      assert.equal(takeoverRes.exitCode, 2, `takeover (${label}) must exit 2`);
      assert.equal(takeoverRes.result.code, "E_STATE_CORRUPT", `takeover (${label}) must return E_STATE_CORRUPT`);
    }
  });

  test("AC-7 / TC-06: abort valid run, abort corrupt run to _corrupt/, and handle EXDEV via injected ctx.fs", async (t) => {
    // Valid abort
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      const paths = resolveRun(repoRoot);

      const aborted = await abortCmd.abort(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(aborted.exitCode, 0);
      assert.equal(aborted.result.ok, true);
      assert.equal(fs.existsSync(paths.currentDir), false);
      const archivedRun = JSON.parse(
        fs.readFileSync(path.join(repoRoot, aborted.result.archived, "run.json"), "utf8")
      );
      assert.equal(archivedRun.outcome, "aborted");
    }

    // Corrupt abort -> _corrupt/ with byte-identical run.json
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      const paths = resolveRun(repoRoot);
      const corruptBytes = Buffer.from("{corrupt-raw-bytes\n", "utf8");
      fs.writeFileSync(paths.runFile, corruptBytes);

      const wrongConfirm = await abortCmd.abort(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(wrongConfirm.exitCode, 2);
      assert.equal(wrongConfirm.result.code, "E_HUMAN_REQUIRED");

      const okAbort = await abortCmd.abort(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["abort"]) }));
      assert.equal(okAbort.exitCode, 0);
      assert.equal(okAbort.result.ok, true);
      assert.match(okAbort.result.archived, /\/_corrupt\/\d{8}T\d{6}Z$/);
      assert.equal(fs.existsSync(paths.currentDir), false);
      assert.deepEqual(
        fs.readFileSync(path.join(repoRoot, okAbort.result.archived, "run.json")),
        corruptBytes
      );
    }

    // EXDEV on close via injected ctx.fs.renameSync -> E_ARCHIVE_FAILED, currentDir intact, no handover.md
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      const paths = resolveRun(repoRoot);
      const fakeFs = {
        ...fs,
        renameSync() {
          const e = new Error("EXDEV");
          e.code = "EXDEV";
          throw e;
        }
      };

      seedClosable(repoRoot, started.json.token);
      const res = await closeCmd.run(
        ["--token", started.json.token, "--json"],
        makeCmdCtx(repoRoot, { fs: fakeFs })
      );
      assert.equal(res.exitCode, 2);
      assert.equal(res.result.code, "E_ARCHIVE_FAILED");
      assert.equal(fs.existsSync(paths.currentDir), true);
      assert.notEqual(
        fs.readFileSync(path.join(planDir, "handover.md"), "utf8").split(/\r?\n/, 1)[0],
        "Outcome: closed"
      );

      const abortRes = await abortCmd.abort(
        ["--json"],
        makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]), fs: fakeFs })
      );
      assert.equal(abortRes.exitCode, 2);
      assert.equal(abortRes.result.code, "E_ARCHIVE_FAILED");
      assert.equal(fs.existsSync(paths.currentDir), true);
    }
  });

  test("NFR: non-verify CLI commands each make <= 5 git spawns", (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX git wrapper shim");
      return;
    }
    const whichRes = spawnSync("which", ["git"], { encoding: "utf8" });
    const realGit = String(whichRes.stdout ?? "").trim();
    assert.ok(realGit, "real git binary must be locatable");

    // Both kinds of system config, so the count does not depend on the machine.
    for (const system of ["", "[core]\n\tautocrlf = true\n"]) {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t);
      const binDir = makeTempDir(t, "swarm-git-count-");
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
      const env = {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GIT_CONFIG_SYSTEM: systemFile,
        GIT_CONFIG_NOSYSTEM: undefined
      };
      const measure = (args) => {
        fs.writeFileSync(countFile, "", "utf8");
        const res = runSwarmCli(args, { cwd: repoRoot, env });
        const calls = fs.readFileSync(countFile, "utf8").split("\n").filter(Boolean);
        const count = calls.filter((c) => !/ config /.test(c)).length;
        return { res, count, lookups: calls.length - count };
      };

      const s = measure(["start", planRelDir, "--as", "claude", "--json"]);
      assert.equal(s.res.status, 0);
      assert.ok(s.count <= 5, `start spawned git ${s.count} times (> 5)`);
      assert.ok(s.lookups <= 2, `start looked the config up ${s.lookups} times (> 2)`);

      const st = measure(["status", "--json"]);
      assert.equal(st.res.status, 0);
      assert.ok(st.count <= 5, `status spawned git ${st.count} times (> 5)`);
      assert.ok(st.lookups <= 2, `status looked the config up ${st.lookups} times (> 2)`);

      const r = measure(["resume", "--as", "claude", "--json"]);
      assert.equal(r.res.status, 0);
      assert.ok(r.count <= 5, `resume spawned git ${r.count} times (> 5)`);
      assert.ok(r.lookups <= 2, `resume looked the config up ${r.lookups} times (> 2)`);

      seedClosable(repoRoot, r.res.json.token);
      const c = measure(["close", "--token", r.res.json.token, "--json"]);
      assert.equal(c.res.status, 0);
      assert.ok(c.count <= 5, `close spawned git ${c.count} times (> 5)`);
      assert.ok(c.lookups <= 2, `close looked the config up ${c.lookups} times (> 2)`);
    }
  });

  test("regression: close refuses dangling symlink at handover.md with E_NO_LESSONS (NO_HANDOVER) and leaves currentDir intact", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, started.json.token);
    const revBefore = readRun(paths).run.rev;

    const missingTarget = path.join(makeTempDir(t, "swarm-dangling-"), "does-not-exist.md");
    fs.rmSync(path.join(planDir, "handover.md"), { force: true });
    fs.symlinkSync(missingTarget, path.join(planDir, "handover.md"));

    const res = await closeCmd.run(["--token", started.json.token, "--json"], makeCmdCtx(repoRoot));
    assert.equal(res.exitCode, 2);
    assert.equal(res.result.code, "E_NO_LESSONS");
    assert.ok(
      res.result.details.failures.some((f) => f.code === "E_NO_LESSONS" && f.reason === "NO_HANDOVER"),
      `expected NO_HANDOVER in failures, got ${JSON.stringify(res.result.details.failures)}`
    );
    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.rev, revBefore);
    assert.equal(fs.existsSync(missingTarget), false);
  });
});
