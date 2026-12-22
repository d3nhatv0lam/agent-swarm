import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SwarmError } from "../../scripts/lib/cmd/common.mjs";
import { globToRegExp, matchesGlob } from "../../scripts/lib/glob.mjs";
import { withRunLock } from "../../scripts/lib/lock.mjs";
import { archiveRun, createRun, resolveRun } from "../../scripts/lib/run.mjs";
import { writeShim } from "../../scripts/lib/shim.mjs";
import { budget, makeCmdCtx, makeTempDir, makeTempRepo, runHookClaude } from "./helpers.mjs";

test("P6b-1: matchesGlob matches globToRegExp semantics and never backtracks on 30-star globs", () => {
  const cases = [
    ["", "", true],
    ["a", "", false],
    ["a/b/c.js", "a/**", true],
    ["a", "a/**", false],
    ["x", "**/x", true],
    ["a/b/x", "**/x", true],
    ["a/x", "a/?", true],
    ["a/b/c", "a/?", false],
    ["src/foo.test.mjs", "src/*.test.*", true],
    ["src/sub/foo.test.mjs", "src/*.test.*", false],
    ["src/sub/foo.test.mjs", "src/**/*.test.*", true],
    ["file.min.js", "*.min.js", true],
    ["a+b(1).txt", "a+b(1).txt", true]
  ];
  for (const [p, g, expected] of cases) {
    assert.equal(matchesGlob(p, g, { caseInsensitive: false }), expected, `matchesGlob(${p}, ${g})`);
    assert.equal(
      matchesGlob(p, g, { caseInsensitive: false }),
      globToRegExp(g, { caseInsensitive: false }).test(p),
      `parity(${p}, ${g})`
    );
  }

  // Adversarial 30-star glob against 4,000-char path must finish in <= 20ms
  const evilGlob = `${"a*".repeat(30)}b`;
  const evilPath = "a".repeat(4000);
  const evilGlobSameEnd = `${"a*".repeat(30)}a`;
  const evilPathMiss = `${"a".repeat(3999)}c`;

  const t0 = performance.now();
  assert.equal(matchesGlob(evilPath, evilGlob, { caseInsensitive: false }), false);
  assert.equal(matchesGlob(evilPathMiss, evilGlobSameEnd, { caseInsensitive: false }), false);
  assert.equal(matchesGlob(`${"a".repeat(4000)}b`, evilGlob, { caseInsensitive: false }), true);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed <= budget(50), `expected linear matchesGlob <= ${budget(50)}ms, took ${elapsed.toFixed(2)}ms`);
});

test("P6b-2: writeShim escapes special shell characters and caps existing shim read at 1 MB", (t) => {
  const binDir = makeTempDir(t, "swarm-shim-esc-");
  const weirdRoot = "/opt/it's $HOME `id` \"quoted\"";
  const posixShim = writeShim({ binDir, bundleRoot: weirdRoot, platform: "linux" });
  const posixText = fs.readFileSync(posixShim, "utf8");
  assert.ok(posixText.includes("\\$HOME"));
  assert.ok(posixText.includes("\\`id\\`"));
  assert.ok(posixText.includes('\\"quoted\\"'));
  if (process.platform !== "win32") {
    const syntax = spawnSync("sh", ["-n", posixShim], { encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr);
  }

  const winBin = makeTempDir(t, "swarm-shim-win-esc-");
  const winShim = writeShim({ binDir: winBin, bundleRoot: "C:\\100%safe\\swarm", platform: "win32" });
  assert.ok(fs.readFileSync(winShim, "utf8").includes("C:\\100%%safe\\swarm\\scripts\\swarm.mjs"));

  assert.throws(
    () => writeShim({ binDir, bundleRoot: "/bad\npath", platform: "linux" }),
    (err) => err instanceof SwarmError && err.code === "E_USAGE"
  );

  // Oversized (> 1 MB) existing file refused as E_SHIM_FOREIGN
  const bigBin = makeTempDir(t, "swarm-shim-big-");
  const bigPath = path.join(bigBin, "d3n-swarm");
  fs.writeFileSync(bigPath, "#!/bin/sh\n# d3n-swarm shim (agent-swarm)\n" + "x".repeat(1024 * 1024 + 10));
  assert.throws(
    () => writeShim({ binDir: bigBin, bundleRoot: "/opt/agent-swarm", platform: "linux" }),
    (err) => err instanceof SwarmError && err.code === "E_SHIM_FOREIGN"
  );
});

test("P6b-3: withRunLock reclaims empty/corrupt lock files older than 5s and keeps fresh ones busy", (t) => {
  const dir = makeTempDir(t, "swarm-lock-empty-");
  const lockFile = path.join(dir, "run.lock");
  fs.writeFileSync(lockFile, "", "utf8");

  // Fresh empty lock (age 0ms) -> E_LOCK_BUSY
  assert.throws(
    () => withRunLock({ lockFile }, () => "ok", { now: () => fs.lstatSync(lockFile).mtimeMs + 100 }),
    (err) => err instanceof SwarmError && err.code === "E_LOCK_BUSY"
  );

  // Stale empty lock (age > 5s) -> reclaimed
  const out = withRunLock({ lockFile }, () => "recovered", { now: () => fs.lstatSync(lockFile).mtimeMs + 6000 });
  assert.equal(out, "recovered");
  assert.equal(fs.existsSync(lockFile), false);
});

test("P6b-4: archiveRun keeps run.lock inside currentDir until renameSync completes", (t) => {
  const { repoRoot } = makeTempRepo(t);
  const paths = resolveRun(repoRoot);
  const run = JSON.parse(
    fs.readFileSync(new URL("./fixtures/run.valid.json", import.meta.url), "utf8")
  );
  createRun(paths, run, {});

  let lockPresentAtRename = false;
  archiveRun(paths, {
    outcome: "aborted",
    specId: run.specId,
    runId: run.runId,
    expectedRev: run.rev,
    renameSync(src, dst) {
      lockPresentAtRename = fs.existsSync(path.join(src, "run.lock"));
      fs.renameSync(src, dst);
    }
  });
  assert.equal(lockPresentAtRename, true, "run.lock must stay intact until renameSync moves currentDir");
});

test("P6b-5: test helpers scrub inherited SWARM_ROLE and AGENT_SWARM_ALLOW_PUBLISH", (t) => {
  const prevRole = process.env.SWARM_ROLE;
  const prevPub = process.env.AGENT_SWARM_ALLOW_PUBLISH;
  process.env.SWARM_ROLE = "code-agent";
  process.env.AGENT_SWARM_ALLOW_PUBLISH = "1";
  t.after(() => {
    if (prevRole === undefined) delete process.env.SWARM_ROLE;
    else process.env.SWARM_ROLE = prevRole;
    if (prevPub === undefined) delete process.env.AGENT_SWARM_ALLOW_PUBLISH;
    else process.env.AGENT_SWARM_ALLOW_PUBLISH = prevPub;
  });

  const ctx = makeCmdCtx("/tmp");
  assert.equal(ctx.env.SWARM_ROLE, undefined);
  assert.equal(ctx.env.AGENT_SWARM_ALLOW_PUBLISH, undefined);

  const explicit = makeCmdCtx("/tmp", { env: { SWARM_ROLE: "test-agent" } });
  assert.equal(explicit.env.SWARM_ROLE, "test-agent");

  const { repoRoot } = makeTempRepo(t);
  fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
  const hookRes = runHookClaude(
    { hook_event_name: "PreToolUse", cwd: repoRoot, session_id: "s1", tool_name: "Bash", tool_input: { command: "npm publish" } },
    { cwd: repoRoot }
  );
  assert.equal(hookRes.status, 0);
  assert.equal(JSON.parse(hookRes.stdout).hookSpecificOutput.permissionDecision, "deny");
});
