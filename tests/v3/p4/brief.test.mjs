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
  makePlanObject,
  makeTestFirstRepo,
  runSwarmCli
} from "../helpers.mjs";

const VERIFY_ENV = { NODE_TEST_CONTEXT: undefined };

describe("P4 AC-6 / TC-01: task brief <id> [--json]", () => {
  test("AC-6: task brief --json returns all pinned keys, contract paths, role-specific rules, and markdown output without --json", (t) => {
    const ac1 = { id: "AC-1", ears: "WHEN one THE SYSTEM SHALL handle one." };
    const ac2 = { id: "AC-2", ears: "WHEN two THE SYSTEM SHALL handle two." };
    const plan = makePlanObject({
      id: "01-demo",
      acs: [ac1, ac2],
      contracts: ["contracts/api.md", "contracts/schema.json"],
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "heavy",
          deps: [],
          acs: ["AC-1", "AC-2"]
        },
        {
          id: "t-1",
          role: "code-agent",
          globs: ["src/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: ["AC-1"]
        }
      ]
    });
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      plan,
      contracts: {
        "contracts/api.md": "# API Contract\n",
        "contracts/schema.json": "{}\n"
      }
    });

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const paths = resolveRun(repoRoot);
    const runBytesBefore = fs.readFileSync(paths.runFile);

    // test-agent brief (tokenless)
    const testBrief = runSwarmCli(["task", "brief", "t-test", "--json"], { cwd: repoRoot });
    assert.equal(testBrief.status, 0, testBrief.stdout || testBrief.stderr);
    assert.deepEqual(testBrief.json, {
      ok: true,
      task: "t-test",
      role: "test-agent",
      weight: "heavy",
      state: "pending",
      deps: [],
      globs: ["tests/**"],
      acs: [ac1, ac2],
      contracts: [
        "docs/specs/2026-12-20-demo/contracts/api.md",
        "docs/specs/2026-12-20-demo/contracts/schema.json"
      ],
      redTests: [],
      redStatus: "missing",
      exitRecord: ".swarm/current/tasks/t-test/exit.md",
      rules: ["R-002", "R-003", "R-004", "R-011", "R-020", "R-021"]
    });

    // builder brief (tokenless)
    const builderBrief = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(builderBrief.status, 0, builderBrief.stdout || builderBrief.stderr);
    assert.deepEqual(builderBrief.json, {
      ok: true,
      task: "t-1",
      role: "code-agent",
      weight: "normal",
      state: "pending",
      deps: ["t-test"],
      globs: ["src/**"],
      acs: [ac1],
      contracts: [
        "docs/specs/2026-12-20-demo/contracts/api.md",
        "docs/specs/2026-12-20-demo/contracts/schema.json"
      ],
      redTests: [],
      redStatus: "missing",
      exitRecord: ".swarm/current/tasks/t-1/exit.md",
      rules: ["R-001", "R-004", "R-011", "R-020", "R-021"]
    });

    // Human markdown output (without --json)
    const human = runSwarmCli(["task", "brief", "t-1"], { cwd: repoRoot });
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /^#+ /m);
    assert.ok(human.stdout.includes("t-1"));
    assert.ok(human.stdout.includes("AC-1"));
    assert.ok(human.stdout.includes("docs/specs/2026-12-20-demo/contracts/api.md"));
    assert.ok(human.stdout.includes("R-001"));

    // run.json bytes untouched
    assert.deepEqual(fs.readFileSync(paths.runFile), runBytesBefore);
  });

  test("AC-6 / TC-01: task brief reads ACs from snapshot (not edited plan.json) and returns all ACs when task lists none", (t) => {
    const ac1 = { id: "AC-1", ears: "WHEN one THE SYSTEM SHALL keep snapshot one." };
    const ac2 = { id: "AC-2", ears: "WHEN two THE SYSTEM SHALL keep snapshot two." };
    const plan = makePlanObject({
      id: "01-demo",
      acs: [ac1, ac2],
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "normal",
          deps: [],
          acs: ["AC-1", "AC-2"]
        },
        {
          id: "t-1",
          role: "code-agent",
          globs: ["src/a/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: ["AC-1"]
        },
        {
          id: "t-empty-acs",
          role: "code-agent",
          globs: ["src/b/**"],
          weight: "light",
          deps: ["t-test"],
          acs: []
        },
        {
          id: "t-no-acs",
          role: "docs-agent",
          globs: ["docs/guide/**"],
          weight: "light",
          deps: ["t-test"]
        }
      ]
    });
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    // Mutate plan.json on disk after start (without amending)
    const edited = {
      ...plan,
      acs: [
        { id: "AC-1", ears: "WHEN edited THE SYSTEM SHALL NOT appear in brief." },
        { id: "AC-2", ears: "WHEN edited two THE SYSTEM SHALL NOT appear." },
        { id: "AC-3", ears: "WHEN added THE SYSTEM SHALL NOT appear." }
      ]
    };
    fs.writeFileSync(path.join(planDir, "plan.json"), `${JSON.stringify(edited, null, 2)}\n`, "utf8");

    const b1 = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(b1.status, 0, b1.stdout || b1.stderr);
    assert.deepEqual(b1.json?.acs, [ac1]);
    assert.deepEqual(b1.json?.contracts, []);

    const bEmpty = runSwarmCli(["task", "brief", "t-empty-acs", "--json"], { cwd: repoRoot });
    assert.equal(bEmpty.status, 0, bEmpty.stdout || bEmpty.stderr);
    assert.deepEqual(bEmpty.json?.acs, [ac1, ac2]);

    const bOmitted = runSwarmCli(["task", "brief", "t-no-acs", "--json"], { cwd: repoRoot });
    assert.equal(bOmitted.status, 0, bOmitted.stdout || bOmitted.stderr);
    assert.deepEqual(bOmitted.json?.acs, [ac1, ac2]);
    assert.deepEqual(bOmitted.json?.rules, ["R-001", "R-004", "R-011", "R-020", "R-021"]);
  });

  test("AC-6: task brief redStatus and redTests for missing, failed, and ok (filtered by task ACs vs all when none)", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;

    const plan = makePlanObject({
      id: "01-demo",
      acs: [
        { id: "AC-1", ears: "WHEN one THE SYSTEM SHALL pass one." },
        { id: "AC-2", ears: "WHEN two THE SYSTEM SHALL pass two." }
      ],
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "normal",
          deps: [],
          acs: ["AC-1", "AC-2"]
        },
        {
          id: "t-ac1",
          role: "code-agent",
          globs: ["src/a/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: ["AC-1"]
        },
        {
          id: "t-ac2",
          role: "code-agent",
          globs: ["src/b/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: ["AC-2"]
        },
        {
          id: "t-all",
          role: "code-agent",
          globs: ["src/c/**"],
          weight: "normal",
          deps: ["t-test"]
        }
      ]
    });
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // 1. missing
    const miss = runSwarmCli(["task", "brief", "t-ac1", "--json"], { cwd: repoRoot });
    assert.equal(miss.status, 0);
    assert.equal(miss.json?.redStatus, "missing");
    assert.deepEqual(miss.json?.redTests, []);

    // 2. failed (vacuous verify --red records ok: false)
    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "tests", "ac1.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 1); });\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoRoot, "tests", "ac2.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-2", () => { assert.equal(version, 2); });\n`,
      "utf8"
    );
    const failedRed = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(failedRed.status, 2);
    assert.equal(failedRed.json?.code, "E_VACUOUS_TEST");

    const failedBrief = runSwarmCli(["task", "brief", "t-ac1", "--json"], { cwd: repoRoot });
    assert.equal(failedBrief.status, 0);
    assert.equal(failedBrief.json?.redStatus, "failed");
    assert.deepEqual(failedBrief.json?.redTests, []);

    // 3. ok — both tests fail at base; brief filters redTests by task ACs
    fs.writeFileSync(
      path.join(repoRoot, "tests", "ac1.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { version } from "../src/app.js";\ntest("AC-1", () => { assert.equal(version, 2); });\n`,
      "utf8"
    );
    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const okRed = runSwarmCli(["verify", "--red", "--token", tok, "--json"], {
      cwd: repoRoot,
      env: VERIFY_ENV
    });
    assert.equal(okRed.status, 0, okRed.stdout || okRed.stderr);
    assert.equal(okRed.json?.pass, true);

    const b1 = runSwarmCli(["task", "brief", "t-ac1", "--json"], { cwd: repoRoot });
    assert.equal(b1.status, 0);
    assert.equal(b1.json?.redStatus, "ok");
    assert.deepEqual(b1.json?.redTests, ["tests/ac1.test.mjs"]);

    const b2 = runSwarmCli(["task", "brief", "t-ac2", "--json"], { cwd: repoRoot });
    assert.equal(b2.status, 0);
    assert.equal(b2.json?.redStatus, "ok");
    assert.deepEqual(b2.json?.redTests, ["tests/ac2.test.mjs"]);

    const bAll = runSwarmCli(["task", "brief", "t-all", "--json"], { cwd: repoRoot });
    assert.equal(bAll.status, 0);
    assert.equal(bAll.json?.redStatus, "ok");
    assert.deepEqual(bAll.json?.redTests, ["tests/ac1.test.mjs", "tests/ac2.test.mjs"]);
  });

  test("AC-6: task brief works while PAUSED without a token and leaves run.json bytes unchanged", async (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(paused.exitCode, 0);
    assert.equal(paused.result?.status, "PAUSED");

    const paths = resolveRun(repoRoot);
    const runBytesBefore = fs.readFileSync(paths.runFile);
    const revBefore = readRun(paths).run.rev;

    const brief = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(brief.status, 0, brief.stdout || brief.stderr);
    assert.equal(brief.json?.ok, true);
    assert.equal(brief.json?.task, "t-1");
    assert.equal(brief.json?.state, "pending");

    assert.equal(readRun(paths).run.rev, revBefore);
    assert.deepEqual(fs.readFileSync(paths.runFile), runBytesBefore);
  });

  test("AC-6: task brief error handling (E_NO_RUN, unknown/missing id -> E_USAGE exit 64, E_STATE_CORRUPT)", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);

    // No active run -> E_NO_RUN
    const noRun = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(noRun.status, 2);
    assert.equal(noRun.json?.code, "E_NO_RUN");

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const paths = resolveRun(repoRoot);

    // Unknown task id -> E_USAGE exit 64
    const unknown = runSwarmCli(["task", "brief", "t-unknown", "--json"], { cwd: repoRoot });
    assert.equal(unknown.status, 64);
    assert.equal(unknown.json?.code, "E_USAGE");

    // Missing task id -> E_USAGE exit 64
    const missing = runSwarmCli(["task", "brief", "--json"], { cwd: repoRoot });
    assert.equal(missing.status, 64);
    assert.equal(missing.json?.code, "E_USAGE");

    // Corrupt run.json -> E_STATE_CORRUPT exit 2
    fs.writeFileSync(paths.runFile, "{corrupt json\n", "utf8");
    const corrupt = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(corrupt.status, 2);
    assert.equal(corrupt.json?.code, "E_STATE_CORRUPT");
  });
});
