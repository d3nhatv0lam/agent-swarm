import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { verifyMerge } from "../../scripts/lib/cmd/worktree.mjs";
import { readConfig } from "../../scripts/lib/schema.mjs";
import { worktreeBranchFor } from "../../scripts/lib/worktree.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { REPO_ROOT, makePlanObject, runSwarmCli } from "./helpers.mjs";

function makePlanMarkdown({ id }) {
  return `# Plan ${id}\n\n## Contracts\n- Export clean module symbols.\n\n## Open Questions\nNone.\n`;
}

function gitExec(cwd, args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

function makeSpecRepo(t, { groups = null, plans, config = null, branch = "feat/epic" } = {}) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-wt-suite-"));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  const repoRoot = path.join(outer, "repo");
  fs.mkdirSync(repoRoot, { recursive: true });
  gitExec(repoRoot, ["init", "-b", "main"]);
  gitExec(repoRoot, ["config", "user.email", "test@example.com"]);
  gitExec(repoRoot, ["config", "user.name", "Test User"]);

  // Base package.json + green test script + .gitignore for .swarm
  fs.writeFileSync(
    path.join(repoRoot, "package.json"),
    JSON.stringify({ name: "wt-demo", version: "1.0.0", scripts: { test: "node -e \"process.exit(0)\"" } }, null, 2) + "\n"
  );
  fs.writeFileSync(path.join(repoRoot, ".gitignore"), ".swarm/\n.env.local\nbootstrap.marker\n", "utf8");
  fs.writeFileSync(path.join(repoRoot, "README.md"), "# Demo\n", "utf8");
  gitExec(repoRoot, ["add", "-A"]);
  gitExec(repoRoot, ["commit", "-m", "init"]);

  if (branch !== "main") {
    gitExec(repoRoot, ["checkout", "-b", branch]);
  }

  const specId = "2026-12-21-epic";
  const specRel = `docs/specs/${specId}`;
  const specAbs = path.join(repoRoot, specRel);
  fs.mkdirSync(path.join(specAbs, "plans"), { recursive: true });

  const specJson = {
    schema: "d3n-swarm/spec@1",
    id: specId,
    title: "Parallel Epic",
    plans: plans.map((p) => ({
      id: p.id,
      deps: p.deps ?? [],
      ...(p.group ? { group: p.group } : {})
    })),
    ...(groups ? { groups } : {})
  };
  fs.writeFileSync(path.join(specAbs, "spec.json"), JSON.stringify(specJson, null, 2) + "\n", "utf8");

  for (const p of plans) {
    const planAbs = path.join(specAbs, "plans", p.id);
    fs.mkdirSync(planAbs, { recursive: true });
    const planObj = makePlanObject({
      id: p.id,
      title: `Plan ${p.id}`,
      tasks: p.tasks,
      reviews: ["spec"],
      ...(p.verify ? { verify: p.verify } : {})
    });
    fs.writeFileSync(path.join(planAbs, "plan.json"), JSON.stringify(planObj, null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(planAbs, "plan.md"), makePlanMarkdown({ id: p.id }), "utf8");
  }

  gitExec(repoRoot, ["add", "-A"]);
  gitExec(repoRoot, ["commit", "-m", "add spec"]);

  if (config) {
    fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".swarm", "config.json"), JSON.stringify(config, null, 2) + "\n", "utf8");
  }

  return { outer, repoRoot, specId, specRel, specAbs };
}

function completeAndCommitPlanInWorktree(wtPath, planRelDir, fileRel, fileContent, testRel) {
  const startRes = runSwarmCli(["start", planRelDir, "--as", "agy", "--json"], { cwd: wtPath });
  assert.equal(startRes.status, 0, startRes.stderr || startRes.stdout);
  const tok = startRes.json.token;

  assert.equal(runSwarmCli(["task", "start", "t-test", "--model", "agy:gemini-4-hydrogen", "--token", tok, "--json"], { cwd: wtPath }).status, 0);
  fs.mkdirSync(path.dirname(path.join(wtPath, testRel)), { recursive: true });
  fs.writeFileSync(path.join(wtPath, testRel), "export const ok = true;\n", "utf8");
  assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: wtPath }).status, 0);

  assert.equal(runSwarmCli(["task", "start", "t-code", "--model", "agy:gemini-4-neon", "--token", tok, "--json"], { cwd: wtPath }).status, 0);
  fs.mkdirSync(path.dirname(path.join(wtPath, fileRel)), { recursive: true });
  fs.writeFileSync(path.join(wtPath, fileRel), fileContent, "utf8");
  assert.equal(runSwarmCli(["task", "done", "t-code", "--token", tok, "--json"], { cwd: wtPath }).status, 0);

  const ver = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: wtPath });
  assert.equal(ver.status, 0, ver.stderr || ver.stdout);
  assert.equal(ver.json.pass, true);

  const rev = runSwarmCli(["review", "start", "spec", "--model", "agy:gemini-4-carbon", "--token", tok, "--json"], { cwd: wtPath });
  assert.equal(rev.status, 0, rev.stderr || rev.stdout);
  fs.writeFileSync(
    path.join(wtPath, ".swarm", "current", "reviews", "spec.md"),
    "Verdict: PASS\nEvidence:\n- tests pass and lane is clean.\n",
    "utf8"
  );

  fs.writeFileSync(
    path.join(wtPath, planRelDir, "handover.md"),
    "# Handover\n\n## Pitfalls & Lessons\n- Verified parallel worktree isolation.\n\nLessons: none — demo test run.\n",
    "utf8"
  );

  const cls = runSwarmCli(["close", "--token", tok, "--json"], { cwd: wtPath });
  assert.equal(cls.status, 0, cls.stderr || cls.stdout);

  gitExec(wtPath, ["add", "-A"]);
  gitExec(wtPath, ["commit", "-m", `complete ${planRelDir}`]);
}

function twoDisjointPlans(group = "wave-1") {
  return [
    {
      id: "01-auth",
      group,
      tasks: [
        { id: "t-test", role: "test-agent", globs: ["tests/auth/**"], weight: "light", deps: [], acs: ["AC-1"] },
        { id: "t-code", role: "code-agent", globs: ["src/auth/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] }
      ]
    },
    {
      id: "02-billing",
      group,
      tasks: [
        { id: "t-test", role: "test-agent", globs: ["tests/billing/**"], weight: "light", deps: [], acs: ["AC-1"] },
        { id: "t-code", role: "code-agent", globs: ["src/billing/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] }
      ]
    }
  ];
}

describe("Tier 2: spec.json parallel group worktrees, cross-worktree status, and verify-merge", () => {
  test("1. open creates outside-repo worktrees, runs copyFiles & bootstrap, inherits primary config, and spec status sees both ACTIVE runs", (t) => {
    const config = {
      schema: "d3n-swarm/config@1",
      verify: { test: ["node", "-e", "process.exit(0)"] },
      worktree: {
        copyFiles: [".env.local"],
        bootstrap: ["node", "-e", "require('fs').writeFileSync('bootstrap.marker', 'ok')"]
      }
    };
    const { outer, repoRoot, specId, specRel } = makeSpecRepo(t, { plans: twoDisjointPlans("wave-1"), config });
    fs.writeFileSync(path.join(repoRoot, ".env.local"), "SECRET=demo\n", "utf8");

    const openRes = runSwarmCli(["spec", "worktree", "open", specRel, "--group", "wave-1", "--json"], { cwd: repoRoot });
    assert.equal(openRes.status, 0, openRes.stderr || openRes.stdout);
    assert.equal(openRes.json.worktrees.length, 2);

    const wtAuth = openRes.json.worktrees.find((w) => w.planId === "01-auth");
    const wtBill = openRes.json.worktrees.find((w) => w.planId === "02-billing");
    assert.ok(wtAuth && wtBill);
    // Default location is strictly OUTSIDE the repo under ../.swarm-worktrees/<repoName>/<specId>/<planId>
    assert.equal(wtAuth.path, path.join(fs.realpathSync.native(outer), ".swarm-worktrees", "repo", specId, "01-auth"));
    assert.equal(fs.readFileSync(path.join(wtAuth.path, ".env.local"), "utf8"), "SECRET=demo\n");
    assert.equal(fs.readFileSync(path.join(wtAuth.path, "bootstrap.marker"), "utf8"), "ok");
    assert.equal(wtAuth.bootstrapRan, true);

    // Linked worktree inherits uncommitted primary .swarm/config.json via readConfig()
    const linkedCfg = readConfig(resolveRun(wtAuth.path), { bundleRoot: REPO_ROOT });
    assert.equal(linkedCfg.status, "ok");
    assert.deepEqual(linkedCfg.config.worktree.copyFiles, [".env.local"]);

    // Start BOTH runs concurrently in their isolated linked worktrees
    const s1 = runSwarmCli(["start", `${specRel}/plans/01-auth`, "--as", "agy", "--json"], { cwd: wtAuth.path });
    const s2 = runSwarmCli(["start", `${specRel}/plans/02-billing`, "--as", "agy", "--json"], { cwd: wtBill.path });
    assert.equal(s1.status, 0, s1.stderr || s1.stdout);
    assert.equal(s2.status, 0, s2.stderr || s2.stdout);

    // spec status from primary worktree detects BOTH ACTIVE runs simultaneously
    const stRes = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
    assert.equal(stRes.status, 0, stRes.stderr || stRes.stdout);
    const rowAuth = stRes.json.plans.find((p) => p.id === "01-auth");
    const rowBill = stRes.json.plans.find((p) => p.id === "02-billing");
    assert.equal(rowAuth.status, "ACTIVE");
    assert.equal(rowBill.status, "ACTIVE");
    assert.equal(rowAuth.worktree, wtAuth.path);
    assert.equal(rowBill.worktree, wtBill.path);
    assert.equal(stRes.json.runs.length, 2);

    // spec worktree list reports both ACTIVE
    const listRes = runSwarmCli(["spec", "worktree", "list", specRel, "--json"], { cwd: repoRoot });
    assert.equal(listRes.status, 0);
    assert.equal(listRes.json.worktrees.length, 2);
    assert.ok(listRes.json.worktrees.every((w) => w.runStatus === "ACTIVE"));

    // clean refuses while runs are ACTIVE
    const cleanFail = runSwarmCli(["spec", "worktree", "clean", specRel, "--group", "wave-1", "--json"], { cwd: repoRoot });
    assert.notEqual(cleanFail.status, 0);
    assert.equal(cleanFail.json.code, "E_RUN_EXISTS");
  });

  test("2. open refuses overlapping group, protected branch, dirty repo, blocked deps, and rolls back on bootstrap failure", (t) => {
    // 2a. Overlapping globs in same group
    const overlapCtx = makeSpecRepo(t, {
      plans: [
        {
          id: "01-a",
          group: "g1",
          tasks: [{ id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        },
        {
          id: "02-b",
          group: "g1",
          tasks: [{ id: "t-1", role: "code-agent", globs: ["src/sub/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        }
      ]
    });
    const ovRes = runSwarmCli(["spec", "worktree", "open", overlapCtx.specRel, "--group", "g1", "--json"], { cwd: overlapCtx.repoRoot });
    assert.notEqual(ovRes.status, 0);
    assert.equal(ovRes.json.code, "E_PLAN_INVALID");

    // 2b. Protected branch refusal
    const mainCtx = makeSpecRepo(t, { plans: twoDisjointPlans("wave-1"), branch: "main" });
    const mainRes = runSwarmCli(["spec", "worktree", "open", mainCtx.specRel, "--group", "wave-1", "--json"], { cwd: mainCtx.repoRoot });
    assert.notEqual(mainRes.status, 0);
    assert.equal(mainRes.json.code, "E_BAD_BASE");

    // 2c. Bootstrap failure rolls back all created worktrees and branches cleanly
    const failBootCtx = makeSpecRepo(t, {
      plans: twoDisjointPlans("wave-1"),
      config: {
        schema: "d3n-swarm/config@1",
        worktree: { bootstrap: ["node", "-e", "process.exit(1)"] }
      }
    });
    const fbRes = runSwarmCli(["spec", "worktree", "open", failBootCtx.specRel, "--group", "wave-1", "--json"], { cwd: failBootCtx.repoRoot });
    assert.notEqual(fbRes.status, 0);
    assert.equal(fbRes.json.code, "E_BAD_BASE");
    const wtListAfter = gitExec(failBootCtx.repoRoot, ["worktree", "list", "--porcelain"]);
    assert.equal(wtListAfter.includes("01-auth"), false, "failed worktree must be rolled back");
    const branchesAfter = gitExec(failBootCtx.repoRoot, ["branch", "--list"]);
    assert.equal(branchesAfter.includes("swarm/"), false, "failed branch must be rolled back");
  });

  test("3. Full parallel merge lifecycle: dry-run, anti-spoof manual TTY policy, auto group merge + integration verify, Law #5 protected branch refusal, and clean", async (t) => {
    const config = {
      schema: "d3n-swarm/config@1",
      verify: { test: ["node", "-e", "const fs=require('fs'); if(!fs.existsSync('src/auth/a.js')||!fs.existsSync('src/billing/b.js')) process.exit(1);"] }
    };
    const plans = twoDisjointPlans("phase-1").map((p) => ({
      ...p,
      verify: { test: ["node", "-e", "process.exit(0)"] }
    }));
    const { repoRoot, specId, specRel, specAbs } = makeSpecRepo(t, {
      plans,
      groups: { "phase-1": { merge: "manual" } },
      config
    });

    const openRes = runSwarmCli(["spec", "worktree", "open", specRel, "--group", "phase-1", "--json"], { cwd: repoRoot });
    assert.equal(openRes.status, 0, openRes.stderr || openRes.stdout);
    const wtAuth = openRes.json.worktrees.find((w) => w.planId === "01-auth");
    const wtBill = openRes.json.worktrees.find((w) => w.planId === "02-billing");

    completeAndCommitPlanInWorktree(wtAuth.path, `${specRel}/plans/01-auth`, "src/auth/a.js", "export const a = 1;\n", "tests/auth/a.test.js");
    completeAndCommitPlanInWorktree(wtBill.path, `${specRel}/plans/02-billing`, "src/billing/b.js", "export const b = 2;\n", "tests/billing/b.test.js");

    // `list` gives the same answer from the primary checkout and from a linked worktree
    for (const cwd of [repoRoot, wtAuth.path]) {
      const res = runSwarmCli(["spec", "worktree", "list", specRel, "--group", "phase-1", "--json"], { cwd });
      assert.deepEqual(res.json.worktrees.map((w) => [w.planId, w.closed, w.dirty]), [["01-auth", true, false], ["02-billing", true, false]], `list from ${cwd}`);
    }
    for (const [spec, cwd] of [[specAbs, wtAuth.path], [path.join(wtBill.path, specRel), repoRoot]]) {
      const res = runSwarmCli(["spec", "worktree", "list", spec, "--json"], { cwd });
      assert.ok(res.json.worktrees.length === 2 && res.json.worktrees.every((w) => w.closed), `absolute ${spec} from ${cwd}`);
    }

    // 3a. Dry-run verify-merge reports clean, 0 conflicts, 0 overlaps, manual policy
    const dryRes = runSwarmCli(["spec", "worktree", "verify-merge", specRel, "--group", "phase-1", "--json"], { cwd: repoRoot });
    assert.equal(dryRes.status, 0, dryRes.stderr || dryRes.stdout);
    assert.equal(dryRes.json.clean, true);
    assert.equal(dryRes.json.applied, false);
    assert.equal(dryRes.json.mergePolicy, "manual");
    assert.equal(dryRes.json.mergeCommands.length, 2);

    // 3b. Anti-spoof: uncommitted working-tree edit changing merge -> "auto" MUST NOT bypass manual TTY gate!
    const specJsonPath = path.join(specAbs, "spec.json");
    const origSpecRaw = fs.readFileSync(specJsonPath, "utf8");
    const tampered = JSON.parse(origSpecRaw);
    tampered.groups["phase-1"].merge = "auto";
    fs.writeFileSync(specJsonPath, JSON.stringify(tampered, null, 2) + "\n", "utf8");
    // Even if we check dry-run, mergePolicy must still read "manual" from committed feat/epic!
    const antiSpoofDry = runSwarmCli(["spec", "worktree", "verify-merge", specRel, "--group", "phase-1", "--json"], { cwd: repoRoot });
    assert.equal(antiSpoofDry.status, 0);
    assert.equal(antiSpoofDry.json.mergePolicy, "manual");
    // Restore clean working tree
    fs.writeFileSync(specJsonPath, origSpecRaw, "utf8");

    // 3c. Manual --apply without TTY is refused (E_HUMAN_REQUIRED)
    const noTtyApply = runSwarmCli(["spec", "worktree", "verify-merge", specRel, "--group", "phase-1", "--apply", "--json"], { cwd: repoRoot });
    assert.notEqual(noTtyApply.status, 0);
    assert.equal(noTtyApply.json.code, "E_HUMAN_REQUIRED");

    // 3d. Manual --apply WITH interactive human TTY succeeds, merges both branches, and runs integration verify.test!
    const ttyApply = await verifyMerge([specRel, "--group", "phase-1", "--apply", "--json"], {
      cwd: repoRoot,
      bundleRoot: REPO_ROOT,
      io: {
        isTTY: true,
        readLine: async () => `${specId}/phase-1`
      }
    });
    assert.equal(ttyApply.exitCode, 0, JSON.stringify(ttyApply.result));
    assert.equal(ttyApply.result.applied, true);
    assert.equal(ttyApply.result.verifyPassed, true);
    assert.equal(fs.existsSync(path.join(repoRoot, "src", "auth", "a.js")), true);
    assert.equal(fs.existsSync(path.join(repoRoot, "src", "billing", "b.js")), true);

    // 3e. Clean worktrees and safely delete merged branches
    const cleanRes = runSwarmCli(["spec", "worktree", "clean", specRel, "--group", "phase-1", "--delete-branches", "--json"], { cwd: repoRoot });
    assert.equal(cleanRes.status, 0, cleanRes.stderr || cleanRes.stdout);
    assert.equal(cleanRes.json.removed.length, 2);
    assert.ok(cleanRes.json.removed.every((r) => r.branchDeleted === true));
    assert.equal(fs.existsSync(wtAuth.path), false);
    assert.equal(fs.existsSync(wtBill.path), false);
  });

  test("4. Auto-merge group applies without TTY on feature branch, refuses protected branch (Law #5), and catches text conflict / cross-plan overlap", (t) => {
    // 4a. Committed merge: "auto" works without TTY on feat/epic, still refuses --into main!
    const autoCtx = makeSpecRepo(t, {
      plans: twoDisjointPlans("phase-auto"),
      groups: { "phase-auto": { merge: "auto" } },
      config: { schema: "d3n-swarm/config@1", verify: { test: ["node", "-e", "process.exit(0)"] } }
    });
    const opened = runSwarmCli(["spec", "worktree", "open", autoCtx.specRel, "--group", "phase-auto", "--json"], { cwd: autoCtx.repoRoot });
    assert.equal(opened.status, 0, opened.stderr || opened.stdout);
    const wtA = opened.json.worktrees.find((w) => w.planId === "01-auth");
    const wtB = opened.json.worktrees.find((w) => w.planId === "02-billing");
    completeAndCommitPlanInWorktree(wtA.path, `${autoCtx.specRel}/plans/01-auth`, "src/auth/a.js", "export const a = 1;\n", "tests/auth/a.test.js");
    completeAndCommitPlanInWorktree(wtB.path, `${autoCtx.specRel}/plans/02-billing`, "src/billing/b.js", "export const b = 2;\n", "tests/billing/b.test.js");

    // Law #5: even auto group refuses --into main --apply
    const protRes = runSwarmCli(
      ["spec", "worktree", "verify-merge", autoCtx.specRel, "--group", "phase-auto", "--into", "main", "--apply", "--json"],
      { cwd: autoCtx.repoRoot }
    );
    assert.notEqual(protRes.status, 0);
    assert.equal(protRes.json.code, "E_PUBLISH_BLOCKED");

    // Non-protected feature branch applies cleanly WITHOUT TTY
    const autoApply = runSwarmCli(
      ["spec", "worktree", "verify-merge", autoCtx.specRel, "--group", "phase-auto", "--apply", "--json"],
      { cwd: autoCtx.repoRoot }
    );
    assert.equal(autoApply.status, 0, autoApply.stderr || autoApply.stdout);
    assert.equal(autoApply.json.applied, true);
    assert.equal(autoApply.json.mergePolicy, "auto");
    assert.equal(autoApply.json.verifyPassed, true);

    // 4b. Conflict & cross-plan overlap detection when two branches tamper the same file
    const conflictCtx = makeSpecRepo(t, { plans: twoDisjointPlans("phase-conflict") });
    const opC = runSwarmCli(["spec", "worktree", "open", conflictCtx.specRel, "--group", "phase-conflict", "--json"], { cwd: conflictCtx.repoRoot });
    assert.equal(opC.status, 0);
    const cA = opC.json.worktrees.find((w) => w.planId === "01-auth");
    const cB = opC.json.worktrees.find((w) => w.planId === "02-billing");
    completeAndCommitPlanInWorktree(cA.path, `${conflictCtx.specRel}/plans/01-auth`, "src/auth/a.js", "export const a = 1;\n", "tests/auth/a.test.js");
    completeAndCommitPlanInWorktree(cB.path, `${conflictCtx.specRel}/plans/02-billing`, "src/billing/b.js", "export const b = 2;\n", "tests/billing/b.test.js");

    // Tamper README.md differently on both branches to force both cross-plan overlap AND git text conflict
    fs.writeFileSync(path.join(cA.path, "README.md"), "# Edited by auth\n", "utf8");
    gitExec(cA.path, ["add", "README.md"]);
    gitExec(cA.path, ["commit", "-m", "tamper auth"]);

    fs.writeFileSync(path.join(cB.path, "README.md"), "# Edited by billing\n", "utf8");
    gitExec(cB.path, ["add", "README.md"]);
    gitExec(cB.path, ["commit", "-m", "tamper billing"]);

    const vmConflict = runSwarmCli(
      ["spec", "worktree", "verify-merge", conflictCtx.specRel, "--group", "phase-conflict", "--json"],
      { cwd: conflictCtx.repoRoot }
    );
    assert.notEqual(vmConflict.status, 0);
    assert.equal(vmConflict.json.code, "E_OUT_OF_SCOPE");
    assert.ok(vmConflict.json.details.overlaps.some((o) => o.path === "README.md"));
    assert.ok(vmConflict.json.details.conflicts.length > 0);
  });
});

/** A group whose plan branches are already closed. Built with git only: verify-merge reads branches, not worktrees. */
function makeClosedGroup(t, { files = {}, extra = {}, test: verifyTest = ["node", "-e", "require('fs').writeFileSync('.swarm/tests-ran', '')"] } = {}) {
  const { repoRoot, specId, specRel, specAbs } = makeSpecRepo(t, { plans: twoDisjointPlans("g") });
  const specFile = path.join(specAbs, "spec.json");
  const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repoRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, rel), text);
  };
  const commit = (message) => {
    gitExec(repoRoot, ["add", "-A"]);
    gitExec(repoRoot, ["commit", "--allow-empty", "-m", message]);
  };
  for (const [rel, text] of Object.entries(extra)) write(rel, text);
  commit("base");
  for (const [planId, rel] of [["01-auth", "src/auth/a.js"], ["02-billing", "src/billing/b.js"]]) {
    gitExec(repoRoot, ["checkout", "-q", "-b", worktreeBranchFor(specId, planId), "feat/epic"]);
    for (const [file, text] of Object.entries({ [rel]: "export {};\n", ...files[planId] })) write(file, text);
    write(`${specRel}/plans/${planId}/handover.md`, "Outcome: closed\n");
    commit(planId);
  }
  gitExec(repoRoot, ["checkout", "-q", "feat/epic"]);
  return {
    repoRoot,
    specRel,
    write,
    commit,
    ranFile: path.join(repoRoot, ".swarm", "tests-ran"),
    sha: (ref = "feat/epic") => gitExec(repoRoot, ["rev-parse", ref]),
    /** groups: undefined leaves the key out. */
    writeSpec: (groups, more = {}) => write(`${specRel}/spec.json`, JSON.stringify({ ...spec, ...more, groups }, null, 2)),
    writeRawSpec: (text) => (text === null ? fs.rmSync(specFile) : fs.writeFileSync(specFile, text)),
    setAutonomy: (autonomy) => write(".swarm/config.json", JSON.stringify({ schema: "d3n-swarm/config@1", verify: { test: verifyTest }, autonomy })),
    merge: (...flags) => runSwarmCli(["spec", "worktree", "verify-merge", specRel, "--group", "g", ...flags, "--json"], { cwd: repoRoot })
  };
}

describe("autonomy as the default merge policy (docs/specs/2026-12-23-autonomy, C-03)", () => {
  const refused = (res, code) => {
    assert.notEqual(res.status, 0, res.stdout);
    assert.equal(res.json?.code, code, res.stdout || res.stderr);
  };
  const dryPolicy = (r, expected, note) => {
    const res = r.merge();
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.equal(res.json.mergePolicy, expected, note);
  };

  test("AC-4, AC-5 (TC-07): committed merge policy x autonomy, --apply without a TTY", (t) => {
    const r = makeClosedGroup(t);
    for (const [groups, autonomy, applied] of [
      [undefined, undefined, false],
      [undefined, "manual", false],
      [undefined, "auto", true],
      [{ g: {} }, "auto", true],
      [{ g: { merge: "manual" } }, "auto", false],
      [{ g: { merge: null } }, "auto", false],
      [{ g: { merge: "auto" } }, "manual", true]
    ]) {
      const row = `groups=${JSON.stringify(groups)} autonomy=${autonomy}`;
      r.writeSpec(groups);
      r.commit("set policy");
      r.setAutonomy(autonomy);
      fs.rmSync(r.ranFile, { force: true });
      const before = r.sha();
      const res = r.merge("--apply");
      if (applied) {
        assert.equal(res.status, 0, `${row}: ${res.stdout || res.stderr}`);
        assert.equal(res.json.applied, true, row);
        assert.equal(res.json.mergePolicy, "auto", row);
        assert.ok(fs.existsSync(path.join(r.repoRoot, "src/billing/b.js")), row);
      } else {
        assert.equal(res.json?.code, "E_HUMAN_REQUIRED", `${row}: ${res.stdout || res.stderr}`);
        assert.equal(r.sha(), before, row);
      }
      assert.equal(fs.existsSync(r.ranFile), applied, `${row}: tests run only after a merge`);
      gitExec(r.repoRoot, ["reset", "-q", "--hard", before]);
    }

    r.setAutonomy("AUTO");
    refused(r.merge("--apply"), "E_PLAN_INVALID");
  });

  test("AC-5 (TC-08, TC-09): only the spec on the target branch counts; unreadable means manual", (t) => {
    const r = makeClosedGroup(t);
    r.setAutonomy("auto");
    dryPolicy(r, "auto", "control: without a committed policy autonomy decides");

    r.writeSpec({ g: { merge: "manual" } });
    r.commit("manual on the target branch");
    r.writeSpec(undefined);
    dryPolicy(r, "manual", "working copy without the key");

    // The plan branches keep the old spec, so changing it here cannot conflict with them.
    for (const text of [null, "{", "null", "[]", '"auto"']) {
      r.writeSpec(undefined);
      r.writeRawSpec(text);
      r.commit("unreadable spec on the target branch");
      const before = r.sha();
      r.writeSpec(undefined);
      dryPolicy(r, "manual", `committed spec: ${text}`);
      refused(r.merge("--apply"), "E_BAD_BASE");
      assert.equal(r.sha(), before);
    }
  });

  test("spec check warns about a group name that no plan uses, exactly when it turns the merge policy manual", (t) => {
    const r = makeClosedGroup(t);
    const check = (...flags) => runSwarmCli(["spec", "check", r.specRel, ...flags], { cwd: r.repoRoot });
    for (const [groups, policy, unused] of [
      [undefined, "manual", null],
      [{ g: { merge: "auto" } }, "auto", null],
      [{ g: { merge: "auto" }, old: { merge: "manual" } }, "manual", ["old"]]
    ]) {
      r.writeSpec(groups);
      r.commit(JSON.stringify(groups ?? "no groups"));
      dryPolicy(r, policy, JSON.stringify(groups));
      const res = check("--json");
      assert.equal(res.status, 0, res.stdout);
      assert.deepEqual(res.json.warnings.map((w) => [w.kind, w.groups]), unused ? [["group-unused", unused]] : []);
      assert.equal(/^warning: group-unused groups=\["old"\] effect=every group/m.test(check().stdout), Boolean(unused));
    }
  });

  test("AC-5 (TC-09b): a malformed or misspelled committed policy means manual", (t) => {
    const r = makeClosedGroup(t);
    const auto = { g: { merge: "auto" } };
    const unknownKey = { note: "not in the schema" };
    const rows = [
      ["control: valid, no policy", "auto", "auto", undefined],
      ["group is a string", "auto", "manual", { g: "manual" }],
      ["misspelled merge key", "auto", "manual", { g: { merg: "manual" } }],
      ["groups is a string", "auto", "manual", "manual"],
      ["groups is an array", "auto", "manual", []],
      ["group name in the wrong case", "auto", "manual", { G: { merge: "manual" } }],
      ["group name no plan uses, next to a valid one", "auto", "manual", { ...auto, G: { merge: "manual" } }],
      ["invalid elsewhere, autonomy auto", "auto", "manual", auto, unknownKey],
      ["invalid elsewhere, autonomy manual", "manual", "manual", auto, unknownKey],
      ["control: valid again, no policy", "auto", "auto", undefined]
    ];
    const actual = {};
    for (const [name, autonomy, , groups, more] of rows) {
      r.writeSpec(groups, more);
      r.commit(name);
      r.setAutonomy(autonomy);
      const res = r.merge();
      assert.equal(res.status, 0, `${name}: ${res.stdout || res.stderr}`);
      actual[name] = res.json.mergePolicy;
    }
    // Compared as one table, so a failure shows every wrong row.
    assert.deepEqual(actual, Object.fromEntries(rows.map(([name, , expected]) => [name, expected])));

    r.writeSpec({ g: { merg: "manual" } });
    r.commit("misspelled policy, --apply");
    const before = r.sha();
    refused(r.merge("--apply"), "E_HUMAN_REQUIRED");
    assert.equal(r.sha(), before);
    assert.equal(fs.existsSync(r.ranFile), false, "tests must not run");
  });

  test("AC-7 (TC-10): auto does not lift the protected-branch, overlap and conflict checks", (t) => {
    const lines = (first, last) => `${[first, 2, 3, 4, 5, 6, 7, 8, last].join("\n")}\n`;
    const overlap = makeClosedGroup(t, {
      extra: { "shared.txt": lines(1, 9) },
      files: { "01-auth": { "shared.txt": lines("auth", 9) }, "02-billing": { "shared.txt": lines(1, "billing") } }
    });
    const conflict = makeClosedGroup(t, { files: { "01-auth": { "README.md": "# auth\n" } } });
    conflict.write("README.md", "# epic\n");
    conflict.commit("edit on the target branch");

    for (const [r, overlaps, conflicts] of [[overlap, true, false], [conflict, false, true]]) {
      r.setAutonomy("auto");
      const before = r.sha();
      const res = r.merge("--apply");
      refused(res, "E_OUT_OF_SCOPE");
      assert.equal(res.json.details.mergePolicy, "auto");
      assert.equal(res.json.details.overlaps.length > 0, overlaps, res.stdout);
      assert.equal(res.json.details.conflicts.length > 0, conflicts, res.stdout);
      assert.equal(r.sha(), before);

      const main = r.sha("main");
      refused(r.merge("--into", "main", "--apply"), "E_PUBLISH_BLOCKED");
      assert.equal(r.sha("main"), main);
    }
  });

  test("protectedBranches takes patterns, as in the publish gate: --apply and open refuse a matching branch", (t) => {
    const r = makeClosedGroup(t);
    gitExec(r.repoRoot, ["branch", "-m", "feat/epic", "release/1.0"]);
    const protect = (...protectedBranches) =>
      r.write(".swarm/config.json", JSON.stringify({ schema: "d3n-swarm/config@1", verify: { test: ["node", "-e", "0"] }, autonomy: "auto", publish: { protectedBranches } }));
    const open = () => runSwarmCli(["spec", "worktree", "open", r.specRel, "--group", "g", "--json"], { cwd: r.repoRoot });
    const before = r.sha("HEAD");

    for (const pattern of ["release/*", "release/**", "release/1.0"]) {
      protect("main", pattern);
      refused(r.merge("--apply"), "E_PUBLISH_BLOCKED");
      const opened = open();
      refused(opened, "E_BAD_BASE");
      assert.deepEqual(opened.json.details, { branch: "release/1.0", protected: ["main", "master", pattern] });
      assert.equal(r.sha("HEAD"), before, pattern);
    }
    // The built-in names stay protected when the list does not repeat them.
    refused(r.merge("--into", "main", "--apply"), "E_PUBLISH_BLOCKED");

    protect("release", "hotfix/*");
    const res = r.merge("--apply");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.notEqual(r.sha("HEAD"), before);

    // git shortens the branch to `heads/release/1.0` when a tag has the same name.
    gitExec(r.repoRoot, ["reset", "-q", "--hard", before]);
    protect("release/*");
    gitExec(r.repoRoot, ["tag", "release/1.0"]);
    refused(r.merge("--apply"), "E_PUBLISH_BLOCKED");
    refused(open(), "E_BAD_BASE");
    gitExec(r.repoRoot, ["tag", "-d", "release/1.0"]);

    // defaultBranch is protected without being in the list.
    r.write(".swarm/config.json", JSON.stringify({ schema: "d3n-swarm/config@1", defaultBranch: "release/1.0", autonomy: "auto", publish: { protectedBranches: ["main"] } }));
    refused(r.merge("--apply"), "E_PUBLISH_BLOCKED");
    assert.equal(r.sha("HEAD"), before);

    // The branches that open would create count too.
    gitExec(r.repoRoot, ["reset", "-q", "--hard", before]);
    const planBranch = worktreeBranchFor("2026-12-21-epic", "01-auth");
    gitExec(r.repoRoot, ["branch", "-D", planBranch]);
    protect("swarm/**");
    const created = open();
    refused(created, "E_BAD_BASE");
    assert.equal(created.json.details.branch, planBranch);
  });

  test("a spec that only the linked worktree has is refused without naming a folder that does not exist", (t) => {
    const r = makeClosedGroup(t);
    const wt = path.join(path.dirname(r.repoRoot), "wt-new");
    gitExec(r.repoRoot, ["worktree", "add", "-q", "-b", "feat/new-spec", wt, "feat/epic"]);
    fs.cpSync(path.join(wt, r.specRel), path.join(wt, "docs/specs/new"), { recursive: true });
    const args = ["spec", "worktree", "open", "docs/specs/new", "--group", "g"];
    const res = runSwarmCli([...args, "--json"], { cwd: wt });
    refused(res, "E_USAGE");
    assert.match(res.json.message, /primary checkout, and .* does not have it/);
    const plain = runSwarmCli(args, { cwd: wt });
    assert.match(plain.stdout + plain.stderr, /primary checkout, and .* does not have it/);
    assert.doesNotMatch(plain.stdout + plain.stderr, /^use /m);
  });

  test("a tag with the name of a plan branch does not replace it: list and the merge use the branch", (t) => {
    const r = makeClosedGroup(t);
    r.setAutonomy("auto");
    const planBranch = worktreeBranchFor("2026-12-21-epic", "01-auth");
    const wt = path.join(path.dirname(r.repoRoot), "wt-auth");
    gitExec(r.repoRoot, ["worktree", "add", "-q", wt, planBranch]);
    const work = gitExec(wt, ["rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(wt, "src/auth/fix.js"), "fix\n");
    gitExec(wt, ["add", "-A"]);
    gitExec(wt, ["commit", "-qm", "fix"]);

    gitExec(r.repoRoot, ["tag", planBranch, "main"]); // before the plan's work
    const listed = runSwarmCli(["spec", "worktree", "list", r.specRel, "--json"], { cwd: r.repoRoot });
    assert.deepEqual(listed.json.worktrees.map((w) => [w.planId, w.closed]), [["01-auth", true]]);
    gitExec(r.repoRoot, ["tag", "-f", planBranch, work]); // after the plan was closed, before the fix
    const dry = r.merge();
    assert.ok(dry.json.filesByPlan["01-auth"].includes("src/auth/fix.js"), dry.stdout);
    assert.equal(dry.json.mergeCommands[0], `git merge --no-ff refs/heads/${planBranch}`);

    // A conflict that only the branch has, not the tag, is found before the merge.
    const clean = r.sha();
    r.write("src/auth/fix.js", "other\n");
    r.commit("the same file on the target branch");
    const conflict = r.merge("--apply");
    refused(conflict, "E_OUT_OF_SCOPE");
    assert.equal(conflict.json.details.conflicts.length, 1, conflict.stdout);
    gitExec(r.repoRoot, ["reset", "-q", "--hard", clean]);

    const res = r.merge("--apply");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.equal(res.json.merged[0], planBranch);
    assert.ok(fs.existsSync(path.join(r.repoRoot, "src/auth/fix.js")), "the fix must be merged");
  });

  test("a committed spec that lists a plan twice means manual, so a group cannot take a plan from a manual one", (t) => {
    const r = makeClosedGroup(t);
    r.setAutonomy("auto");
    const { plans } = JSON.parse(fs.readFileSync(path.join(r.repoRoot, r.specRel, "spec.json"), "utf8"));
    r.writeSpec({ G: { merge: "manual" } }, { plans: [...plans, { ...plans[0], group: "G" }] });
    r.commit("01-auth is in g and in G");
    dryPolicy(r, "manual");
    const before = r.sha();
    refused(r.merge("--apply"), "E_HUMAN_REQUIRED");
    assert.equal(r.sha(), before);
  });

  for (const dir of [undefined, "wts"]) {
    test(`a spec folder of a linked worktree is refused with the right one named, worktree.dir=${dir}`, (t) => {
      const r = makeClosedGroup(t);
      const planBranch = worktreeBranchFor("2026-12-21-epic", "01-auth");
      r.write(".git/info/exclude", "wts/\n");
      r.write(".swarm/config.json", JSON.stringify({ schema: "d3n-swarm/config@1", ...(dir && { worktree: { dir } }) }));
      const wt = path.join(r.repoRoot, dir ?? "..", "wt-auth");
      gitExec(r.repoRoot, ["worktree", "add", "-q", wt, planBranch]);
      const primarySpec = path.join(fs.realpathSync.native(r.repoRoot), r.specRel); // native: git gives long names on Windows
      for (const command of ["verify-merge", "open"]) {
        const cli = (cwd, spec) => runSwarmCli(["spec", "worktree", command, spec, "--group", "g", "--json"], { cwd });
        const res = cli(wt, r.specRel);
        refused(res, "E_USAGE");
        assert.equal(res.json.details.use, primarySpec, command);
        assert.ok(res.json.message.includes(primarySpec), res.json.message);
        const plain = runSwarmCli(["spec", "worktree", command, r.specRel, "--group", "g"], { cwd: wt });
        assert.ok((plain.stdout + plain.stderr).includes(`use ${primarySpec}`), plain.stdout + plain.stderr);
        // The named folder works from the linked worktree too. open stops later, because the plan branches exist.
        const again = cli(wt, primarySpec);
        assert.notEqual(again.json.code, "E_USAGE", again.stdout);
        if (command === "verify-merge") assert.equal(again.status, 0, again.stdout);
      }
    });
  }

  test("a tag with the name of the branch does not replace it: open and verify-merge use the branch", (t) => {
    const r = makeClosedGroup(t);
    r.setAutonomy("auto");
    const planBranch = worktreeBranchFor("2026-12-21-epic", "01-auth");
    gitExec(r.repoRoot, ["tag", "feat/epic", "main"]); // an older commit, without the spec
    for (const flags of [[], ["--into", "feat/epic"]]) {
      const dry = r.merge(...flags);
      assert.equal(dry.status, 0, dry.stdout || dry.stderr);
      assert.equal(dry.json.mergePolicy, "auto", "the policy comes from the branch, not from the tag");
    }

    gitExec(r.repoRoot, ["branch", "-D", planBranch, worktreeBranchFor("2026-12-21-epic", "02-billing")]);
    const opened = runSwarmCli(["spec", "worktree", "open", r.specRel, "--group", "g", "--json"], { cwd: r.repoRoot });
    assert.equal(opened.status, 0, opened.stdout || opened.stderr);
    assert.equal(opened.json.base, "feat/epic");
    assert.equal(r.sha(planBranch), r.sha("refs/heads/feat/epic"));
  });

  test("--apply refuses when another branch is checked out, because git would merge into that one", (t) => {
    const r = makeClosedGroup(t);
    r.setAutonomy("auto");
    gitExec(r.repoRoot, ["checkout", "-q", "-B", "main"]); // main has the spec too
    const before = [r.sha("main"), r.sha("feat/epic")];
    const res = r.merge("--into", "feat/epic", "--apply");
    refused(res, "E_BAD_BASE");
    assert.deepEqual(res.json.details, { expected: "feat/epic", actual: "main" });
    assert.deepEqual([r.sha("main"), r.sha("feat/epic")], before);
  });

  test("a group worktree with unsaved changes or a run is not ready, so the merge cannot leave work behind", (t) => {
    const r = makeClosedGroup(t);
    r.setAutonomy("auto");
    const wt = path.join(path.dirname(r.repoRoot), "wt-auth");
    gitExec(r.repoRoot, ["worktree", "add", "-q", wt, worktreeBranchFor("2026-12-21-epic", "01-auth")]);
    const before = r.sha();
    for (const [rel, reason] of [
      ["src/auth/a.js", "worktree-dirty"], // changed
      ["src/auth/new.js", "worktree-dirty"], // untracked
      [".swarm/current/run.json", "run-active"]
    ]) {
      const file = path.join(wt, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "{}\n");
      const res = r.merge("--apply");
      refused(res, "E_TASKS_OPEN");
      assert.deepEqual(res.json.details.notReady.map((n) => [n.planId, n.reason]), [["01-auth", reason]], rel);
      assert.equal(r.sha(), before, rel);
      gitExec(wt, ["checkout", "-q", "--", "."]);
      gitExec(wt, ["clean", "-fdxq"]);
    }
    const res = r.merge("--apply");
    assert.equal(res.status, 0, res.stdout || res.stderr);
  });

  test("a file that one plan renames and another edits is an overlap, although git merges it without a conflict", (t) => {
    const text = (last) => `${[1, 2, 3, 4, 5, 6, 7, 8, last].join("\n")}\n`;
    const r = makeClosedGroup(t, { extra: { "shared.txt": text(9) }, files: { "02-billing": { "shared.txt": text("billing") } } });
    r.setAutonomy("auto");
    gitExec(r.repoRoot, ["checkout", "-q", worktreeBranchFor("2026-12-21-epic", "01-auth")]);
    gitExec(r.repoRoot, ["config", "merge.renames", "true"]); // the default, whatever the developer's own config says
    gitExec(r.repoRoot, ["mv", "shared.txt", "renamed.txt"]);
    r.commit("rename");
    gitExec(r.repoRoot, ["checkout", "-q", "feat/epic"]);
    const before = r.sha();
    const res = r.merge("--apply");
    refused(res, "E_OUT_OF_SCOPE");
    assert.deepEqual(res.json.details.overlaps, [{ path: "shared.txt", plans: ["01-auth", "02-billing"] }]);
    assert.deepEqual(res.json.details.conflicts, []);
    assert.equal(r.sha(), before);
  });

  test("AC-4 (TC-11): an auto merge whose tests fail is not reported as success", (t) => {
    const r = makeClosedGroup(t, { test: ["node", "-e", "process.exit(1)"] });
    r.setAutonomy("auto");
    const res = r.merge("--apply");
    refused(res, "E_NO_EVIDENCE");
    assert.equal(res.json.details.merged.length, 2);
  });
});

describe("a group merge stays unverified until its tests pass", () => {
  const FLAG = ["node", "-e", "process.exit(require('fs').existsSync('fixed.txt') ? 0 : 1)"];
  const REF = "refs/swarm/unverified/feat%2Fepic";
  const setup = (t, opts) => {
    const r = makeClosedGroup(t, { test: FLAG, ...opts });
    const spec = JSON.parse(fs.readFileSync(path.join(r.repoRoot, r.specRel, "spec.json"), "utf8"));
    const plan = (id, group, deps = []) => {
      const tasks = [{ id: "t-code", role: "code-agent", globs: [`src/${id}/**`], weight: "light", deps: [], acs: ["AC-1"] }];
      r.write(`${r.specRel}/plans/${id}/plan.json`, JSON.stringify(makePlanObject({ id, title: id, tasks, reviews: ["spec"] })));
      r.write(`${r.specRel}/plans/${id}/plan.md`, makePlanMarkdown({ id }));
      return { id, deps, ...(group && { group }) };
    };
    r.write(`${r.specRel}/spec.json`, JSON.stringify({ ...spec, plans: [...spec.plans, plan("03-report", null, ["01-auth", "02-billing"]), plan("04-next", "h", ["01-auth"])] }));
    r.commit("more plans");
    r.setAutonomy("auto");
    const cli = (...args) => runSwarmCli([...args, "--json"], { cwd: r.repoRoot });
    return {
      ...r,
      start: () => cli("start", `${r.specRel}/plans/03-report`, "--as", "claude"),
      open: (...flags) => cli("spec", "worktree", "open", r.specRel, "--group", "h", ...flags),
      record: () => gitExec(r.repoRoot, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/swarm"])
    };
  };
  const code = (res, expected) => assert.equal(res.json?.code, expected, res.stdout || res.stderr);

  test("failed tests block start and open; a second failed try still does; a fix and a passing try lift it", (t) => {
    const r = setup(t);
    const before = r.sha();
    code(r.merge("--apply"), "E_NO_EVIDENCE");
    assert.equal(r.record(), `${REF} ${before}`);
    code(r.start(), "E_MERGE_UNVERIFIED");
    code(r.open(), "E_MERGE_UNVERIFIED");
    const plain = runSwarmCli(["spec", "worktree", "verify-merge", r.specRel, "--group", "g", "--apply"], { cwd: r.repoRoot });
    assert.match(plain.stdout + plain.stderr, /merged code fails its tests/, "the hint must not send the reader to a run that start refuses");
    code(r.merge("--apply"), "E_NO_EVIDENCE");
    assert.equal(r.record(), `${REF} ${before}`, "a retry must not move the record to the merged commit");
    r.write("fixed.txt", "");
    r.commit("fix");
    code(r.start(), "E_MERGE_UNVERIFIED");
    assert.equal(r.merge("--apply").status, 0);
    assert.equal(r.record(), "");
    const started = r.start();
    assert.equal(started.status, 0, started.stdout || started.stderr);
  });

  test("a merge without a test result, as after a killed session, blocks start", (t) => {
    const r = setup(t);
    gitExec(r.repoRoot, ["update-ref", REF, "HEAD"]);
    gitExec(r.repoRoot, ["merge", "-q", "--no-ff", "-m", "merge(swarm): x", worktreeBranchFor("2026-12-21-epic", "01-auth"), worktreeBranchFor("2026-12-21-epic", "02-billing")]);
    code(r.start(), "E_MERGE_UNVERIFIED");
  });

  test("the record is written before the first merge", (t) => {
    const r = setup(t);
    fs.writeFileSync(path.join(r.repoRoot, ".git", "refs", "swarm"), "not a folder");
    const before = r.sha();
    code(r.merge("--apply"), "E_INTERNAL");
    assert.equal(r.sha(), before, "nothing may be merged without a record");
  });

  test("open refuses every name of the broken commit, and start refuses a fresh copy of the branch", (t) => {
    const r = setup(t);
    const before = r.sha();
    code(r.merge("--apply"), "E_NO_EVIDENCE");
    for (const base of ["feat/epic", "HEAD", "refs/heads/feat/epic", r.sha()]) code(r.open("--base", base), "E_MERGE_UNVERIFIED");
    gitExec(r.repoRoot, ["checkout", "-q", "-b", "feat/copy"]);
    code(r.start(), "E_MERGE_UNVERIFIED");
    // A tag on an older commit must not hide the broken branch.
    gitExec(r.repoRoot, ["checkout", "-q", "feat/epic"]);
    gitExec(r.repoRoot, ["tag", "feat/epic", "main"]);
    code(r.open(), "E_MERGE_UNVERIFIED");
    gitExec(r.repoRoot, ["tag", "-d", "feat/epic"]);
    // feat/epic is still broken, but this base is not.
    assert.notEqual(r.open("--base", before).json?.code, "E_MERGE_UNVERIFIED");
  });

  test("a reset branch is free, also after new commits and a merge of another branch", (t) => {
    const r = setup(t);
    const before = r.sha();
    code(r.merge("--apply"), "E_NO_EVIDENCE");
    gitExec(r.repoRoot, ["reset", "-q", "--hard", before]);
    code(r.start(), "E_DEPS_OPEN");
    gitExec(r.repoRoot, ["checkout", "-q", "-b", "side"]);
    r.write("side.txt", "");
    r.commit("side");
    gitExec(r.repoRoot, ["checkout", "-q", "feat/epic"]);
    gitExec(r.repoRoot, ["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    code(r.start(), "E_DEPS_OPEN");
  });

  for (const [failAt, expected] of [[1, "E_DEPS_OPEN"], [2, "E_MERGE_UNVERIFIED"]]) {
    test(`git merge ${failAt} fails: start gives ${expected}`, async (t) => {
      const r = setup(t);
      let merges = 0;
      const spawn = (cmd, args, opts) =>
        args.includes("--no-ff") && ++merges === failAt ? { status: 1, stdout: "", stderr: "forced" } : spawnSync(cmd, args, opts);
      const res = await verifyMerge([r.specRel, "--group", "g", "--apply"], { cwd: r.repoRoot, spawn });
      assert.equal(res.result.code, "E_OUT_OF_SCOPE", JSON.stringify(res.result));
      code(r.start(), expected);
    });
  }
});
