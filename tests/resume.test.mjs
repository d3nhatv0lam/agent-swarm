import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeReviewFingerprint } from "../scripts/lib/review.mjs";
import { buildResume, runCli } from "../scripts/resume.mjs";

const RESUME_KEYS = [
  "active",
  "paused",
  "runState",
  "phase",
  "taskId",
  "planId",
  "sourcePlan",
  "baseCommit",
  "reviews",
  "driftWarnings",
  "nextAction"
];

const NEXT_NO_RUN =
  "No run state. For a task folder run: node <bundle>/scripts/check-task.mjs --task <folder>";
const NEXT_CLOSED =
  "Run is CLOSED: write boundary handover + TASK.md, then node <bundle>/scripts/archive-run.mjs";
const NEXT_NOT_ACTIVE =
  "Run is not ACTIVE: finish Phase 0, then set Status: ACTIVE after human approval";
const NEXT_RECONSTRUCT =
  "Reconstruct .swarm/CHECKPOINT.md from inbox.md and git diff before continuing";
const NEXT_RERUN_REVIEWS = "Re-run Phase 2.5 reviews: fingerprint changed";

const specPassVerdict = (fp) =>
  `# Review: spec\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- \`npm test\` -> exit 0\nReviewed-Diff: ${fp}\n`;
const qualityPassVerdict = (fp) =>
  `# Review: quality\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- \`git diff --stat\` -> exit 0\nReviewed-Diff: ${fp}\n`;

function tempRepo(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-resume-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

function gitTempRepo(t, files = {}) {
  const root = tempRepo(t, { ".gitignore": ".swarm/\n", ...files });
  spawnSync("git", ["init", "-q"], { cwd: root, windowsHide: true });
  spawnSync("git", ["add", "."], { cwd: root, windowsHide: true });
  spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@local", "commit", "-q", "-m", "seed"], {
    cwd: root,
    windowsHide: true
  });
  const baseSha = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true
  }).stdout.trim();
  return { root, baseSha };
}

function makeStream() {
  return {
    chunks: [],
    write(s) {
      this.chunks.push(String(s));
    },
    text() {
      return this.chunks.join("");
    }
  };
}

function makeCheckpoint({
  runState = "RUNNING",
  phase = "1B",
  taskId = "2026-12-18-x",
  planId = "01-a",
  nextAction = "do the thing"
} = {}) {
  return [
    "# Checkpoint",
    `- **Run-State:** \`${runState}\``,
    `- **Current Phase:** \`${phase}\``,
    `- **Task-Id:** \`${taskId}\``,
    `- **Plan-Id:** \`${planId}\``,
    "## Completed Lanes",
    "- state — committed",
    "## Pending Lanes",
    "- resume — in progress",
    "## Blockers / Decisions",
    "- None",
    "## Next Exact Action",
    nextAction,
    ""
  ].join("\n");
}

function snapshotTree(dir) {
  const out = new Map();
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const hash = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
        out.set(rel, hash);
      }
    }
  };
  walk(dir);
  return new Map([...out.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

test("TC-06: resume states (a) no run, (b) closed, and (c) draft return exact exit codes and nextAction", (t) => {
  const cases = [
    ["(a) no SHARED_MEMORY", {}, 2, NEXT_NO_RUN],
    [
      "(b) CLOSED",
      {
        ".swarm/SHARED_MEMORY.md":
          "# x\n- **Status:** `CLOSED`\n- **Source Plan:** `docs/tasks/2026-12-18-x/plans/01-a.md`\n"
      },
      0,
      NEXT_CLOSED
    ],
    [
      "(c) DRAFT",
      {
        ".swarm/SHARED_MEMORY.md":
          "# x\n- **Status:** `DRAFT`\n- **Source Plan:** `docs/tasks/2026-12-18-x/plans/01-a.md`\n"
      },
      0,
      NEXT_NOT_ACTIVE
    ]
  ];

  for (const [label, files, expectedCode, expectedNext] of cases) {
    const root = tempRepo(t, files);
    const res = buildResume(root);
    assert.deepEqual(Object.keys(res), RESUME_KEYS, label);
    assert.equal(res.active, false, label);
    assert.equal(res.paused, false, label);
    assert.equal(res.runState, null, label);
    assert.equal(res.phase, null, label);
    assert.equal(res.taskId, null, label);
    assert.equal(res.planId, null, label);
    assert.deepEqual(res.driftWarnings, [], label);
    assert.equal(res.nextAction, expectedNext, label);

    const jsonOut = makeStream();
    const jsonErr = makeStream();
    assert.equal(runCli(["--repo", root, "--json"], { stdout: jsonOut, stderr: jsonErr }), expectedCode, label);
    assert.equal(jsonErr.text(), "", label);
    const parsed = JSON.parse(jsonOut.text());
    assert.deepEqual(Object.keys(parsed), RESUME_KEYS, label);
    assert.equal(parsed.nextAction, expectedNext, label);

    const humanOut = makeStream();
    const humanErr = makeStream();
    assert.equal(runCli(["--repo", root], { stdout: humanOut, stderr: humanErr }), expectedCode, label);
    assert.equal(humanErr.text(), "", label);
  }
});

test("TC-07: resume active fresh returns 11 exact keys, fresh reviews, and labelled human output", (t) => {
  const { root, baseSha } = gitTempRepo(t, {
    "src/app.js": "export const app = 1;\n",
    ".swarm/SHARED_MEMORY.md": "",
    ".swarm/roles.json": JSON.stringify({ roles: { "code-agent": { owns: ["src/**"] } } }),
    ".swarm/CHECKPOINT.md": makeCheckpoint()
  });
  fs.writeFileSync(
    path.join(root, ".swarm/SHARED_MEMORY.md"),
    `# x\n- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/tasks/2026-12-18-x/plans/01-a.md\`\n- **Base Commit:** \`${baseSha}\`\n`
  );

  const fp = computeReviewFingerprint(root);
  assert.equal(fp.ok, true);
  fs.mkdirSync(path.join(root, ".swarm/reviews"), { recursive: true });
  fs.writeFileSync(path.join(root, ".swarm/reviews/spec.md"), specPassVerdict(fp.fingerprint));
  fs.writeFileSync(path.join(root, ".swarm/reviews/quality.md"), qualityPassVerdict(fp.fingerprint));

  const res = buildResume(root);
  assert.deepEqual(Object.keys(res), RESUME_KEYS);
  assert.equal(res.active, true);
  assert.equal(res.paused, false);
  assert.equal(res.runState, "RUNNING");
  assert.equal(res.phase, "1B");
  assert.equal(res.taskId, "2026-12-18-x");
  assert.equal(res.planId, "01-a");
  assert.equal(res.sourcePlan, "docs/tasks/2026-12-18-x/plans/01-a.md");
  assert.equal(res.baseCommit, baseSha);
  assert.equal(res.reviews.spec, "FRESH");
  assert.equal(res.reviews.quality, "FRESH");
  assert.equal(res.reviews.ui, "MISSING");
  assert.deepEqual(res.driftWarnings, []);
  assert.equal(res.nextAction, "do the thing");

  const jsonOut = makeStream();
  const jsonErr = makeStream();
  assert.equal(runCli(["--repo", root, "--json"], { stdout: jsonOut, stderr: jsonErr }), 0);
  assert.equal(jsonErr.text(), "");
  assert.deepEqual(Object.keys(JSON.parse(jsonOut.text())), RESUME_KEYS);

  const humanOut = makeStream();
  const humanErr = makeStream();
  assert.equal(runCli(["--repo", root], { stdout: humanOut, stderr: humanErr }), 0);
  assert.equal(humanErr.text(), "");
  const lines = humanOut.text().trimEnd().split(/\r?\n/);
  assert.ok(lines.length >= 8 && lines.length <= 14, `expected 8-14 lines, got ${lines.length}`);

  const prefixes = ["Run:", "Phase:", "Plan:", "Base:", "Reviews:", "Drift:", "Next:"];
  let cursor = -1;
  for (const prefix of prefixes) {
    const idx = lines.findIndex((line, i) => i > cursor && line.startsWith(prefix));
    assert.ok(idx > cursor, `missing or out-of-order line starting with ${prefix}`);
    cursor = idx;
  }
});

test("TC-08: resume reports Contract 3 drift warnings and nextAction precedence", (t) => {
  const setupActive = (subT, { baseCommit, checkpoint = makeCheckpoint(), extraFiles = {} } = {}) => {
    const { root, baseSha } = gitTempRepo(subT, {
      "src/app.js": "export const app = 1;\n",
      ".swarm/roles.json": JSON.stringify({ roles: { "code-agent": { owns: ["src/**"] } } }),
      ...extraFiles
    });
    const effectiveBase = baseCommit ?? baseSha;
    fs.writeFileSync(
      path.join(root, ".swarm/SHARED_MEMORY.md"),
      `# x\n- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/tasks/2026-12-18-x/plans/01-a.md\`\n- **Base Commit:** \`${effectiveBase}\`\n`
    );
    if (checkpoint !== null) {
      fs.writeFileSync(path.join(root, ".swarm/CHECKPOINT.md"), checkpoint);
    }
    return { root, baseSha };
  };

  {
    const { root } = setupActive(t, { checkpoint: null });
    const res = buildResume(root);
    assert.ok(res.driftWarnings.includes("CHECKPOINT.md missing while ACTIVE"));
    assert.equal(res.runState, null);
    assert.equal(res.phase, null);
    assert.equal(res.taskId, null);
    assert.equal(res.planId, null);
    assert.equal(res.nextAction, NEXT_RECONSTRUCT);
  }

  {
    const { root } = setupActive(t, { baseCommit: "deadbeef" });
    const res = buildResume(root);
    assert.ok(res.driftWarnings.includes("Base Commit unresolvable: deadbeef"));
  }

  {
    const { root } = setupActive(t, { checkpoint: makeCheckpoint({ planId: "02-b" }) });
    const res = buildResume(root);
    assert.ok(res.driftWarnings.includes("Plan-Id mismatch: checkpoint 02-b vs Source Plan 01-a"));
  }

  {
    const staleFp = `sha256:${"a".repeat(64)}`;
    const { root } = setupActive(t, {
      checkpoint: makeCheckpoint({ phase: "4" }),
      extraFiles: {
        ".swarm/reviews/spec.md": specPassVerdict(staleFp)
      }
    });
    const res = buildResume(root);
    assert.equal(res.reviews.spec, "STALE");
    const phaseWarning = res.driftWarnings.find((w) => w.startsWith("Phase 4 with non-FRESH required review:"));
    assert.ok(phaseWarning, "expected phase 4 non-FRESH warning");
    assert.match(phaseWarning, /^Phase 4 with non-FRESH required review: spec=STALE/);
    assert.equal(res.nextAction, NEXT_RERUN_REVIEWS);
  }

  {
    const { root } = setupActive(t, { checkpoint: makeCheckpoint({ runState: "PAUSED_HANDOFF" }) });
    const res = buildResume(root);
    assert.equal(res.paused, false);
    assert.ok(res.driftWarnings.includes("PAUSED_HANDOFF without valid .swarm/handovers/01-a-pause.md"));
  }

  {
    const untracked = {};
    for (let i = 1; i <= 7; i += 1) {
      untracked[`z${i}.txt`] = `${i}\n`;
    }
    const { root } = setupActive(t);
    for (const [rel, content] of Object.entries(untracked)) {
      fs.writeFileSync(path.join(root, rel), content);
    }
    const res = buildResume(root);
    assert.ok(
      res.driftWarnings.includes("Changes outside every lane: z1.txt, z2.txt, z3.txt, z4.txt, z5.txt (+2 more)")
    );
  }

  {
    const staleFp = `sha256:${"b".repeat(64)}`;
    const { root } = setupActive(t, {
      checkpoint: null,
      extraFiles: {
        ".swarm/reviews/spec.md": specPassVerdict(staleFp)
      }
    });
    const res = buildResume(root);
    assert.equal(res.reviews.spec, "STALE");
    assert.ok(res.driftWarnings.includes("CHECKPOINT.md missing while ACTIVE"));
    assert.equal(res.nextAction, NEXT_RECONSTRUCT);
  }
});

test("TC-09: resume is strictly read-only across .swarm files and hashes", (t) => {
  const { root, baseSha } = gitTempRepo(t, {
    "src/app.js": "export const app = 1;\n",
    ".swarm/roles.json": JSON.stringify({ roles: { "code-agent": { owns: ["src/**"] } } }),
    ".swarm/CHECKPOINT.md": makeCheckpoint()
  });
  fs.writeFileSync(
    path.join(root, ".swarm/SHARED_MEMORY.md"),
    `# x\n- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/tasks/2026-12-18-x/plans/01-a.md\`\n- **Base Commit:** \`${baseSha}\`\n`
  );
  const fp = computeReviewFingerprint(root);
  assert.equal(fp.ok, true);
  fs.mkdirSync(path.join(root, ".swarm/reviews"), { recursive: true });
  fs.writeFileSync(path.join(root, ".swarm/reviews/spec.md"), specPassVerdict(fp.fingerprint));
  fs.writeFileSync(path.join(root, ".swarm/reviews/quality.md"), qualityPassVerdict(fp.fingerprint));

  const swarmDir = path.join(root, ".swarm");
  const before = snapshotTree(swarmDir);

  buildResume(root);
  runCli(["--repo", root, "--json"], { stdout: makeStream(), stderr: makeStream() });
  runCli(["--repo", root], { stdout: makeStream(), stderr: makeStream() });

  const after = snapshotTree(swarmDir);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  assert.deepEqual([...after.entries()], [...before.entries()]);
});
