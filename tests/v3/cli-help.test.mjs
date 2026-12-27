import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cliPath = path.join(repoRoot, "scripts", "swarm.mjs");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8"
  });
}

test("d3n-swarm --help, -h, and help exit 0 and print usage summary", () => {
  for (const flag of ["--help", "-h", "help"]) {
    const res = runCli([flag]);
    assert.equal(res.status, 0, `${flag} should exit 0 (stderr: ${res.stderr})`);
    assert.equal(res.stderr, "");
    assert.match(res.stdout, /Usage: d3n-swarm <command> \[options\]/);
    for (const cmd of ["plan check", "spec worktree", "start", "status", "task fail", "verify", "review start", "close", "takeover", "init"]) {
      assert.ok(res.stdout.includes(cmd), `${flag} output should include "${cmd}"`);
    }
  }
});

test("d3n-swarm --help --json returns structured command list", () => {
  const res = runCli(["--help", "--json"]);
  assert.equal(res.status, 0);
  const out = JSON.parse(res.stdout);
  assert.equal(out.ok, true);
  assert.ok(Array.isArray(out.commands));
  assert.ok(out.commands.includes("start"));
  assert.ok(out.commands.includes("spec"));
  assert.ok(out.commands.includes("init"));
});

test("d3n-swarm --version and -v exit 0 and match package.json version", () => {
  for (const flag of ["--version", "-v"]) {
    const res = runCli([flag]);
    assert.equal(res.status, 0, `${flag} should exit 0`);
    assert.equal(res.stderr, "");
    assert.equal(res.stdout.trim(), pkg.version);
  }

  const jsonRes = runCli(["--version", "--json"]);
  assert.equal(jsonRes.status, 0);
  const out = JSON.parse(jsonRes.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.name, "agent-swarm");
  assert.equal(out.version, pkg.version);
});
