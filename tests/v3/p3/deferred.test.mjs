import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as amendCmd from "../../../scripts/lib/cmd/amend.mjs";
import { resolveContractPaths } from "../../../scripts/lib/cmd/guards.mjs";
import { planFp } from "../../../scripts/lib/git.mjs";
import { loadModels } from "../../../scripts/lib/models.mjs";
import { resolveRun } from "../../../scripts/lib/run.mjs";
import { validate } from "../../../scripts/lib/schema.mjs";
import {
  REPO_ROOT,
  makeCmdCtx,
  makePlanObject,
  makeTempDir,
  makeTempRepo,
  runSwarmCli
} from "../helpers.mjs";

describe("P3 AC-9 / TC-01, TC-05: deferred findings (schema $ref pre-scan, task flags, shared contract resolver, amend checkPlan)", () => {
  test("AC-9 / TC-05: schema validate() pre-scans cross-file $ref targets even under absent optional properties and handles $ref cycles", () => {
    const mainSchema = {
      $id: "main.schema.json",
      type: "object",
      properties: {
        opt: { $ref: "sibling.schema.json#/$defs/item" }
      }
    };
    const badSibling = {
      $id: "sibling.schema.json",
      $defs: {
        item: {
          type: "string",
          notASupportedKeyword: true
        }
      }
    };
    const res = validate(mainSchema, {}, {
      schemas: {
        "main.schema.json": mainSchema,
        "sibling.schema.json": badSibling
      }
    });
    assert.equal(res.ok, false, "unsupported keyword in sibling schema under absent optional $ref must fail");
    assert.ok(Array.isArray(res.errors) && res.errors.length > 0);

    // Cyclic cross-file $ref with valid keywords must terminate and succeed
    const cycA = {
      $id: "cyc-a.schema.json",
      type: "object",
      properties: {
        next: { $ref: "cyc-b.schema.json" }
      }
    };
    const cycB = {
      $id: "cyc-b.schema.json",
      type: "object",
      properties: {
        back: { $ref: "cyc-a.schema.json" }
      }
    };
    const cycRes = validate(cycA, {}, {
      schemas: {
        "cyc-a.schema.json": cycA,
        "cyc-b.schema.json": cycB
      }
    });
    assert.equal(cycRes.ok, true, `cyclic valid $ref should pass: ${JSON.stringify(cycRes.errors)}`);
  });

  test("AC-9 / TC-01: task start|done|fail with --token \"\" return E_NOT_OWNER; task fail validates id and --exit at parse time", (t) => {
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    // 1. Parse-time validation of task fail missing id and bad --exit happens before resolveRun (even outside git repo)
    const nonRepoDir = makeTempDir(t, "swarm-p3-nonrepo-");
    {
      const missingId = runSwarmCli(["task", "fail", "--exit", "error", "--token", "0".repeat(64), "--json"], {
        cwd: nonRepoDir
      });
      assert.equal(missingId.status, 64);
      assert.equal(missingId.json?.code, "E_USAGE");

      const badExit = runSwarmCli(["task", "fail", "t-1", "--exit", "bogus", "--token", "0".repeat(64), "--json"], {
        cwd: nonRepoDir
      });
      assert.equal(badExit.status, 64);
      assert.equal(badExit.json?.code, "E_USAGE");
    }

    // 2. Active run: --token "" -> E_NOT_OWNER (exit 2) for start, done, fail; unknown id stays after token check
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      const sEmpty = runSwarmCli(["task", "start", "t-1", "--model", m, "--token", "", "--json"], { cwd: repoRoot });
      assert.equal(sEmpty.status, 2);
      assert.equal(sEmpty.json?.code, "E_NOT_OWNER");

      const dEmpty = runSwarmCli(["task", "done", "t-1", "--token", "", "--json"], { cwd: repoRoot });
      assert.equal(dEmpty.status, 2);
      assert.equal(dEmpty.json?.code, "E_NOT_OWNER");

      const fEmpty = runSwarmCli(["task", "fail", "t-1", "--exit", "error", "--token", "", "--json"], {
        cwd: repoRoot
      });
      assert.equal(fEmpty.status, 2);
      assert.equal(fEmpty.json?.code, "E_NOT_OWNER");

      // Unknown task id with wrong token -> E_NOT_OWNER (after token check)
      const fUnknownBadTok = runSwarmCli(
        ["task", "fail", "no-such-task", "--exit", "error", "--token", "0".repeat(64), "--json"],
        { cwd: repoRoot }
      );
      assert.equal(fUnknownBadTok.status, 2);
      assert.equal(fUnknownBadTok.json?.code, "E_NOT_OWNER");

      // Unknown task id with valid token -> E_USAGE (64)
      const fUnknownValidTok = runSwarmCli(
        ["task", "fail", "no-such-task", "--exit", "error", "--token", tok, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(fUnknownValidTok.status, 64);
      assert.equal(fUnknownValidTok.json?.code, "E_USAGE");
    }
  });

  test("AC-9: status.mjs uses shared 3-arg resolveContractPaths without private readContractPaths", (t) => {
    const statusSrc = fs.readFileSync(path.join(REPO_ROOT, "scripts", "lib", "cmd", "status.mjs"), "utf8");
    assert.equal(/\bfunction\s+readContractPaths\b/.test(statusSrc), false, "status.mjs must drop readContractPaths");
    assert.match(statusSrc, /\bresolveContractPaths\b/);

    // Direct 3-arg signature check: resolveContractPaths(absPlanDir, snapshot, fs)
    const { repoRoot, specDir, planDir, planRelDir } = makeTempRepo(t, {
      contracts: { "contracts/api.txt": "v1\n" },
      plan: makePlanObject({ id: "01-demo", contracts: ["contracts/api.txt"] })
    });

    assert.deepEqual(
      resolveContractPaths(planDir, { planJson: JSON.stringify({ contracts: ["contracts/from-snap.txt"] }) }, fs),
      ["contracts/from-snap.txt"]
    );
    assert.deepEqual(
      resolveContractPaths(planDir, { contracts: { "contracts/from-keys.txt": "x" } }, fs),
      ["contracts/from-keys.txt"]
    );
    assert.deepEqual(resolveContractPaths(planDir, null, fs), ["contracts/api.txt"]);

    // End-to-end status detects contract edit via shared resolver
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    fs.writeFileSync(path.join(specDir, "contracts", "api.txt"), "v2\n", "utf8");
    const st = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(st.status, 0);
    assert.equal(st.json?.planChanged, true);
  });

  test("AC-9 / TC-05: plan amend runs full checkPlan (cycle, unknown dep, overlap -> E_PLAN_INVALID, run.json unchanged) and reads plan files once", async (t) => {
    const basePlan = makePlanObject({
      id: "01-demo",
      tasks: [
        { id: "t-1", role: "code-agent", globs: ["src/a/**"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-2", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: [], acs: ["AC-1"] }
      ]
    });
    const { repoRoot, planDir, planRelDir } = makeTempRepo(t, { plan: basePlan });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    const planJsonPath = path.join(planDir, "plan.json");

    const invalidAmendments = [
      [
        "task dep cycle",
        {
          ...basePlan,
          tasks: [
            { id: "t-1", role: "code-agent", globs: ["src/a/**"], weight: "normal", deps: ["t-2"], acs: ["AC-1"] },
            { id: "t-2", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: ["t-1"], acs: ["AC-1"] }
          ]
        }
      ],
      [
        "unknown dep",
        {
          ...basePlan,
          tasks: [
            { id: "t-1", role: "code-agent", globs: ["src/a/**"], weight: "normal", deps: ["t-missing"], acs: ["AC-1"] },
            { id: "t-2", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: [], acs: ["AC-1"] }
          ]
        }
      ],
      [
        "overlapping globs",
        {
          ...basePlan,
          tasks: [
            { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] },
            { id: "t-2", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: [], acs: ["AC-1"] }
          ]
        }
      ]
    ];

    for (const [label, badPlan] of invalidAmendments) {
      const beforeRunBytes = fs.readFileSync(paths.runFile);
      fs.writeFileSync(planJsonPath, `${JSON.stringify(badPlan, null, 2)}\n`, "utf8");
      const res = runSwarmCli(["plan", "amend", "--reason", `try ${label}`, "--token", tok, "--json"], {
        cwd: repoRoot
      });
      assert.equal(res.status, 2, `${label} must exit 2`);
      assert.equal(res.json?.code, "E_PLAN_INVALID", `${label} must fail with E_PLAN_INVALID`);
      assert.deepEqual(fs.readFileSync(paths.runFile), beforeRunBytes, `${label} must leave run.json unchanged`);
    }

    // Single-read check: mutating plan.json on disk immediately after first readFileSync must not affect validation or planFp
    const validAmended = {
      ...basePlan,
      tasks: [
        { id: "t-1", role: "code-agent", globs: ["src/a/**", "src/c/**"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-2", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: [], acs: ["AC-1"] }
      ]
    };
    fs.writeFileSync(planJsonPath, `${JSON.stringify(validAmended, null, 2)}\n`, "utf8");
    const expectedFp = planFp(planDir, []);

    let planJsonReads = 0;
    const singleReadFs = {
      ...fs,
      readFileSync(p, opts) {
        const data = fs.readFileSync(p, opts);
        if (typeof p === "string" && path.resolve(p) === path.resolve(planJsonPath)) {
          planJsonReads++;
          if (planJsonReads === 1) {
            fs.writeFileSync(planJsonPath, "{corrupted-after-first-read", "utf8");
          }
        }
        return data;
      }
    };

    const singleRes = await amendCmd.amend(
      ["--reason", "expand globs single-read", "--token", tok, "--json"],
      makeCmdCtx(repoRoot, { fs: singleReadFs })
    );
    assert.equal(singleRes.exitCode, 0, `single-read amend failed: ${JSON.stringify(singleRes)}`);
    assert.equal(planJsonReads, 1, `plan.json must be read once, observed ${planJsonReads} reads`);
    assert.equal(singleRes.result?.planFp, expectedFp, "planFp must match the first-read bytes");
  });

  test("AC-9: plan amend rejects non-object plan.json (null, [], 42) with E_PLAN_INVALID and leaves run.json byte-identical", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    const planJsonPath = path.join(planDir, "plan.json");

    for (const raw of ["null", "[]", "42"]) {
      const beforeRunBytes = fs.readFileSync(paths.runFile);
      fs.writeFileSync(planJsonPath, `${raw}\n`, "utf8");
      const res = runSwarmCli(["plan", "amend", "--reason", `try ${raw}`, "--token", tok, "--json"], {
        cwd: repoRoot
      });
      assert.equal(res.status, 2, `plan amend for plan.json=${raw} must exit 2`);
      assert.equal(res.json?.code, "E_PLAN_INVALID", `plan amend for plan.json=${raw} must fail with E_PLAN_INVALID`);
      assert.deepEqual(
        fs.readFileSync(paths.runFile),
        beforeRunBytes,
        `plan amend for plan.json=${raw} must leave run.json byte-identical`
      );
    }
  });

  test("AC-9: plan amend with two contracts (one CRLF) returns planFp matching git.mjs planFp and leaves status planChanged false", (t) => {
    const contracts = ["contracts/b-crlf.txt", "contracts/a-lf.txt"];
    const { repoRoot, specDir, planDir, planRelDir } = makeTempRepo(t, {
      contracts: {
        "contracts/b-crlf.txt": "line 1\r\nline 2\r\n",
        "contracts/a-lf.txt": "alpha\nbeta\n"
      },
      plan: makePlanObject({
        id: "01-demo",
        contracts
      })
    });
    assert.ok(
      fs.readFileSync(path.join(specDir, "contracts", "b-crlf.txt"), "utf8").includes("\r\n"),
      "CRLF fixture contract must contain CRLF line endings"
    );

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Edit only plan.md so the amend stays non-risky
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Demo Plan\n\nUpdated prose only.\n", "utf8");
    const expectedFp = planFp(planDir, contracts);

    const amendRes = runSwarmCli(
      ["plan", "amend", "--reason", "prose update with contracts", "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(amendRes.status, 0, amendRes.stdout || amendRes.stderr);
    assert.equal(amendRes.json?.ok, true);
    assert.equal(amendRes.json?.human, false);
    assert.equal(amendRes.json?.planFp, expectedFp);

    const statusRes = runSwarmCli(["status", "--json"], { cwd: repoRoot });
    assert.equal(statusRes.status, 0, statusRes.stdout || statusRes.stderr);
    assert.equal(statusRes.json?.planChanged, false);
  });
});
