import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli as runCheckPlan } from "../scripts/check-plan.mjs";
import { runCli as runCheckTask } from "../scripts/check-task.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function captureIo() {
  let out = "";
  let err = "";
  return {
    stdout: {
      write: (chunk) => {
        out += chunk;
      }
    },
    stderr: {
      write: (chunk) => {
        err += chunk;
      }
    },
    get out() {
      return out;
    },
    get err() {
      return err;
    }
  };
}

test("TC-15: v2.2.0 release metadata, CHANGELOG, READY plans, task folder, and superseded plan", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const plugin = JSON.parse(fs.readFileSync(path.join(repoRoot, "plugin.json"), "utf8"));
  assert.equal(pkg.version, "2.2.0");
  assert.equal(plugin.version, "2.2.0");

  const changelog = fs.readFileSync(path.join(repoRoot, "CHANGELOG.md"), "utf8").replace(/\r\n?/g, "\n");
  assert.ok(changelog.includes("## [2.2.0] - 2026-12-20"));
  assert.match(changelog, /## \[Unreleased\]\s*\n\s*## \[2\.2\.0\] - 2026-12-20/);

  const legacyDir = path.join(repoRoot, "docs", "plans");
  const legacyReady = fs
    .readdirSync(legacyDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .filter((f) => /^>\s*Status:\s*READY\b/mi.test(fs.readFileSync(path.join(legacyDir, f), "utf8")))
    .map((f) => `docs/plans/${f}`);
  assert.ok(legacyReady.length >= 1, "expected READY plans in docs/plans/");

  const taskRel = "docs/tasks/2026-12-18-agent-swarm-v2.2";
  const taskPlansDir = path.join(repoRoot, taskRel, "plans");
  const taskPlans = fs
    .readdirSync(taskPlansDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => `${taskRel}/plans/${f}`);
  assert.ok(taskPlans.length >= 1, "expected task plans under docs/tasks/2026-12-18-agent-swarm-v2.2/plans/");

  for (const rel of [...legacyReady, ...taskPlans]) {
    const io = captureIo();
    const code = runCheckPlan(["--plan", rel, "--repo", repoRoot, "--json"], io);
    assert.equal(code, 0, `${rel} failed check-plan: ${io.out}${io.err}`);
  }

  const taskIo = captureIo();
  const taskCode = runCheckTask(["--task", taskRel, "--repo", repoRoot], taskIo);
  assert.equal(taskCode, 0, `${taskRel} failed check-task: ${taskIo.out}${taskIo.err}`);

  const superseded = fs.readFileSync(path.join(repoRoot, "docs", "plans", "2026-12-13-state-resume-archive.md"), "utf8");
  assert.ok(superseded.includes("Status: SUPERSEDED"));
});
