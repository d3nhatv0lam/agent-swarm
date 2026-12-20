import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli as runCheckPlanCli } from "../scripts/check-plan.mjs";
import { checkTask, runCli as runCheckTaskCli } from "../scripts/check-task.mjs";
import { analyzePlan, parsePlanMetadata } from "../scripts/lib/plan.mjs";
import { inspectPlanFile } from "../scripts/lib/review.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const checkPlanCli = path.join(repoRoot, "scripts", "check-plan.mjs");
const checkTaskCli = path.join(repoRoot, "scripts", "check-task.mjs");

function makeTempRepo(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-task-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

function makePlan({
  title = "demo",
  metadata = null,
  lanes = "- `src/app.mjs` — code-agent",
  openQuestions = "None."
} = {}) {
  const metaBlock = metadata ? `## Plan Metadata\n\n${metadata}\n\n` : "";
  return `# Plan: ${title}

${metaBlock}## Objective
Implement ${title}.

## Acceptance Criteria
- [ ] Criterion 1

## Scope / Lanes
${lanes}

## Contracts
- Contract 1

## Test Matrix
- TC-01: basic

## Out of Scope
Nothing else.

## Open Questions
${openQuestions}
`;
}

function makeTaskMd({ taskId, lifecycle = "IN_PROGRESS", rows }) {
  const tableRows = rows.map(([p, s]) => `| \`${p}\` | \`${s}\` | \`-\` | \`-\` |`).join("\n");
  return `# Task: ${taskId}

- **Task-Id:** \`${taskId}\`
- **Lifecycle:** \`${lifecycle}\`
- **Design:** None
- **Contracts:** None

## Plans

| Plan | Status | Base Commit | Closed Commit |
| :--- | :--- | :--- | :--- |
${tableRows}

## Checklist

- [ ] Milestone 1

## Handovers

- None
`;
}

function runSub(script, args) {
  return spawnSync(process.execPath, ["--throw-deprecation", script, ...args], { encoding: "utf8", windowsHide: true });
}

test("TC-11: parsePlanMetadata validates all C-03 rules and preserves legacy docs/plans/2026-*.md readiness table", () => {
  // Absent section -> present: false
  const absent = parsePlanMetadata(makePlan());
  assert.equal(absent.present, false);
  assert.deepEqual(absent.errors, []);

  // Valid block parses all 4 keys
  const validMeta = [
    "- Task-Folder: `docs/tasks/2026-12-18-demo`",
    "- Depends-On: `01-base`, `02-next`",
    "- Parallel-Group: `ui`",
    "- Inherited-Invariants: `INV-01`, `INV-02`"
  ].join("\n");
  const valid = parsePlanMetadata(makePlan({ metadata: validMeta }), { planId: "03-final" });
  assert.equal(valid.present, true);
  assert.equal(valid.taskFolder, "docs/tasks/2026-12-18-demo");
  assert.deepEqual(valid.dependsOn, ["01-base", "02-next"]);
  assert.equal(valid.parallelGroup, "ui");
  assert.deepEqual(valid.inheritedInvariants, ["INV-01", "INV-02"]);
  assert.deepEqual(valid.errors, []);

  // Self-dependency ignored when planId is null, reported when planId matches
  const selfDepText = makePlan({
    metadata: [
      "- Task-Folder: `docs/tasks/2026-12-18-demo`",
      "- Depends-On: `02-self`",
      "- Parallel-Group: None",
      "- Inherited-Invariants: None"
    ].join("\n")
  });
  assert.deepEqual(parsePlanMetadata(selfDepText, { planId: null }).errors, []);
  assert.ok(parsePlanMetadata(selfDepText, { planId: "02-self" }).errors.length === 1);
  const analyzedSelfDep = analyzePlan(selfDepText, { planId: "02-self" });
  assert.equal(analyzedSelfDep.ready, false);
  assert.equal(analyzedSelfDep.missing.filter((m) => m.startsWith("plan metadata:")).length, 1);

  // Unknown key, duplicate key, bad plan id, bad group, bad invariant -> each 1 plan metadata: error
  const invalidCases = [
    ["unknown key", "- Owner: `alice`"],
    ["duplicate key", "- Parallel-Group: `ui`\n- Parallel-Group: `api`"],
    ["bad plan id", "- Depends-On: `1-x`"],
    ["bad group", "- Parallel-Group: `Group A`"],
    ["bad invariant", "- Inherited-Invariants: `INV-1`"]
  ];
  for (const [label, meta] of invalidCases) {
    const r = analyzePlan(makePlan({ metadata: meta }), { planId: "02-check" });
    assert.equal(r.ready, false, label);
    const metaMissing = r.missing.filter((m) => m.startsWith("plan metadata:"));
    assert.equal(metaMissing.length, 1, `${label}: expected 1 plan metadata: error, got ${JSON.stringify(r.missing)}`);
  }

  // Pinned legacy regression table for all docs/plans/2026-*.md
  const expectedLegacy = {
    "2026-12-12-agent-swarm-v2.1.md": true,
    "2026-12-13-self-host-evolve.md": true,
    "2026-12-14-feedback-hardening-and-docs.md": true,
    "2026-12-14-npx-installer-skills-bridge.md": true,
    "2026-12-06-agent-swarm-v2.md": false,
    "2026-12-13-state-resume-archive.md": false
  };
  for (const [file, expectedReady] of Object.entries(expectedLegacy)) {
    let out = "";
    let err = "";
    const status = runCheckPlanCli(
      ["--repo", repoRoot, "--plan", `docs/plans/${file}`, "--json"],
      { stdout: { write: (s) => { out += String(s); } }, stderr: { write: (s) => { err += String(s); } } }
    );
    assert.equal(status, expectedReady ? 0 : 2, `${file} exit mismatch: ${err}${out}`);
    const r = JSON.parse(out);
    assert.equal(
      r.missing.some((m) => m.startsWith("plan metadata:")),
      false,
      `${file} must have no plan metadata: errors`
    );
    assert.equal(r.ready, expectedReady, `${file} ready mismatch`);
  }
});

test("TC-12: check-plan --json keeps exact 7 keys on metadata errors and passes basename as planId", (t) => {
  const root = makeTempRepo(t, {
    "docs/tasks/2026-12-18-demo/plans/02-self.md": makePlan({
      metadata: [
        "- Task-Folder: `docs/tasks/2026-12-18-demo`",
        "- Depends-On: `02-self`",
        "- Parallel-Group: None",
        "- Inherited-Invariants: None"
      ].join("\n")
    })
  });

  const sub = runSub(checkPlanCli, ["--repo", root, "--plan", "docs/tasks/2026-12-18-demo/plans/02-self.md", "--json"]);
  assert.equal(sub.status, 2);
  const parsed = JSON.parse(sub.stdout);
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ["criteria", "missing", "openQuestions", "plan", "ready", "scopeFiles", "suggestSingleAgent"]
  );
  assert.equal(parsed.ready, false);
  assert.ok(parsed.missing.some((m) => m.startsWith("plan metadata:")), parsed.missing.join("; "));

  const inspected = inspectPlanFile(root, "docs/tasks/2026-12-18-demo/plans/02-self.md");
  assert.equal(inspected.ok, false);
  assert.match(inspected.error, /plan metadata:/);
});

test("TC-13: check-task validates happy path, DRAFT exemption, cycle, unknown dep, Lifecycle, missing TASK.md, and escaping path", (t) => {
  const taskId = "2026-12-18-happy";
  const taskRel = `docs/tasks/${taskId}`;
  const root = makeTempRepo(t, {
    [`${taskRel}/TASK.md`]: makeTaskMd({
      taskId,
      rows: [
        ["plans/01-init.md", "CLOSED"],
        ["plans/02-mid.md", "READY"],
        ["plans/03-end.md", "READY"],
        ["plans/04-draft.md", "DRAFT"]
      ]
    }),
    [`${taskRel}/plans/01-init.md`]: makePlan({
      metadata: `- Task-Folder: \`${taskRel}\`\n- Depends-On: None\n- Parallel-Group: None\n- Inherited-Invariants: None`
    }),
    [`${taskRel}/plans/02-mid.md`]: makePlan({
      metadata: `- Task-Folder: \`${taskRel}\`\n- Depends-On: \`01-init\`\n- Parallel-Group: None\n- Inherited-Invariants: None`
    }),
    [`${taskRel}/plans/03-end.md`]: makePlan({
      metadata: `- Task-Folder: \`${taskRel}\`\n- Depends-On: \`02-mid\`\n- Parallel-Group: None\n- Inherited-Invariants: None`
    }),
    [`${taskRel}/plans/04-draft.md`]: makePlan({
      metadata: `- Task-Folder: \`${taskRel}\`\n- Depends-On: None\n- Parallel-Group: None\n- Inherited-Invariants: None`,
      openQuestions: "- Still deciding?"
    })
  });

  // Happy path + DRAFT row with open questions does not block task
  const happy = runSub(checkTaskCli, ["--repo", root, "--task", taskRel, "--json"]);
  assert.equal(happy.status, 0, happy.stdout + happy.stderr);
  const happyJson = JSON.parse(happy.stdout);
  assert.deepEqual(Object.keys(happyJson).sort(), ["lifecycle", "missing", "nextRunnable", "plans", "ready", "task"]);
  assert.equal(happyJson.ready, true);
  assert.equal(happyJson.task, taskRel);
  assert.deepEqual(happyJson.missing, []);
  assert.deepEqual(happyJson.nextRunnable, ["02-mid"]);
  assert.equal(happyJson.plans[1].path, `${taskRel}/plans/02-mid.md`);
  assert.deepEqual(
    Object.keys(happyJson.plans[0]).sort(),
    ["dependsOn", "id", "parallelGroup", "path", "ready", "status"]
  );

  // Cycle 02 <-> 03 -> exit 2 with pinned cycle string
  const cycId = "2026-12-18-cycle";
  const cycRel = `docs/tasks/${cycId}`;
  const cycRoot = makeTempRepo(t, {
    [`${cycRel}/TASK.md`]: makeTaskMd({
      taskId: cycId,
      rows: [
        ["plans/02-a.md", "READY"],
        ["plans/03-b.md", "READY"]
      ]
    }),
    [`${cycRel}/plans/02-a.md`]: makePlan({
      metadata: `- Task-Folder: \`${cycRel}\`\n- Depends-On: \`03-b\`\n- Parallel-Group: None\n- Inherited-Invariants: None`
    }),
    [`${cycRel}/plans/03-b.md`]: makePlan({
      metadata: `- Task-Folder: \`${cycRel}\`\n- Depends-On: \`02-a\`\n- Parallel-Group: None\n- Inherited-Invariants: None`
    })
  });
  const cycRes = runSub(checkTaskCli, ["--repo", cycRoot, "--task", cycRel, "--json"]);
  assert.equal(cycRes.status, 2);
  assert.ok(JSON.parse(cycRes.stdout).missing.includes("dependency cycle: 02-a -> 03-b -> 02-a"), cycRes.stdout);

  // Unknown dependency -> exit 2 with pinned string
  const unkId = "2026-12-18-unknown-dep";
  const unkRel = `docs/tasks/${unkId}`;
  const unkRoot = makeTempRepo(t, {
    [`${unkRel}/TASK.md`]: makeTaskMd({ taskId: unkId, rows: [["plans/01-only.md", "READY"]] }),
    [`${unkRel}/plans/01-only.md`]: makePlan({
      metadata: `- Task-Folder: \`${unkRel}\`\n- Depends-On: \`99-ghost\`\n- Parallel-Group: None\n- Inherited-Invariants: None`
    })
  });
  const unkRes = runSub(checkTaskCli, ["--repo", unkRoot, "--task", unkRel, "--json"]);
  assert.equal(unkRes.status, 2);
  assert.ok(JSON.parse(unkRes.stdout).missing.includes('unknown dependency "99-ghost" in 01-only'), unkRes.stdout);

  // Bad Lifecycle (IN_REVIEW) -> exit 2
  const lcId = "2026-12-18-bad-lc";
  const lcRel = `docs/tasks/${lcId}`;
  const lcRoot = makeTempRepo(t, {
    [`${lcRel}/TASK.md`]: makeTaskMd({ taskId: lcId, lifecycle: "IN_REVIEW", rows: [["plans/01-a.md", "READY"]] }),
    [`${lcRel}/plans/01-a.md`]: makePlan({
      metadata: `- Task-Folder: \`${lcRel}\`\n- Depends-On: None\n- Parallel-Group: None\n- Inherited-Invariants: None`
    })
  });
  const lcRes = runSub(checkTaskCli, ["--repo", lcRoot, "--task", lcRel, "--json"]);
  assert.equal(lcRes.status, 2);
  assert.ok(JSON.parse(lcRes.stdout).missing.includes('TASK.md Lifecycle "IN_REVIEW" is not a C-02 value'), lcRes.stdout);

  // Missing TASK.md -> exit 2 "TASK.md not found"
  const noTaskId = "2026-12-18-no-task-md";
  const noTaskRel = `docs/tasks/${noTaskId}`;
  const noTaskRoot = makeTempRepo(t, { [`${noTaskRel}/plans/01-a.md`]: makePlan() });
  const noTaskRes = runSub(checkTaskCli, ["--repo", noTaskRoot, "--task", noTaskRel, "--json"]);
  assert.equal(noTaskRes.status, 2);
  assert.ok(JSON.parse(noTaskRes.stdout).missing.includes("TASK.md not found"), noTaskRes.stdout);

  // Nonexistent folder and escaping path -> exit 1
  assert.equal(runSub(checkTaskCli, ["--repo", root, "--task", "docs/tasks/2026-12-18-missing"]).status, 1);
  assert.equal(runSub(checkTaskCli, ["--repo", root, "--task", "../outside"]).status, 1);

  // Direct runCli usage error -> exit 1
  let errOut = "";
  assert.equal(
    runCheckTaskCli([], { stdout: { write() {} }, stderr: { write: (s) => { errOut += String(s); } } }),
    1
  );
  assert.match(errOut, /Usage/i);
});

test("TC-14: check-task parallel group rules, Task-Folder normalization, and live v2.2 task folder check", (t) => {
  // Disjoint parallel group -> both runnable; ./ and backslash Task-Folder accepted
  const okId = "2026-12-18-par-ok";
  const okRel = `docs/tasks/${okId}`;
  const okRoot = makeTempRepo(t, {
    [`${okRel}/TASK.md`]: makeTaskMd({
      taskId: okId,
      rows: [
        ["plans/01-a.md", "READY"],
        ["plans/02-b.md", "READY"]
      ]
    }),
    [`${okRel}/plans/01-a.md`]: makePlan({
      lanes: "- `src/a.mjs` — code-agent",
      metadata: `- Task-Folder: \`./docs/tasks/${okId}/\`\n- Depends-On: None\n- Parallel-Group: \`ui\`\n- Inherited-Invariants: None`
    }),
    [`${okRel}/plans/02-b.md`]: makePlan({
      lanes: "- `src/b.mjs` — code-agent",
      metadata: `- Task-Folder: \`docs\\tasks\\${okId}\`\n- Depends-On: None\n- Parallel-Group: \`ui\`\n- Inherited-Invariants: None`
    })
  });
  const okRes = checkTask(okRoot, okRel);
  assert.equal(okRes.ready, true, okRes.missing.join("; "));
  assert.deepEqual(okRes.nextRunnable, ["01-a", "02-b"]);

  // Overlapping lanes src/** vs src/a.mjs -> exit 2 with pinned overlap string
  const ovId = "2026-12-18-par-overlap";
  const ovRel = `docs/tasks/${ovId}`;
  const ovRoot = makeTempRepo(t, {
    [`${ovRel}/TASK.md`]: makeTaskMd({
      taskId: ovId,
      rows: [
        ["plans/01-a.md", "READY"],
        ["plans/02-b.md", "READY"]
      ]
    }),
    [`${ovRel}/plans/01-a.md`]: makePlan({
      lanes: "- `src/**` — code-agent",
      metadata: `- Task-Folder: \`${ovRel}\`\n- Depends-On: None\n- Parallel-Group: \`ui\`\n- Inherited-Invariants: None`
    }),
    [`${ovRel}/plans/02-b.md`]: makePlan({
      lanes: "- `src/a.mjs` — code-agent",
      metadata: `- Task-Folder: \`${ovRel}\`\n- Depends-On: None\n- Parallel-Group: \`ui\`\n- Inherited-Invariants: None`
    })
  });
  const ovRes = runSub(checkTaskCli, ["--repo", ovRoot, "--task", ovRel, "--json"]);
  assert.equal(ovRes.status, 2);
  assert.ok(
    JSON.parse(ovRes.stdout).missing.includes('parallel group "ui": 01-a overlaps 02-b ("src/**" vs "src/a.mjs")'),
    ovRes.stdout
  );

  // Same-group plan depending on sibling -> exit 2
  const depId = "2026-12-18-par-dep";
  const depRel = `docs/tasks/${depId}`;
  const depRoot = makeTempRepo(t, {
    [`${depRel}/TASK.md`]: makeTaskMd({
      taskId: depId,
      rows: [
        ["plans/01-a.md", "READY"],
        ["plans/02-b.md", "READY"]
      ]
    }),
    [`${depRel}/plans/01-a.md`]: makePlan({
      lanes: "- `src/a.mjs` — code-agent",
      metadata: `- Task-Folder: \`${depRel}\`\n- Depends-On: None\n- Parallel-Group: \`ui\`\n- Inherited-Invariants: None`
    }),
    [`${depRel}/plans/02-b.md`]: makePlan({
      lanes: "- `src/b.mjs` — code-agent",
      metadata: `- Task-Folder: \`${depRel}\`\n- Depends-On: \`01-a\`\n- Parallel-Group: \`ui\`\n- Inherited-Invariants: None`
    })
  });
  const depRes = runSub(checkTaskCli, ["--repo", depRoot, "--task", depRel, "--json"]);
  assert.equal(depRes.status, 2);
  assert.ok(JSON.parse(depRes.stdout).missing.includes('parallel group "ui": 02-b depends on 01-a'), depRes.stdout);

  // Live check on docs/tasks/2026-12-18-agent-swarm-v2.2 (assert ONLY exit 0 and ready: true)
  const live = runSub(checkTaskCli, ["--repo", repoRoot, "--task", "docs/tasks/2026-12-18-agent-swarm-v2.2", "--json"]);
  assert.equal(live.status, 0, live.stdout + live.stderr);
  assert.equal(JSON.parse(live.stdout).ready, true);
});

test("TC-16: checkTask handles 20 chained plans in table order without recursion errors", (t) => {
  const taskId = "2026-12-18-chain-20";
  const taskRel = `docs/tasks/${taskId}`;
  const files = {};
  const rows = [];
  for (let i = 1; i <= 20; i++) {
    const id = `${String(i).padStart(2, "0")}-step`;
    const dep = i === 1 ? "None" : `\`${String(i - 1).padStart(2, "0")}-step\``;
    rows.push([`plans/${id}.md`, "READY"]);
    files[`${taskRel}/plans/${id}.md`] = makePlan({
      title: id,
      lanes: `- \`src/step-${i}.mjs\` — code-agent`,
      metadata: `- Task-Folder: \`${taskRel}\`\n- Depends-On: ${dep}\n- Parallel-Group: None\n- Inherited-Invariants: None`
    });
  }
  files[`${taskRel}/TASK.md`] = makeTaskMd({ taskId, rows });
  const root = makeTempRepo(t, files);

  const res = checkTask(root, taskRel);
  assert.equal(res.ready, true, res.missing.join("; "));
  assert.equal(res.plans.length, 20);
  assert.deepEqual(
    res.plans.map((p) => p.id),
    Array.from({ length: 20 }, (_, i) => `${String(i + 1).padStart(2, "0")}-step`)
  );
  assert.deepEqual(res.nextRunnable, ["01-step"]);
});
