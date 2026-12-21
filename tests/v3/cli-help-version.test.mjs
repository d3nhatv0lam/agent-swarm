import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const SWARM_CLI = path.join(REPO_ROOT, "scripts", "swarm.mjs");
const EXPECTED_VERSION = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "plugin.json"), "utf8")).version;

function runCli(args, cliPath = SWARM_CLI) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });
}

test("d3n-swarm --help and -h print usage and exit 0", () => {
  for (const flag of ["--help", "-h"]) {
    const res = runCli([flag]);
    assert.equal(res.status, 0, `${flag} stderr: ${res.stderr}`);
    assert.match(res.stdout, /Usage: d3n-swarm <command> \[options\]/);
    assert.match(res.stdout, /-v, --version/);
  }
});

test("d3n-swarm --version and -v print plugin.json version and exit 0", () => {
  for (const flag of ["--version", "-v"]) {
    const res = runCli([flag]);
    assert.equal(res.status, 0, `${flag} stderr: ${res.stderr}`);
    assert.equal(res.stdout.trim(), EXPECTED_VERSION);
  }

  const jsonRes = runCli(["--version", "--json"]);
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  assert.deepEqual(JSON.parse(jsonRes.stdout), { ok: true, name: "agent-swarm", version: EXPECTED_VERSION });
});

test("d3n-swarm --version works in an installed bundle without package.json", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "d3n-swarm-ver-"));
  try {
    fs.copyFileSync(path.join(REPO_ROOT, "plugin.json"), path.join(tmpDir, "plugin.json"));
    fs.cpSync(path.join(REPO_ROOT, "scripts"), path.join(tmpDir, "scripts"), { recursive: true });
    assert.equal(fs.existsSync(path.join(tmpDir, "package.json")), false);

    const res = runCli(["--version"], path.join(tmpDir, "scripts", "swarm.mjs"));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), EXPECTED_VERSION);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
