import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadModels } from "../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";

export const REPO_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const SWARM_CLI = path.join(REPO_ROOT, "scripts", "swarm.mjs");
export const HOOK_CLAUDE = path.join(REPO_ROOT, "scripts", "hook-claude.mjs");

export function toPosix(p) {
  return p.split(path.sep).join("/");
}

export function makeTempDir(t, prefix = "swarm-v3-") {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync(raw);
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

export function runSwarmCli(args, { cwd, env = {}, input } = {}) {
  const res = spawnSync(process.execPath, [SWARM_CLI, ...args], {
    cwd,
    env: { ...process.env, ...env },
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
    env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, ...env },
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
    env: { ...process.env, ...(overrides.env ?? {}) },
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

export function seedClosable(repoRoot, token, opts = {}) {
  const paths = resolveRun(repoRoot);
  const { run } = readRun(paths);
  const models = loadModels(opts.bundleRoot ?? REPO_ROOT);
  const builderModels = new Set();

  for (const t of run.tasks) {
    if (t.state === "done") {
      if ((t.role === "code-agent" || t.role === "docs-agent") && t.model) {
        builderModels.add(t.model);
      }
      continue;
    }
    const m = models.weights[t.weight][0].model;
    const startRes = runSwarmCli(
      ["task", "start", t.id, "--model", m, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      startRes.status,
      0,
      `seedClosable task start ${t.id} failed: ${startRes.stdout} ${startRes.stderr}`
    );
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

  const revEntry = models.reviewer.find((e) => !builderModels.has(e.model));
  assert.ok(revEntry, "seedClosable could not find a diverse reviewer model");
  const revModel = revEntry.model;

  for (const kind of run.requiredReviews) {
    const revRes = runSwarmCli(
      ["review", "start", kind, "--model", revModel, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(
      revRes.status,
      0,
      `seedClosable review start ${kind} failed: ${revRes.stdout} ${revRes.stderr}`
    );
    fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), "Verdict: PASS\n", "utf8");
  }

  fs.writeFileSync(
    path.join(paths.repoRoot, run.planDir, "handover.md"),
    "## Pitfalls & Lessons\n- fixture\nLessons: none — fixture\n",
    "utf8"
  );

  return { rev: readRun(paths).run.rev };
}
