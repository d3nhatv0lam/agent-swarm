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

describe("P4 AC-6 / v3.1: task brief <id> [--json]", () => {
  test("AC-6: task brief --json returns all v3.1 pinned keys, contractNotes, testFiles, role-specific rules, and markdown output without --json", (t) => {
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
    const planMd = [
      "# Demo Plan",
      "",
      "## Contracts",
      "- `export function parse(input: string): Result`",
      "- `export const MAX_ITEMS = 100`",
      "",
      "## Open Questions",
      "None.",
      ""
    ].join("\n");
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      plan,
      planMd,
      contracts: {
        "contracts/api.md": "# API Contract\n",
        "contracts/schema.json": "{}\n"
      }
    });

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const paths = resolveRun(repoRoot);
    const runBytesBefore = fs.readFileSync(paths.runFile);

    const expectedNotes = "- `export function parse(input: string): Result`\n- `export const MAX_ITEMS = 100`";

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
      contractNotes: expectedNotes,
      testFiles: [],
      exitRecord: ".swarm/current/tasks/t-test/exit.md",
      rules: ["R-004", "R-011", "R-020", "R-021"]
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
      contractNotes: expectedNotes,
      testFiles: [],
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
    assert.ok(human.stdout.includes("## contractNotes"));
    assert.ok(human.stdout.includes("export function parse(input: string): Result"));
    assert.ok(human.stdout.includes("## testFiles"));
    assert.ok(human.stdout.includes("R-001"));

    // run.json bytes untouched
    assert.deepEqual(fs.readFileSync(paths.runFile), runBytesBefore);
  });

  test("AC-6 / TC-01: task brief reads ACs and contractNotes from snapshot (not edited plan files) and returns all ACs when task lists none", (t) => {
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
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, {
      plan,
      planMd: "# Snap\n\n## Contracts\n- snapshot-contract-v1\n\n## Out of Scope\nNone.\n"
    });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    // Mutate plan.json and plan.md on disk after start (without amending)
    const edited = {
      ...plan,
      acs: [
        { id: "AC-1", ears: "WHEN edited THE SYSTEM SHALL NOT appear in brief." },
        { id: "AC-2", ears: "WHEN edited two THE SYSTEM SHALL NOT appear." },
        { id: "AC-3", ears: "WHEN added THE SYSTEM SHALL NOT appear." }
      ]
    };
    fs.writeFileSync(path.join(planDir, "plan.json"), `${JSON.stringify(edited, null, 2)}\n`, "utf8");
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Edited\n\n## Contracts\n- edited-contract\n", "utf8");

    const b1 = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(b1.status, 0, b1.stdout || b1.stderr);
    assert.deepEqual(b1.json?.acs, [ac1]);
    assert.deepEqual(b1.json?.contracts, []);
    assert.equal(b1.json?.contractNotes, "- snapshot-contract-v1");

    const bEmpty = runSwarmCli(["task", "brief", "t-empty-acs", "--json"], { cwd: repoRoot });
    assert.equal(bEmpty.status, 0, bEmpty.stdout || bEmpty.stderr);
    assert.deepEqual(bEmpty.json?.acs, [ac1, ac2]);

    const bOmitted = runSwarmCli(["task", "brief", "t-no-acs", "--json"], { cwd: repoRoot });
    assert.equal(bOmitted.status, 0, bOmitted.stdout || bOmitted.stderr);
    assert.deepEqual(bOmitted.json?.acs, [ac1, ac2]);
    assert.deepEqual(bOmitted.json?.rules, ["R-001", "R-004", "R-011", "R-020", "R-021"]);
  });

  test("AC-6: task brief collects testFiles from done test-agent tasks (excluding deleted files and running test tasks)", (t) => {
    const models = loadModels(REPO_ROOT);
    const model = models.weights.normal[0].model;
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      extraFiles: { "tests/deleted.test.mjs": "export const old = 1;\n" }
    });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Pending test-agent -> empty testFiles
    const before = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(before.status, 0);
    assert.deepEqual(before.json?.testFiles, []);

    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", model, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.writeFileSync(path.join(repoRoot, "tests", "b.test.mjs"), "// b\n", "utf8");
    fs.writeFileSync(path.join(repoRoot, "tests", "a.test.mjs"), "// a\n", "utf8");
    fs.unlinkSync(path.join(repoRoot, "tests", "deleted.test.mjs"));

    // Still running -> empty testFiles
    const whileRunning = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(whileRunning.status, 0);
    assert.deepEqual(whileRunning.json?.testFiles, []);

    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );

    const afterDone = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(afterDone.status, 0);
    assert.deepEqual(afterDone.json?.testFiles, ["tests/a.test.mjs", "tests/b.test.mjs"]);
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
