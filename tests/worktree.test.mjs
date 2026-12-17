import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupWorktree, createWorktree, listWorktrees, runWorktreeCli } from "../scripts/worktree.mjs";
import { loadState } from "../scripts/lib/state.mjs";
import { evaluate } from "../scripts/lib/policy-core.mjs";

const bundleRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = path.join(bundleRoot, "scripts", "worktree.mjs");

function gitTempRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-wt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, ".gitignore"), ".swarm/\n");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "index.mjs"), "export const v = 1;\n");
  spawnSync("git", ["init", "-q"], { cwd: root, windowsHide: true });
  spawnSync("git", ["add", "."], { cwd: root, windowsHide: true });
  spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@local", "commit", "-q", "-m", "base"], {
    cwd: root,
    windowsHide: true
  });
  const baseSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).stdout.trim();

  // Add a second commit so Base Commit != HEAD, verifying create defaults to Base Commit
  fs.writeFileSync(path.join(root, "src", "index.mjs"), "export const v = 2;\n");
  spawnSync("git", ["add", "."], { cwd: root, windowsHide: true });
  spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@local", "commit", "-q", "-m", "second"], {
    cwd: root,
    windowsHide: true
  });
  const headSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).stdout.trim();

  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".swarm", "SHARED_MEMORY.md"),
    `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${baseSha}\`\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(root, ".swarm", "roles.json"),
    JSON.stringify({
      sessions: {
        "code-auth": { role: "code-agent", owns: ["src/**"] }
      }
    }),
    "utf8"
  );
  return { root, baseSha, headSha };
}

function runCliSub(args) {
  return spawnSync(process.execPath, ["--throw-deprecation", cliPath, ...args], { encoding: "utf8", windowsHide: true });
}

test("TC-08: worktree.mjs create, list, cleanup lifecycle, linked .swarm state resolution, and lane enforcement", (t) => {
  const { root, baseSha, headSha } = gitTempRepo(t);
  assert.notEqual(baseSha, headSha);

  // 1) create --lane auth via CLI defaults to Base Commit from SHARED_MEMORY.md
  const createdRes = runCliSub(["create", "--lane", "auth", "--repo", root, "--json"]);
  assert.equal(createdRes.status, 0, createdRes.stderr);
  const created = JSON.parse(createdRes.stdout);
  const expectedPath = path.join(root, ".swarm", "worktrees", "auth");
  assert.ok(fs.existsSync(expectedPath), "worktree directory must exist at .swarm/worktrees/auth");
  assert.equal(fs.realpathSync.native(created.path), fs.realpathSync.native(expectedPath));
  assert.equal(created.branch, "swarm/auth");

  const wtHead = spawnSync("git", ["rev-parse", "HEAD"], { cwd: expectedPath, encoding: "utf8", windowsHide: true }).stdout.trim();
  assert.equal(wtHead, baseSha, "worktree HEAD must start at Base Commit from SHARED_MEMORY.md");
  const wtBranch = spawnSync("git", ["branch", "--show-current"], { cwd: expectedPath, encoding: "utf8", windowsHide: true }).stdout.trim();
  assert.equal(wtBranch, "swarm/auth");

  // 2) loadState inside .swarm/worktrees/auth resolves main .swarm/SHARED_MEMORY.md and enforces worktree-relative owns/mustNotTouch
  const wtState = loadState(expectedPath, { env: {}, bundleRoot });
  assert.equal(wtState.active, true);
  assert.equal(wtState.repoRoot, expectedPath);

  const inLane = evaluate(
    { sessionId: "code-auth", commands: [], editPaths: [path.join(expectedPath, "src", "auth.mjs")] },
    wtState
  );
  assert.equal(inLane.verdict, "pass", inLane.reason);

  const mustNotTouchDeny = evaluate(
    { sessionId: "code-auth", commands: [], editPaths: [path.join(expectedPath, "tests", "auth.test.mjs")] },
    wtState
  );
  assert.equal(mustNotTouchDeny.verdict, "deny");

  const mainRepoEscapeDeny = evaluate(
    { sessionId: "code-auth", commands: [], editPaths: [path.join(root, "src", "index.mjs")] },
    wtState
  );
  assert.equal(mainRepoEscapeDeny.verdict, "deny");

  // 3) list reports the active worktree
  const listRes = runCliSub(["list", "--repo", root, "--json"]);
  assert.equal(listRes.status, 0, listRes.stderr);
  const listed = JSON.parse(listRes.stdout);
  const entries = Array.isArray(listed) ? listed : listed.worktrees;
  assert.ok(Array.isArray(entries) && entries.some((w) => w.lane === "auth" || w.branch === "swarm/auth"), JSON.stringify(listed));

  // Direct JS API listWorktrees also finds auth
  const apiList = listWorktrees({ repoRoot: root });
  assert.ok(apiList.some((w) => w.lane === "auth" || w.branch === "swarm/auth"));

  // 4) cleanup --lane auth removes the worktree cleanly
  const cleanRes = runCliSub(["cleanup", "--lane", "auth", "--repo", root, "--json"]);
  assert.equal(cleanRes.status, 0, cleanRes.stderr);
  assert.equal(fs.existsSync(expectedPath), false, "worktree directory must be removed after cleanup");

  const afterCleanList = listWorktrees({ repoRoot: root });
  assert.equal(afterCleanList.some((w) => w.lane === "auth" || w.branch === "swarm/auth"), false);

  // 5) Direct API createWorktree with explicit --base headSha + cleanupWorktree
  const billing = createWorktree({ repoRoot: root, lane: "billing", base: headSha });
  const billingHead = spawnSync("git", ["rev-parse", "HEAD"], { cwd: billing.path, encoding: "utf8", windowsHide: true }).stdout.trim();
  assert.equal(billingHead, headSha);
  cleanupWorktree({ repoRoot: root, lane: "billing" });
  assert.equal(fs.existsSync(billing.path), false);
});

test("TC-08: worktree.mjs rejects invalid lane names, path traversal, and bad CLI invocations", (t) => {
  const { root } = gitTempRepo(t);
  const badLanes = ["../escape", "..\\escape", "a/b", "a\\b", ".hidden", "-dash", "bad..lane", "", "x".repeat(45), "auth;rm"];

  for (const lane of badLanes) {
    assert.throws(() => createWorktree({ repoRoot: root, lane }), /invalid lane|lane/i, `createWorktree(${lane})`);
    assert.throws(() => cleanupWorktree({ repoRoot: root, lane }), /invalid lane|lane/i, `cleanupWorktree(${lane})`);

    let stderr = "";
    const code = runWorktreeCli(["create", "--lane", lane, "--repo", root], {
      stdout: { write: () => {} },
      stderr: { write: (s) => { stderr += String(s); } }
    });
    assert.notEqual(code, 0, `CLI create should fail for lane=${lane}`);
    assert.ok(stderr.length > 0, `CLI stderr should explain rejection for lane=${lane}`);
  }

  // Unknown subcommand exits non-zero
  const unknownCmd = runCliSub(["bogus", "--repo", root]);
  assert.notEqual(unknownCmd.status, 0);

  // Security regression M1: reject option-like --base values (e.g. -badflag, --orphan)
  for (const badBase of ["-badflag", "--orphan"]) {
    assert.throws(() => createWorktree({ repoRoot: root, lane: "auth", base: badBase }), /base|invalid|flag/i, `createWorktree base=${badBase}`);
    const cliBadBase = runCliSub(["create", "--lane", "auth", "--base", badBase, "--repo", root]);
    assert.notEqual(cliBadBase.status, 0, `CLI create must reject --base ${badBase}`);
  }
});
