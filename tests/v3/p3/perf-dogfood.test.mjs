import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  budget,
  REPO_ROOT,
  gitRun,
  makePlanObject,
  makeSpecObject,
  makeTempDir,
  runSwarmCli,
  toPosix
} from "../helpers.mjs";

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => {
      if (/^\s*\/\//.test(line)) return "";
      return line.replace(/\s+\/\/(?![^\n]*["'`]).*$/, "");
    })
    .join("\n");
}

function buildScaleSpecRepo(t) {
  const repoRoot = makeTempDir(t, "swarm-p3-scale-");
  gitRun(repoRoot, ["init"]);
  gitRun(repoRoot, ["checkout", "-B", "main"]);
  fs.writeFileSync(path.join(repoRoot, ".gitignore"), ".swarm/\n", "utf8");

  const specId = "2026-12-20-scale";
  const specDir = path.join(repoRoot, "docs", "specs", specId);
  const planEntries = [];

  for (let p = 1; p <= 20; p++) {
    const pad = String(p).padStart(2, "0");
    const planId = `${pad}-plan`;
    const wave = Math.floor((p - 1) / 5);
    const deps = wave > 0 ? [`${String((wave - 1) * 5 + 1).padStart(2, "0")}-plan`] : [];
    planEntries.push({ id: planId, deps });

    const tasks = [];
    for (let k = 1; k <= 20; k++) {
      const kPad = String(k).padStart(2, "0");
      tasks.push({
        id: `t-${kPad}`,
        role: k === 20 ? "test-agent" : "code-agent",
        globs:
          k === 20
            ? [
                `tests/p${pad}/a/**`,
                `tests/p${pad}/b/*.mjs`,
                `tests/p${pad}/c/*.mjs`,
                `tests/p${pad}/d/**`,
                `tests/p${pad}/e.test.mjs`
              ]
            : [
                `src/p${pad}/t${kPad}/a/**`,
                `src/p${pad}/t${kPad}/b/*.mjs`,
                `src/p${pad}/t${kPad}/c/*.js`,
                `src/p${pad}/t${kPad}/d/**`,
                `src/p${pad}/t${kPad}/e.mjs`
              ],
        weight: "normal",
        deps: k > 1 ? [`t-${String(k - 1).padStart(2, "0")}`] : [],
        acs: ["AC-1"]
      });
    }

    const pDir = path.join(specDir, "plans", planId);
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(
      path.join(pDir, "plan.json"),
      `${JSON.stringify(makePlanObject({ id: planId, tasks }), null, 2)}\n`,
      "utf8"
    );
    fs.writeFileSync(path.join(pDir, "plan.md"), `# Plan ${planId}\n`, "utf8");
  }

  fs.writeFileSync(
    path.join(specDir, "spec.json"),
    `${JSON.stringify(makeSpecObject({ id: specId, plans: planEntries }), null, 2)}\n`,
    "utf8"
  );

  gitRun(repoRoot, ["add", "."]);
  gitRun(repoRoot, ["commit", "-m", "seed 20x20x5 scale spec"]);
  gitRun(repoRoot, ["checkout", "-b", "feat/scale"]);

  return {
    repoRoot,
    specRel: toPosix(path.relative(repoRoot, specDir)),
    plan01Rel: toPosix(path.relative(repoRoot, path.join(specDir, "plans", "01-plan")))
  };
}

describe("P3 AC-10 / TC-04, TC-10: scale budget, git spawn cap, INV-01/INV-03 scans, deleted check-* scripts, and live spec dogfood", () => {
  test("AC-10 / TC-04: 20-plan x 20-task x 5-glob spec stays <= 500 ms p95 over 20 runs with <= 1 git spawn (Linux)", (t) => {
    if (process.platform !== "linux") {
      t.skip("Linux-only p95 benchmark");
      return;
    }

    const { repoRoot, specRel, plan01Rel } = buildScaleSpecRepo(t);
    const samples = 20;
    const p95Index = Math.ceil(0.95 * samples) - 1;

    const bench = (args, label) => {
      const durations = [];
      for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        const res = runSwarmCli(args, { cwd: repoRoot });
        const elapsed = performance.now() - t0;
        assert.equal(res.status, 0, `${label} iter ${i} failed: ${res.stdout} ${res.stderr}`);
        assert.equal(res.json?.ok, true, `${label} iter ${i} not ok`);
        durations.push(elapsed);
      }
      durations.sort((a, b) => a - b);
      const p95 = durations[p95Index];
      assert.ok(
        p95 <= budget(500),
        `${label} p95 ${p95.toFixed(1)} ms exceeded ${budget(500)} ms budget (p50=${durations[9].toFixed(1)} ms, max=${durations[samples - 1].toFixed(1)} ms)`
      );
    };

    bench(["plan", "check", plan01Rel, "--json"], "plan check");
    bench(["spec", "status", specRel, "--json"], "spec status");

    // Verify <= 1 git spawn for plan check, spec check, spec status
    const whichRes = spawnSync("which", ["git"], { encoding: "utf8" });
    const realGit = String(whichRes.stdout ?? "").trim();
    assert.ok(realGit, "real git binary must be locatable");

    const binDir = makeTempDir(t, "swarm-p3-git-count-");
    const countFile = path.join(binDir, "count.log");
    const shimPath = path.join(binDir, "git");
    fs.writeFileSync(shimPath, `#!/bin/sh\necho 1 >> "${countFile}"\nexec "${realGit}" "$@"\n`, "utf8");
    fs.chmodSync(shimPath, 0o755);

    const env = { PATH: `${binDir}:${process.env.PATH ?? ""}` };
    for (const [label, args] of [
      ["plan check", ["plan", "check", plan01Rel, "--json"]],
      ["spec check", ["spec", "check", specRel, "--json"]],
      ["spec status", ["spec", "status", specRel, "--json"]]
    ]) {
      fs.writeFileSync(countFile, "", "utf8");
      const res = runSwarmCli(args, { cwd: repoRoot, env });
      assert.equal(res.status, 0, `${label} under git shim failed: ${res.stdout} ${res.stderr}`);
      const count = fs.readFileSync(countFile, "utf8").split("\n").filter(Boolean).length;
      assert.ok(count <= 1, `${label} spawned git ${count} times (> 1)`);
    }
  });

  test("AC-10 / TC-10: INV-01 (.swarm literal) and INV-03 (child_process) scans on new P3 modules", () => {
    const targets = [
      path.join(REPO_ROOT, "scripts", "lib", "plancheck.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "cmd", "check.mjs")
    ];
    for (const file of targets) {
      assert.equal(fs.existsSync(file), true, `expected P3 module to exist: ${path.relative(REPO_ROOT, file)}`);
      const code = stripJsComments(fs.readFileSync(file, "utf8"));
      assert.equal(
        /\.swarm\b/.test(code),
        false,
        `INV-01 violation: .swarm literal found in ${path.relative(REPO_ROOT, file)}`
      );
      assert.equal(
        /\bchild_process\b/.test(code),
        false,
        `INV-03 violation: child_process reference found in ${path.relative(REPO_ROOT, file)}`
      );
    }
  });

  test("AC-7, AC-10 / TC-10: deleted v2.2 check-{plan,task,close}.mjs scripts are absent", () => {
    for (const name of ["check-plan.mjs", "check-task.mjs", "check-close.mjs"]) {
      const full = path.join(REPO_ROOT, "scripts", name);
      assert.equal(fs.existsSync(full), false, `legacy script must be deleted: scripts/${name}`);
    }
  });

  test("AC-10 / TC-10: live v3.0 spec folder dogfood (spec status, plan check 03, spec check)", () => {
    const liveSpecRel = "docs/specs/2026-12-20-agent-swarm-v3.0";
    const livePlan03Rel = `${liveSpecRel}/plans/03-plan-schema`;

    const st = runSwarmCli(["spec", "status", liveSpecRel, "--json"], { cwd: REPO_ROOT });
    assert.equal(st.status, 0, st.stdout || st.stderr);
    assert.equal(st.json?.ok, true);
    assert.equal(st.json?.specId, "2026-12-20-agent-swarm-v3.0");
    assert.ok(Array.isArray(st.json?.plans));
    assert.ok(Array.isArray(st.json?.waves));

    const byId = Object.fromEntries(st.json.plans.map((p) => [p.id, p]));
    assert.equal(byId["01-core-state"]?.status, "CLOSED");
    assert.equal(byId["02-permissions-tasks"]?.status, "CLOSED");
    assert.ok(
      ["ACTIVE", "PAUSED", "CLOSED"].includes(byId["03-plan-schema"]?.status),
      `expected 03-plan-schema to be ACTIVE, PAUSED, or CLOSED, got ${byId["03-plan-schema"]?.status}`
    );

    const chkPlan = runSwarmCli(["plan", "check", livePlan03Rel, "--json"], { cwd: REPO_ROOT });
    assert.equal(chkPlan.status, 0, chkPlan.stdout || chkPlan.stderr);
    assert.equal(chkPlan.json?.ok, true);
    assert.equal(chkPlan.json?.planId, "03-plan-schema");

    const chkSpec = runSwarmCli(["spec", "check", liveSpecRel, "--json"], { cwd: REPO_ROOT });
    assert.equal(chkSpec.json?.details?.specId ?? chkSpec.json?.specId, "2026-12-20-agent-swarm-v3.0");
    const specPlans = chkSpec.json?.details?.plans ?? chkSpec.json?.plans ?? [];
    for (const p of specPlans) {
      if (p.id === "05b-state-seal") {
        assert.ok(
          p.errors.every((e) => e.kind === "open-questions"),
          `draft 05b-state-seal should only report open-questions, got ${JSON.stringify(p.errors)}`
        );
      } else {
        assert.deepEqual(p.errors, [], `${p.id} must have zero errors`);
      }
    }
  });
});
