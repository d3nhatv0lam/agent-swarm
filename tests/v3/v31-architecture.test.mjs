import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveArgv } from "../../scripts/lib/proc.mjs";
import { loadSchemas, readConfig, validate } from "../../scripts/lib/schema.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  makePlanObject,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli
} from "./helpers.mjs";

const VERIFY_ENV = { NODE_TEST_CONTEXT: undefined };

describe("v3.1.0 Architecture & Runtime Spine", () => {
  test("1. Full review-reopen lifecycle: tasks done -> review FAIL -> task reopen -> root-cause fix -> task done -> verify -> review PASS -> close", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const paths = resolveRun(repoRoot);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Reopen on pending task -> E_BAD_TASK_STATE (R-036)
    const badReopen = runSwarmCli(["task", "reopen", "t-1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(badReopen.status, 2);
    assert.equal(badReopen.json?.code, "E_BAD_TASK_STATE");
    assert.equal(badReopen.json?.rule, "R-036");

    // Wave 1: t-test writes failing test expecting version === 2
    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "tests", "app.test.mjs"),
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { version } from "../src/app.js";',
        'test("AC-1: version is 2", () => { assert.equal(version, 2); });',
        ""
      ].join("\n"),
      "utf8"
    );
    assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    // Wave 2: t-1 writes initial buggy implementation
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2; // missing guard\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    assert.ok(readRun(paths).run.tasks.find((x) => x.id === "t-1").files["src/app.js"]);

    // Verify green & start spec review -> reviewer writes FAIL
    const v1 = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(v1.status, 0);
    assert.equal(v1.json?.pass, true);

    const r1 = runSwarmCli(["review", "start", "spec", "--model", "claude:opus", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(r1.status, 0, r1.stdout || r1.stderr);
    fs.writeFileSync(
      path.join(paths.currentDir, "reviews", "spec.md"),
      "# Review: spec\nVerdict: FAIL\nReason: Missing guard in src/app.js\n",
      "utf8"
    );

    // Reopen t-1 with reason -> state becomes pending, files unlocked, reopen logged in history
    const reopened = runSwarmCli(
      ["task", "reopen", "t-1", "--reason", "Spec review FAIL: add guard", "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(reopened.status, 0, reopened.stdout || reopened.stderr);
    assert.equal(reopened.json?.state, "pending");
    assert.equal(reopened.json?.reason, "Spec review FAIL: add guard");

    const t1Reopened = readRun(paths).run.tasks.find((x) => x.id === "t-1");
    assert.equal(t1Reopened.state, "pending");
    assert.equal(t1Reopened.files, undefined);
    const lastHist = t1Reopened.history[t1Reopened.history.length - 1];
    assert.equal(lastHist.event, "reopen");
    assert.equal(lastHist.reason, "Spec review FAIL: add guard");

    // Re-dispatch t-1, fix src/app.js, mark done, verify green, pass both reviews, close
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\nexport const guarded = true;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-1", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    const v2 = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(v2.status, 0);
    assert.equal(v2.json?.pass, true);

    for (const kind of ["spec", "quality"]) {
      const r = runSwarmCli(["review", "start", kind, "--model", "claude:opus", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(r.status, 0, r.stdout || r.stderr);
      fs.writeFileSync(
        path.join(paths.currentDir, "reviews", `${kind}.md`),
        `# Review: ${kind}\nVerdict: PASS\nEvidence:\n- src/app.js:1\n`,
        "utf8"
      );
    }

    fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- reopen flow verified\nLessons: none - test\n", "utf8");
    const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closed.status, 0, closed.stdout || closed.stderr);
    assert.equal(closed.json?.ok, true);
  });

  test("2. Multi-wave deps chain (t-test -> t-spine -> t-leaf -> t-docs) completes without deadlock while preserving done-file lock", (t) => {
    const plan = makePlanObject({
      id: "01-demo",
      tasks: [
        { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-spine", role: "code-agent", globs: ["src/spine/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] },
        { id: "t-leaf", role: "code-agent", globs: ["src/leaf/**"], weight: "normal", deps: ["t-spine"], acs: ["AC-1"] },
        { id: "t-docs", role: "docs-agent", globs: ["docs/guide/**"], weight: "light", deps: ["t-leaf"], acs: ["AC-1"] }
      ]
    });
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, { plan });
    const paths = resolveRun(repoRoot);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;

    // Starting downstream waves early fails with E_DEPS_OPEN
    const earlySpine = runSwarmCli(["task", "start", "t-spine", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(earlySpine.status, 2);
    assert.equal(earlySpine.json?.code, "E_DEPS_OPEN");

    // Wave 1: t-test (imports modules that do not exist yet; finishes cleanly without verify!)
    assert.equal(runSwarmCli(["task", "start", "t-test", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "tests", "chain.test.mjs"),
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { leafValue } from "../src/leaf/index.js";',
        'test("AC-1: leaf uses spine", () => { assert.equal(leafValue(), 42); });',
        ""
      ].join("\n"),
      "utf8"
    );
    assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    // Wave 2: t-spine (tests still red because leaf doesn't exist yet — NO deadlock!)
    assert.equal(runSwarmCli(["task", "start", "t-spine", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.mkdirSync(path.join(repoRoot, "src", "spine"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "src", "spine", "core.js"), "export const BASE = 40;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-spine", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    // Wave 3: t-leaf (tampering with locked t-spine file is still blocked by E_OUT_OF_SCOPE!)
    assert.equal(runSwarmCli(["task", "start", "t-leaf", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.mkdirSync(path.join(repoRoot, "src", "leaf"), { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, "src", "leaf", "index.js"),
      'import { BASE } from "../spine/core.js";\nexport const leafValue = () => BASE + 2;\n',
      "utf8"
    );
    fs.writeFileSync(path.join(repoRoot, "src", "spine", "core.js"), "export const BASE = 999;\n", "utf8");
    const tampered = runSwarmCli(["task", "done", "t-leaf", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(tampered.status, 2);
    assert.equal(tampered.json?.code, "E_OUT_OF_SCOPE");

    // Restore t-spine file -> t-leaf done succeeds
    fs.writeFileSync(path.join(repoRoot, "src", "spine", "core.js"), "export const BASE = 40;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-leaf", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    // Wave 4: t-docs
    assert.equal(runSwarmCli(["task", "start", "t-docs", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.mkdirSync(path.join(repoRoot, "docs", "guide"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "docs", "guide", "chain.md"), "# Chain Guide\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-docs", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    // Final green verify + reviews + close
    const green = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(green.status, 0);
    assert.equal(green.json?.pass, true);

    for (const kind of ["spec", "quality"]) {
      assert.equal(runSwarmCli(["review", "start", kind, "--model", "claude:opus", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
    }
    fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- 4-wave chain ok\nLessons: none - multi-wave\n", "utf8");
    const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(closed.status, 0, closed.stdout || closed.stderr);
  });

  test("3. review start enforces E_TASKS_OPEN and smart harness model diversity across claude, codex, and generic", (t) => {
    // 3a. claude: 2 reviewers (opus, sonnet) -> blocks when 1 unused remains; degrades to warning when both used
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          { id: "t-a", role: "code-agent", globs: ["src/a/**"], weight: "heavy", deps: [], acs: ["AC-1"] },
          { id: "t-b", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: [], acs: ["AC-1"] }
        ]
      });
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      // Open tasks -> E_TASKS_OPEN
      const openErr = runSwarmCli(["review", "start", "spec", "--model", "claude:opus", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(openErr.status, 2);
      assert.equal(openErr.json?.code, "E_TASKS_OPEN");
      assert.ok(openErr.json?.details?.open?.includes("t-a"));

      // Finish t-test, t-a with claude:opus, t-b with claude:sonnet
      for (const [id, m] of [["t-test", "claude:sonnet"], ["t-a", "claude:opus"], ["t-b", "claude:sonnet"]]) {
        assert.equal(runSwarmCli(["task", "start", id, "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        assert.equal(runSwarmCli(["task", "done", id, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      }

      // All claude:* reviewer models (opus, sonnet) used -> degrades to warning (exit 0)
      const degraded = runSwarmCli(["review", "start", "spec", "--model", "claude:opus", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(degraded.status, 0, degraded.stdout || degraded.stderr);
      assert.equal(degraded.json?.ok, true);
      assert.equal(degraded.json?.warnings?.length, 1);
      assert.equal(degraded.json?.warnings?.[0]?.kind, "model-diversity");
      assert.ok(degraded.json?.warnings?.[0]?.builders?.includes("claude:opus"));
    }

    // 3b. codex: 2 reviewers (codex:gpt-5.4, codex:o4-mini) -> blocks when o4-mini unused; warns when both used
    {
      const plan = makePlanObject({
        id: "01-demo",
        tasks: [
          { id: "t-a", role: "code-agent", globs: ["src/a/**"], weight: "heavy", deps: [], acs: ["AC-1"] },
          { id: "t-b", role: "docs-agent", globs: ["docs/a/**"], weight: "normal", deps: [], acs: ["AC-1"] }
        ]
      });
      const { repoRoot, planRelDir } = makeTestFirstRepo(t, { plan });
      const started = runSwarmCli(["start", planRelDir, "--as", "codex", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      for (const [id, m] of [["t-test", "codex:gpt-5.4"], ["t-a", "codex:gpt-5.4"], ["t-b", "codex:gpt-5.4"]]) {
        assert.equal(runSwarmCli(["task", "start", id, "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        assert.equal(runSwarmCli(["task", "done", id, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      }

      // codex:o4-mini is still unused -> codex:gpt-5.4 is blocked by E_MODEL_DIVERSITY
      const blocked = runSwarmCli(["review", "start", "spec", "--model", "codex:gpt-5.4", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(blocked.status, 2);
      assert.equal(blocked.json?.code, "E_MODEL_DIVERSITY");

      // Using codex:o4-mini passes with 0 warnings
      const diverse = runSwarmCli(["review", "start", "spec", "--model", "codex:o4-mini", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(diverse.status, 0, diverse.stdout || diverse.stderr);
      assert.deepEqual(diverse.json?.warnings, []);

      // Reopen t-b and finish with codex:o4-mini -> now both codex reviewers used -> warns (exit 0)
      assert.equal(runSwarmCli(["task", "reopen", "t-b", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      assert.equal(runSwarmCli(["task", "start", "t-b", "--model", "codex:o4-mini", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      assert.equal(runSwarmCli(["task", "done", "t-b", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

      const exhausted = runSwarmCli(["review", "start", "quality", "--model", "codex:gpt-5.4", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(exhausted.status, 0, exhausted.stdout || exhausted.stderr);
      assert.equal(exhausted.json?.warnings?.[0]?.kind, "model-diversity");
    }

    // 3c. generic: single model (generic:default) -> warns immediately (exit 0), never deadlocks
    {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "generic", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      for (const id of ["t-test", "t-1"]) {
        assert.equal(runSwarmCli(["task", "start", id, "--model", "generic:default", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        assert.equal(runSwarmCli(["task", "done", id, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      }

      const genRev = runSwarmCli(["review", "start", "spec", "--model", "generic:default", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(genRev.status, 0, genRev.stdout || genRev.stderr);
      assert.equal(genRev.json?.warnings?.[0]?.kind, "model-diversity");
      assert.deepEqual(genRev.json?.warnings?.[0]?.builders, ["generic:default"]);
    }
  });

  test("4. plan check, spec check, start, and plan amend reject [NEEDS CLARIFICATION] and non-None Open Questions", (t) => {
    // 4a. [NEEDS CLARIFICATION] marker rejected by plan check, spec check, and start
    {
      const { repoRoot, specDir, planRelDir } = makeTestFirstRepo(t, {
        withSpecJson: true,
        planMd: "# Plan\n\n## Objective\nSupport [NEEDS CLARIFICATION] auth mode.\n\n## Open Questions\nNone.\n"
      });
      const pc = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(pc.status, 2);
      assert.equal(pc.json?.code, "E_PLAN_INVALID");
      assert.ok(pc.json?.details?.errors?.some((e) => e.kind === "open-questions"));

      const sc = runSwarmCli(["spec", "check", path.relative(repoRoot, specDir), "--json"], { cwd: repoRoot });
      assert.equal(sc.status, 2);
      assert.ok(sc.json?.details?.plans?.[0]?.errors?.some((e) => e.kind === "open-questions"));

      const st = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(st.status, 2);
      assert.equal(st.json?.code, "E_PLAN_INVALID");
      assert.ok(st.json?.details?.errors?.some((e) => e.kind === "open-questions"));
    }

    // 4b. Unresolved ## Open Questions rejected by plan check, start, and plan amend
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, {
        planMd: "# Plan\n\n## Open Questions\n- Should retries use exponential backoff?\n"
      });
      const pc = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(pc.status, 2);
      assert.ok(pc.json?.details?.errors?.some((e) => e.kind === "open-questions"));

      const st = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(st.status, 2);
      assert.equal(st.json?.code, "E_PLAN_INVALID");

      // Resolve to None. -> plan check passes; test amend rejects re-introducing [NEEDS CLARIFICATION]
      fs.writeFileSync(path.join(planDir, "plan.md"), "# Plan\n\n## Open Questions\nNone.\n", "utf8");
      const pcOk = runSwarmCli(["plan", "check", planRelDir, "--json"], { cwd: repoRoot });
      assert.equal(pcOk.status, 0, pcOk.stdout || pcOk.stderr);
    }

    // 4c. plan amend rejects newly introduced [NEEDS CLARIFICATION]
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, {
        planMd: "# Plan\n\n## Open Questions\nNone.\n"
      });
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      fs.writeFileSync(path.join(planDir, "plan.md"), "# Plan\n\n[NEEDS CLARIFICATION]\n\n## Open Questions\nNone.\n", "utf8");
      const amendFail = runSwarmCli(["plan", "amend", "--reason", "draft note", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(amendFail.status, 2);
      assert.equal(amendFail.json?.code, "E_PLAN_INVALID");
      assert.ok(amendFail.json?.details?.errors?.some((e) => e.kind === "open-questions"));
    }
  });

  test("5. task brief returns testFiles from done test-agent tasks and verbatim contractNotes from ## Contracts", (t) => {
    const planMd = [
      "# Plan",
      "",
      "## Objective",
      "Build parser.",
      "",
      "## Contracts",
      "- [ADDED] `export function parseConfig(raw: string): Config`",
      "- [MODIFIED] `readConfig(paths)` returns `{ status, config, errors }`",
      "",
      "### Notes",
      "- Must never follow symlinks.",
      "",
      "## Test Matrix",
      "- TC-01: valid config",
      "",
      "## Open Questions",
      "None.",
      ""
    ].join("\n");

    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { planMd });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;

    assert.equal(runSwarmCli(["task", "start", "t-test", "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "tests", "parser.test.mjs"), "// test\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    const briefJson = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(briefJson.status, 0, briefJson.stdout || briefJson.stderr);
    assert.deepEqual(briefJson.json?.testFiles, ["tests/parser.test.mjs"]);
    assert.ok(briefJson.json?.contractNotes.includes("export function parseConfig(raw: string): Config"));
    assert.ok(briefJson.json?.contractNotes.includes("### Notes"));
    assert.equal(briefJson.json?.contractNotes.includes("TC-01"), false, "contractNotes must stop at next ## heading");

    const briefHuman = runSwarmCli(["task", "brief", "t-1"], { cwd: repoRoot });
    assert.equal(briefHuman.status, 0);
    assert.ok(briefHuman.stdout.includes("## contractNotes"));
    assert.ok(briefHuman.stdout.includes("export function parseConfig(raw: string): Config"));
    assert.ok(briefHuman.stdout.includes("## testFiles\n- tests/parser.test.mjs"));
  });

  test("6. Unified readConfig, README config sample validation, safe amend preserving verify, relaxed Lessons: none, and Windows .cmd resolution", (t) => {
    const schemas = loadSchemas(REPO_ROOT);

    // 6a. readConfig unit checks: missing, minimal ok (verify optional!), invalid dead fields, symlink rejection
    const dir = makeTempDir(t, "swarm-readcfg-");
    assert.deepEqual(readConfig({ configFile: path.join(dir, "missing.json") }, { schemas }), {
      status: "missing",
      config: null,
      errors: []
    });

    const minFile = path.join(dir, "minimal.json");
    fs.writeFileSync(minFile, JSON.stringify({ schema: "d3n-swarm/config@1" }), "utf8");
    const minRes = readConfig({ configFile: minFile }, { schemas });
    assert.equal(minRes.status, "ok");
    assert.equal(minRes.config.schema, "d3n-swarm/config@1");

    for (const dead of [
      { schema: "d3n-swarm/config@1", verify: { build: ["npm", "run", "build"] } },
      { schema: "d3n-swarm/config@1", verify: { testFile: ["node", "--test", "{file}"] } },
      { schema: "d3n-swarm/config@1", memoryDirs: ["/tmp/mem"] }
    ]) {
      const f = path.join(dir, "dead.json");
      fs.writeFileSync(f, JSON.stringify(dead), "utf8");
      const r = readConfig({ configFile: f }, { schemas });
      assert.equal(r.status, "invalid", `dead field config must be rejected: ${JSON.stringify(dead)}`);
    }

    if (process.platform !== "win32") {
      const linkFile = path.join(dir, "link.json");
      fs.symlinkSync(minFile, linkFile);
      const symRes = readConfig({ configFile: linkFile }, { schemas });
      assert.equal(symRes.status, "invalid");
    }

    // 6b. README.md JSON config sample passes config.schema.json
    const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    const jsonMatch = readme.match(/```json\r?\n([\s\S]*?)\r?\n```/);
    assert.ok(jsonMatch, "README.md must include a JSON config sample");
    const readmeCfg = JSON.parse(jsonMatch[1]);
    const readmeVal = validate(schemas["config.schema.json"], readmeCfg, { schemas });
    assert.equal(readmeVal.ok, true, `README.md config sample failed schema: ${JSON.stringify(readmeVal.errors)}`);
    assert.equal(readmeCfg.publish?.mode, "pr-only");

    // 6c. Safe amend preserves run.verify + relaxed "Lessons: none - reason" passes close
    {
      const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
      const paths = resolveRun(repoRoot);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const tok = started.json.token;

      for (const id of ["t-test", "t-1"]) {
        assert.equal(runSwarmCli(["task", "start", id, "--model", "claude:sonnet", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        assert.equal(runSwarmCli(["task", "done", id, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      }

      const green = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
      assert.equal(green.status, 0);
      assert.equal(green.json?.pass, true);
      const savedVerify = readRun(paths).run.verify;

      // Safe amend preserves run.verify
      fs.writeFileSync(path.join(planDir, "plan.md"), "# Updated prose\n\n## Open Questions\nNone.\n", "utf8");
      const amended = runSwarmCli(["plan", "amend", "--reason", "clarify prose", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(amended.status, 0, amended.stdout || amended.stderr);
      assert.deepEqual(readRun(paths).run.verify, savedVerify);

      // Re-run reviews on amended planFp & close with ASCII hyphen "Lessons: none - reason"
      for (const kind of ["spec", "quality"]) {
        assert.equal(runSwarmCli(["review", "start", kind, "--model", "claude:opus", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
        fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
      }
      fs.writeFileSync(path.join(planDir, "handover.md"), "## Pitfalls & Lessons\n- smooth\nLessons: none - no new pitfalls\n", "utf8");
      const closed = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(closed.status, 0, closed.stdout || closed.stderr);
      assert.equal(closed.json?.ok, true);
    }

    // 6d. proc.mjs resolveArgv appends .cmd on win32 for npm/npx/pnpm/yarn and leaves linux/other cmds untouched
    for (const runner of ["npm", "npx", "pnpm", "yarn"]) {
      assert.deepEqual(resolveArgv([runner, "test"], "win32"), [`${runner}.cmd`, "test"]);
      assert.deepEqual(resolveArgv([runner, "test"], "linux"), [runner, "test"]);
    }
    assert.deepEqual(resolveArgv(["npm.cmd", "test"], "win32"), ["npm.cmd", "test"]);
    assert.deepEqual(resolveArgv(["node", "--test"], "win32"), ["node", "--test"]);
  });
});

test("reopening a task and its dependent together can finish, and tampering with the waiting task's files is still refused", (t) => {
  const plan = makePlanObject({
    id: "01-demo",
    tasks: [
      { id: "code", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] },
      { id: "tests", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: ["code"], acs: ["AC-1"] }
    ],
    verify: { test: ["node", "-e", "0"] }
  });
  const { repoRoot, planRelDir } = makeTempRepo(t, { plan });
  const paths = resolveRun(repoRoot);
  const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
  assert.equal(started.status, 0, started.stdout);
  const tok = started.json.token;
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repoRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, rel), text, "utf8");
  };
  const task = (...args) => runSwarmCli(["task", ...args, "--token", tok, "--json"], { cwd: repoRoot });
  const ok = (...args) => {
    const res = task(...args);
    assert.equal(res.status, 0, `${args.join(" ")}: ${res.stdout}`);
  };
  const begin = (id) => ok("start", id, "--model", "claude:sonnet");
  const find = (id) => readRun(paths).run.tasks.find((x) => x.id === id);

  begin("code");
  write("src/avg.js", "v1\n");
  ok("done", "code");
  begin("tests");
  write("tests/avg.test.mjs", "// v1\n");
  ok("done", "tests");

  ok("reopen", "tests");
  ok("reopen", "code");
  begin("code");
  write("src/avg.js", "v2\n");

  write("tests/avg.test.mjs", "// tampered\n");
  const refused = task("done", "code");
  assert.equal(refused.json?.code, "E_OUT_OF_SCOPE");
  assert.deepEqual(refused.json.details.paths, [{ path: "tests/avg.test.mjs", reason: "pending-task" }]);
  write("tests/avg.test.mjs", "// v1\n");
  write("tests/new.test.mjs", "// not from the earlier attempt\n");
  assert.equal(task("done", "code").json?.code, "E_OUT_OF_SCOPE");
  fs.rmSync(path.join(repoRoot, "tests", "new.test.mjs"));
  ok("done", "code");

  // A retry that failed halfway leaves changed files; reopening its dependency must still work.
  begin("tests");
  write("tests/avg.test.mjs", "// half done\n");
  ok("fail", "tests", "--exit", "quota");
  ok("reopen", "code");
  begin("code");
  ok("done", "code");
  begin("tests");
  write("tests/avg.test.mjs", "// v2\n");
  ok("done", "tests");
  assert.equal(find("tests").leftover, undefined);
  assert.deepEqual(Object.keys(find("tests").files), ["tests/avg.test.mjs"]);

  const run = (...args) => {
    const res = runSwarmCli([...args, "--token", tok, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
    assert.equal(res.status, 0, `${args.join(" ")}: ${res.stdout}`);
  };
  run("verify");
  for (const kind of ["spec", "quality"]) {
    run("review", "start", kind, "--model", "claude:opus");
    fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), `# Review: ${kind}\nVerdict: PASS\nEvidence:\n- read the diff\n`, "utf8");
  }
  fs.writeFileSync(path.join(repoRoot, planRelDir, "handover.md"), "## Pitfalls & Lessons\n- reopen\nLessons: none - test\n", "utf8");
  run("close");
});

describe("task fail always records the failure", () => {
  const setup = (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t, { plan: makePlanObject({ verify: { test: ["node", "-e", "0"] } }) });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout);
    const id = readRun(resolveRun(repoRoot)).run.tasks[0].id;
    const task = (...args) => runSwarmCli(["task", ...args, "--token", started.json.token, "--json"], { cwd: repoRoot });
    const begin = () => assert.equal(task("start", id, "--model", "claude:sonnet").status, 0);
    const failed = () => {
      const res = task("fail", id, "--exit", "error");
      assert.equal(res.status, 0, res.stdout);
      assert.equal(res.json.warnings?.[0]?.kind, "leftover-not-recorded");
      const saved = readRun(resolveRun(repoRoot)).run.tasks[0];
      assert.equal(saved.state, "failed");
      assert.equal(saved.attempts, 1);
      assert.deepEqual(saved.leftover, {});
    };
    begin();
    return { runFile: resolveRun(repoRoot).runFile, repoRoot, id, task, begin, failed, token: started.json.token };
  };

  test("task done leaves room in run.json for verify, reviews and reopen", { skip: process.platform === "win32" && "the names are longer than Windows allows" }, (t) => {
    const { repoRoot, id, task, begin, token } = setup(t);
    const { runFile } = resolveRun(repoRoot);
    const dir = path.join(repoRoot, "src", "g".repeat(200), "h".repeat(200));
    fs.mkdirSync(dir, { recursive: true });
    const entry = Buffer.byteLength(`          "src/${"g".repeat(200)}/${"h".repeat(200)}/1000.js": "sha256:${"0".repeat(64)}",\n`);
    // Fits under the 1 MiB limit, but inside the 64 KiB reserve.
    const count = Math.floor((1024 * 1024 - 32 * 1024) / entry);
    for (let i = 0; i < count; i++) fs.writeFileSync(path.join(dir, `${1000 + i}.js`), "");
    assert.equal(task("done", id).status, 2);

    for (let i = 0; i < Math.ceil((33 * 1024) / entry); i++) fs.rmSync(path.join(dir, `${1000 + i}.js`));
    assert.equal(task("done", id).status, 0);
    assert.ok(fs.statSync(runFile).size > 1024 * 1024 - 72 * 1024, "the test must stay near the reserve");
    const ok = (...args) => {
      const res = runSwarmCli([...args, "--token", token, "--json"], { cwd: repoRoot, env: VERIFY_ENV });
      assert.equal(res.status, 0, `${args.join(" ")}: ${res.stdout}`);
    };
    ok("verify");
    for (const kind of ["spec", "quality"]) ok("review", "start", kind, "--model", "claude:opus");
    ok("task", "reopen", id);
    begin();
  });

  test("a run.json near its limit does not block or warn about a task that changed nothing", (t) => {
    const { runFile, id, task } = setup(t);
    const run = JSON.parse(fs.readFileSync(runFile, "utf8"));
    const past = run.tasks[0].history[0];
    while (Buffer.byteLength(JSON.stringify(run, null, 2)) < 1024 * 1024 - 40 * 1024) run.tasks[0].history.push(...Array(100).fill(past));
    fs.writeFileSync(runFile, `${JSON.stringify(run, null, 2)}\n`);
    const res = task("fail", id, "--exit", "quota");
    assert.equal(res.status, 0, res.stdout);
    assert.equal(res.json.warnings, undefined);
    assert.equal(task("start", id, "--model", "claude:sonnet").status, 0);
    assert.equal(task("done", id).status, 0);
  });

  test("when a changed file cannot be read", { skip: process.platform === "win32" || process.getuid?.() === 0 }, (t) => {
    const { repoRoot, failed } = setup(t);
    const file = path.join(repoRoot, "src", "secret.js");
    fs.writeFileSync(file, "x", { mode: 0o000 });
    failed();
  });

  test("when git cannot produce a diff", (t) => {
    const { repoRoot, failed } = setup(t);
    fs.writeFileSync(path.join(repoRoot, ".git", "index"), "broken");
    failed();
  });

  test("when too many files changed; task done then refuses and works after cleanup", { skip: process.platform === "win32" && "the names are longer than Windows allows" }, (t) => {
    const { repoRoot, id, task, begin, failed } = setup(t);
    const dir = path.join(repoRoot, "src", "g".repeat(200), "h".repeat(200));
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 2500; i++) fs.writeFileSync(path.join(dir, `${i}.js`), "");
    failed();
    begin();
    const done = task("done", id);
    assert.equal(done.status, 2, done.stdout);
    assert.equal(done.json?.code, "E_OUT_OF_SCOPE");
    assert.match(done.json.message, /too many changed files/);
    fs.rmSync(path.join(repoRoot, "src", "g".repeat(200)), { recursive: true });
    assert.equal(task("done", id).status, 0);
  });
});
