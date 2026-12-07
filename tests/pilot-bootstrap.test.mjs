import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectPresetNames } from "../scripts/detect-presets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pwsh = process.platform === "win32" ? "pwsh" : "pwsh";

function hasPwsh() {
  const r = spawnSync(pwsh, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" });
  return r.status === 0;
}

test("bootstrap-pilot-repo.ps1 seeds self-contained Node v22 pilot with clean bundle and adapter exports", (t) => {
  if (!hasPwsh()) return;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-pilot-node-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "demo");

  const r = spawnSync(
    pwsh,
    ["-NoProfile", "-File", path.join(root, "pilot-task", "bootstrap-pilot-repo.ps1"), "-TargetDir", target, "-Harness", "all"],
    { encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);

  const pluginDir = path.join(target, ".agents", "plugins", "agent-swarm");
  for (const required of ["plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec"]) {
    assert.ok(fs.existsSync(path.join(pluginDir, required)), `missing ${required}`);
  }
  for (const forbidden of [".git", ".swarm", "pilot-task", "tests"]) {
    assert.equal(fs.existsSync(path.join(pluginDir, forbidden)), false, `leaked ${forbidden}`);
  }
  assert.ok(fs.existsSync(path.join(target, ".claude", "settings.json")));
  assert.ok(fs.existsSync(path.join(target, ".codex", "hooks.json")));
  assert.deepEqual(detectPresetNames(target), ["node"]);

  const testRun = spawnSync(process.execPath, ["--test", "tests/schedule-engine.test.mjs"], { cwd: target, encoding: "utf8" });
  assert.equal(testRun.status, 0, testRun.stderr);
});

test("bootstrap-pilot-dotnet.ps1 seeds self-contained .NET pilot detected strictly as dotnet", (t) => {
  if (!hasPwsh()) return;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-pilot-net-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "dotnet-demo");

  const r = spawnSync(
    pwsh,
    ["-NoProfile", "-File", path.join(root, "pilot-task", "bootstrap-pilot-dotnet.ps1"), "-TargetDir", target, "-Harness", "all"],
    { encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(target, "PilotScheduler.sln")));
  assert.deepEqual(detectPresetNames(target), ["dotnet"]);
});
