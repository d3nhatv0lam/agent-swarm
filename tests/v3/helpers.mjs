import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadModels as loadBundleModels } from "../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";

export const REPO_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const SWARM_CLI = path.join(REPO_ROOT, "scripts", "swarm.mjs");
export const HOOK_CLAUDE = path.join(REPO_ROOT, "scripts", "hook-claude.mjs");

/** Bundle model lists with a real version in place of `*`, so tests can pass an entry's name to --model. */
export function loadModels(bundleRoot) {
  return JSON.parse(JSON.stringify(loadBundleModels(bundleRoot)).replaceAll("*", "4-"));
}

export function toPosix(p) {
  return p.split(path.sep).join("/");
}

export function makeTempDir(t, prefix = "swarm-v3-") {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync.native(raw); // the name git gives, also when TEMP is a short Windows name
  if (t && typeof t.after === "function") {
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  }
  return dir;
}

export function gitRun(cwd, args, extraEnv = {}) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Swarm Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Swarm Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...extraEnv
    }
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (status=${res.status}): ${res.error?.message ?? res.stderr ?? res.stdout}`
    );
  }
  return res;
}

export function makePlanObject(overrides = {}) {
  return {
    schema: "d3n-swarm/plan@1",
    id: "01-demo",
    title: "Demo plan",
    acs: [
      {
        id: "AC-1",
        ears: "WHEN started THE SYSTEM SHALL persist run state.",
        rules: ["R-031"]
      }
    ],
    tasks: [
      {
        id: "t-1",
        role: "code-agent",
        globs: ["src/**"],
        weight: "normal",
        deps: [],
        acs: ["AC-1"]
      }
    ],
    reviews: ["spec", "quality"],
    ...overrides
  };
}

export function makeSpecObject(overrides = {}) {
  return {
    schema: "d3n-swarm/spec@1",
    id: "2026-12-20-demo",
    title: "Demo spec",
    plans: [{ id: "01-demo" }],
    ...overrides
  };
}

export function makeTempRepo(t, opts = {}) {
  const {
    defaultBranch = "main",
    branch = "feat/test",
    specId = "2026-12-20-demo",
    planId = "01-demo",
    plan = null,
    planMd = "# Demo Plan\n\nProse description.\n",
    withSpecJson = false,
    contracts = {},
    extraFiles = {},
    packageJson = { private: true, scripts: { test: "node --test" } },
    skipPlanMd = false,
    skipPlanJson = false,
    commit = true
  } = opts;

  const repoRoot = makeTempDir(t, "swarm-v3-repo-");
  gitRun(repoRoot, ["init"]);
  gitRun(repoRoot, ["checkout", "-B", defaultBranch]);

  fs.writeFileSync(path.join(repoRoot, ".gitignore"), ".swarm/\n", "utf8");
  fs.writeFileSync(path.join(repoRoot, "README.md"), "# Demo Repo\n", "utf8");
  fs.mkdirSync(path.join(repoRoot, "src"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 1;\n", "utf8");
  // `start` refuses a repo without a usable test command (C-01).
  if (packageJson !== null) fs.writeFileSync(path.join(repoRoot, "package.json"), `${JSON.stringify(packageJson)}\n`, "utf8");

  const specDir = path.join(repoRoot, "docs", "specs", specId);
  const planDir = path.join(specDir, "plans", planId);
  const planRelDir = toPosix(path.relative(repoRoot, planDir));
  fs.mkdirSync(planDir, { recursive: true });

  if (withSpecJson) {
    const specObj =
      typeof withSpecJson === "object"
        ? withSpecJson
        : makeSpecObject({ id: specId, plans: [{ id: planId }] });
    fs.writeFileSync(path.join(specDir, "spec.json"), `${JSON.stringify(specObj, null, 2)}\n`, "utf8");
  }

  for (const [rel, content] of Object.entries(contracts)) {
    const full = path.join(specDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }

  if (!skipPlanJson) {
    const planObj = plan ?? makePlanObject({ id: planId });
    const text = typeof planObj === "string" ? planObj : `${JSON.stringify(planObj, null, 2)}\n`;
    fs.writeFileSync(path.join(planDir, "plan.json"), text, "utf8");
  }

  if (!skipPlanMd) {
    fs.writeFileSync(path.join(planDir, "plan.md"), planMd, "utf8");
  }

  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = path.join(repoRoot, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }

  if (commit) {
    gitRun(repoRoot, ["add", "."]);
    gitRun(repoRoot, ["commit", "-m", "initial commit"]);
    if (branch && branch !== defaultBranch) {
      gitRun(repoRoot, ["checkout", "-b", branch]);
    }
  }

  return {
    repoRoot,
    specDir,
    planDir,
    planRelDir,
    specId,
    planId,
    defaultBranch,
    branch
  };
}

export function commitFile(repoRoot, relPath, content, message = "side commit") {
  const full = path.join(repoRoot, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  gitRun(repoRoot, ["add", relPath]);
  gitRun(repoRoot, ["commit", "-m", message]);
  return gitRun(repoRoot, ["rev-parse", "HEAD"]).stdout.trim();
}

function cleanProcessEnv() {
  const base = { ...process.env };
  delete base.SWARM_ROLE;
  delete base.AGENT_SWARM_ALLOW_PUBLISH;
  return base;
}

export function runSwarmCli(args, { cwd, env = {}, input } = {}) {
  const res = spawnSync(process.execPath, [SWARM_CLI, ...args], {
    cwd,
    env: { ...cleanProcessEnv(), ...env },
    input,
    encoding: "utf8"
  });
  let json = null;
  const trimmed = String(res.stdout ?? "").trim();
  if (trimmed.startsWith("{")) {
    try {
      json = JSON.parse(trimmed);
    } catch {}
  }
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    error: res.error ?? null,
    json
  };
}

export function runHookClaude(payload, { cwd, env = {} } = {}) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [HOOK_CLAUDE], {
    cwd,
    env: { ...cleanProcessEnv(), CLAUDE_PROJECT_DIR: cwd, ...env },
    input,
    encoding: "utf8"
  });
}

export function makeMockIo(answers = [], { isTTY = true } = {}) {
  const queue = [...answers];
  const prompts = [];
  const output = [];
  return {
    isTTY,
    prompts,
    output,
    async readLine(prompt = "") {
      prompts.push(prompt);
      return queue.length > 0 ? queue.shift() : "";
    },
    write(text) {
      output.push(String(text));
    }
  };
}

export function makeCmdCtx(cwd, overrides = {}) {
  const ctx = {
    cwd,
    env: { ...cleanProcessEnv(), ...(overrides.env ?? {}) },
    io: overrides.io ?? makeMockIo([], { isTTY: false }),
    now: overrides.now ?? (() => new Date("2026-12-20T12:00:00Z")),
    bundleRoot: overrides.bundleRoot ?? REPO_ROOT
  };
  if (overrides.fs) {
    ctx.fs = overrides.fs;
  }
  return ctx;
}

export function getDeadPid() {
  const res = spawnSync(process.execPath, ["-e", "process.exit(0)"], { encoding: "utf8" });
  return res.pid ?? 999999;
}

export function listFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function readSnapshotPlan(paths) {
  const snapPath = path.join(paths.currentDir, "plan.snapshot.json");
  if (!fs.existsSync(snapPath)) return null;
  try {
    const snap = JSON.parse(fs.readFileSync(snapPath, "utf8"));
    if (typeof snap?.planJson === "string") {
      return JSON.parse(snap.planJson);
    }
    return snap?.planJson ?? null;
  } catch {
    return null;
  }
}

function pickModelForTask(task, snapPlan, models) {
  const list = snapPlan?.models?.[task.weight] ?? models.weights[task.weight];
  assert.ok(Array.isArray(list) && list.length > 0, `no allowed model for weight ${task.weight}`);
  return list[0].model;
}

export function makeTestFirstRepo(t, opts = {}) {
  const { config, ...repoOpts } = opts;
  const planId = repoOpts.planId ?? "01-demo";

  let plan = repoOpts.plan;
  if (plan === undefined || plan === null) {
    plan = makePlanObject({
      id: planId,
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
          deps: ["t-test"],
          acs: ["AC-1"]
        }
      ]
    });
  } else if (typeof plan === "object" && !Array.isArray(plan)) {
    const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
    const hasTestTask = tasks.some((task) => task && task.role === "test-agent");
    if (!hasTestTask) {
      const acIds =
        Array.isArray(plan.acs) && plan.acs.length > 0
          ? plan.acs.map((a) => a.id).filter((id) => typeof id === "string")
          : ["AC-1"];
      plan = {
        ...plan,
        tasks: [
          {
            id: "t-test",
            role: "test-agent",
            globs: ["tests/**"],
            weight: "normal",
            deps: [],
            acs: acIds.length > 0 ? acIds : ["AC-1"]
          },
          ...tasks
        ]
      };
    }
  }

  const repo = makeTempRepo(t, { ...repoOpts, plan });

  if (config !== null) {
    const defaultConfig = {
      schema: "d3n-swarm/config@1",
      verify: {
        test: [process.execPath, "--test"],
        timeoutSec: 60
      }
    };
    const merged = config !== undefined ? { ...defaultConfig, ...config } : defaultConfig;
    const swarmDir = path.join(repo.repoRoot, ".swarm");
    fs.mkdirSync(swarmDir, { recursive: true });
    fs.writeFileSync(path.join(swarmDir, "config.json"), `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  }

  return repo;
}

export function seedRed(repoRoot, token, opts = {}) {
  const paths = resolveRun(repoRoot);
  const { run } = readRun(paths);
  const models = loadModels(opts.bundleRoot ?? REPO_ROOT);
  const snapPlan = readSnapshotPlan(paths);

  const testTask = opts.taskId
    ? run.tasks.find((t) => t.id === opts.taskId)
    : run.tasks.find((t) => t.role === "test-agent");
  assert.ok(testTask, "seedRed requires a test-agent task in run.tasks");

  if (testTask.state === "pending" || testTask.state === "failed") {
    const m = opts.model ?? pickModelForTask(testTask, snapPlan, models);
    const startRes = runSwarmCli(
      ["task", "start", testTask.id, "--model", m, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      startRes.status,
      0,
      `seedRed task start ${testTask.id} failed: ${startRes.stdout} ${startRes.stderr}`
    );
  }

  if (testTask.state !== "done") {
    const acIds =
      Array.isArray(snapPlan?.acs) && snapPlan.acs.length > 0
        ? snapPlan.acs.map((a) => a.id).filter((id) => typeof id === "string")
        : ["AC-1"];
    const testPath = path.join(repoRoot, "tests", "seed.test.mjs");
    fs.mkdirSync(path.dirname(testPath), { recursive: true });
    const acLabel = acIds.join(", ");
    fs.writeFileSync(
      testPath,
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { version } from "../src/app.js";',
        "",
        `test(${JSON.stringify(`${acLabel}: src/app.js exports version 2`)}, () => {`,
        "  assert.equal(version, 2);",
        "});",
        ""
      ].join("\n"),
      "utf8"
    );

    const doneRes = runSwarmCli(
      ["task", "done", testTask.id, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      doneRes.status,
      0,
      `seedRed task done ${testTask.id} failed: ${doneRes.stdout} ${doneRes.stderr}`
    );
  }

  return { ok: true, pass: true, files: ["tests/seed.test.mjs"] };
}

export function seedGreen(repoRoot, token, opts = {}) {
  const appPath = path.join(repoRoot, "src", "app.js");
  if (fs.existsSync(appPath)) {
    const cur = fs.readFileSync(appPath, "utf8");
    if (cur.trim() === "export const version = 1;") {
      fs.writeFileSync(appPath, "export const version = 2;\n", "utf8");
    }
  }

  const verifyRes = runSwarmCli(
    ["verify", "--token", token, "--json"],
    { cwd: repoRoot, env: { NODE_TEST_CONTEXT: undefined, ...(opts.env ?? {}) } }
  );
  assert.equal(
    verifyRes.status,
    0,
    `seedGreen verify failed: ${verifyRes.stdout} ${verifyRes.stderr}`
  );
  assert.equal(
    verifyRes.json?.pass,
    true,
    `seedGreen verify pass !== true: ${verifyRes.stdout} ${verifyRes.stderr}`
  );
  return verifyRes.json;
}

export function seedClosable(repoRoot, token, opts = {}) {
  const paths = resolveRun(repoRoot);
  const { run } = readRun(paths);
  const models = loadModels(opts.bundleRoot ?? REPO_ROOT);
  const snapPlan = readSnapshotPlan(paths);
  const builderModels = new Set();

  const testTasks = run.tasks.filter((t) => t.role === "test-agent");
  const primaryTest = testTasks[0] ?? null;
  for (const t of testTasks.slice(1)) {
    if (t.state === "done") continue;
    if (t.state === "pending" || t.state === "failed") {
      const m = pickModelForTask(t, snapPlan, models);
      const startRes = runSwarmCli(
        ["task", "start", t.id, "--model", m, "--token", token, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(
        startRes.status,
        0,
        `seedClosable task start ${t.id} failed: ${startRes.stdout} ${startRes.stderr}`
      );
    }
    const doneRes = runSwarmCli(
      ["task", "done", t.id, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      doneRes.status,
      0,
      `seedClosable task done ${t.id} failed: ${doneRes.stdout} ${doneRes.stderr}`
    );
  }

  if (primaryTest && primaryTest.state !== "done") {
    seedRed(repoRoot, token, { ...opts, taskId: primaryTest.id });
  }

  const { run: afterRed } = readRun(paths);
  for (const t of afterRed.tasks) {
    if (t.role === "test-agent") continue;
    if (t.state === "done") {
      if ((t.role === "code-agent" || t.role === "docs-agent") && t.model) {
        builderModels.add(t.model);
      }
      continue;
    }
    const m = t.state === "running" && t.model ? t.model : pickModelForTask(t, snapPlan, models);
    if (t.state === "pending" || t.state === "failed") {
      const startRes = runSwarmCli(
        ["task", "start", t.id, "--model", m, "--token", token, "--json"],
        { cwd: repoRoot }
      );
      assert.equal(
        startRes.status,
        0,
        `seedClosable task start ${t.id} failed: ${startRes.stdout} ${startRes.stderr}`
      );
    }
    if (Array.isArray(t.globs) && t.globs.length > 0) {
      seedGreen(repoRoot, token, opts);
    }
    const doneRes = runSwarmCli(
      ["task", "done", t.id, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      doneRes.status,
      0,
      `seedClosable task done ${t.id} failed: ${doneRes.stdout} ${doneRes.stderr}`
    );
    if (t.role === "code-agent" || t.role === "docs-agent") {
      builderModels.add(m);
    }
  }

  const { run: afterTasks } = readRun(paths);
  const hasGreenOk = Boolean(afterTasks.verify && afterTasks.verify.ok === true);
  if (!hasGreenOk) {
    seedGreen(repoRoot, token, opts);
  }

  const reviewerList = snapPlan?.models?.reviewer ?? models.reviewer;
  const revEntry = reviewerList.find((e) => !builderModels.has(e.model));
  assert.ok(revEntry, "seedClosable could not find a diverse reviewer model");
  const revModel = revEntry.model;

  for (const kind of afterTasks.requiredReviews) {
    const revRes = runSwarmCli(
      ["review", "start", kind, "--model", revModel, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      revRes.status,
      0,
      `seedClosable review start ${kind} failed: ${revRes.stdout} ${revRes.stderr}`
    );
    fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\nEvidence:\n- src/app.js:1\n", "utf8");
  }

  fs.writeFileSync(
    path.join(paths.repoRoot, afterTasks.planDir, "handover.md"),
    "## Pitfalls & Lessons\n- fixture\nLessons: none — fixture\n",
    "utf8"
  );

  return { rev: readRun(paths).run.rev };
}

/** Wall-clock limit in ms. Shared CI runners are slow and noisy, so there it only has to catch large regressions. */
export const budget = (ms) => (process.env.CI ? ms * (process.platform === "win32" ? 10 : 5) : ms); // Windows runners differ in speed by a factor of about 2
