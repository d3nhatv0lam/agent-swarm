import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_REVIEW_THRESHOLDS,
  checkClose,
  computeReviewFingerprint,
  isCountedDiffPath,
  measureReviewDiff,
  parseNumstat,
  parseVerdict,
  validatePlanFile
} from "../scripts/lib/review.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repoRoot, "scripts", "check-close.mjs");

const SAMPLE_FP = `sha256:${"0123456789abcdef".repeat(4)}`;

const specPassFor = (fp = SAMPLE_FP) => `# Review: spec
Verdict: PASS
Findings:
- None.
Evidence:
- \`node --test\` -> exit 0 (all criteria verified)
Reviewed-Diff: ${fp}
`;

const qualityPassFor = (fp = SAMPLE_FP) => `# Review: quality
Verdict: PASS
Findings:
- [Minor] src/app.mjs:10 — small naming nit
Evidence:
- \`git diff --stat\` -> exit 0 (reviewed all changed lines)
Reviewed-Diff: ${fp}
`;

const qualitySkippedFor = (fp = SAMPLE_FP) => `# Review: quality
Verdict: SKIPPED
Reason: 12 changed lines across 1 non-test/non-doc file (< 30 lines and <= 2 files)
Findings:
- None.
Reviewed-Diff: ${fp}
`;

const VALID_SPEC_PASS = specPassFor();
const VALID_QUALITY_PASS = qualityPassFor();
const VALID_QUALITY_SKIPPED = qualitySkippedFor();

const READY_PLAN = `# Plan: close-test

## Objective
Verify close gate.

## Acceptance Criteria
- [x] Reviews pass

## Scope / Lanes
- \`src/app.mjs\`

## Contracts
- \`checkClose(repoRoot)\`

## Test Matrix
- TC-01: close ok

## Out of Scope
Hooks.

## Open Questions
None.
`;

function makeTempDir(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeFiles(root, files);
  return root;
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

function initGitRepo(t, seedFiles = {}) {
  const root = makeTempDir(t, {
    ".gitignore": ".swarm/\n",
    ...seedFiles
  });
  git(root, ["init", "-q"]);
  git(root, ["add", "."]);
  git(root, ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "seed"]);
  return root;
}

function runCli(args) {
  return spawnSync(process.execPath, ["--throw-deprecation", cli, ...args], { encoding: "utf8", windowsHide: true });
}

test("parseVerdict accepts valid PASS, FAIL, and quality SKIPPED verdicts with sha256:<hex> Reviewed-Diff", () => {
  const sp = parseVerdict(VALID_SPEC_PASS, "spec");
  assert.equal(sp.valid, true);
  assert.equal(sp.kind, "spec");
  assert.equal(sp.verdict, "PASS");
  assert.deepEqual(sp.findings, []);
  assert.equal(sp.reviewedDiff, SAMPLE_FP);

  const upperFp = `SHA256:${"ABCDEF0123456789".repeat(4)}`;
  const qp = parseVerdict(
    `# Review: quality\r\nVerdict: PASS\r\nReason: Clean diff.\r\nFindings:\r\n- [Minor] scripts/check-close.mjs:10-20 - nit on -1 exit\r\nEvidence:\r\n- scripts/check-close.mjs:10-20 — checked exit code\r\nReviewed-Diff: \`${upperFp}\`\r\n`,
    "quality"
  );
  assert.equal(qp.valid, true);
  assert.equal(qp.findings.length, 1);
  assert.equal(qp.findings[0].severity, "Minor");
  assert.equal(qp.findings[0].location, "scripts/check-close.mjs:10-20");
  assert.equal(qp.reviewedDiff, upperFp.toLowerCase());

  const qs = parseVerdict(VALID_QUALITY_SKIPPED, "quality");
  assert.equal(qs.valid, true);
  assert.equal(qs.verdict, "SKIPPED");
  assert.match(qs.reason, /12 changed lines/);

  const qf = parseVerdict(
    `# Review: quality\nVerdict: FAIL\nReason: Missing null guard\nFindings:\n- [Important] src/a.mjs:12 — throws on null\nReviewed-Diff: ${SAMPLE_FP}\n`,
    "quality"
  );
  assert.equal(qf.valid, true);
  assert.equal(qf.verdict, "FAIL");
  assert.equal(qf.findings[0].severity, "Important");
});

test("parseVerdict rejects malformed headers, template placeholders, SKIPPED spec, missing Reason on SKIPPED/FAIL, and Critical/Important on PASS", () => {
  const cases = [
    ["empty", "", "spec", /empty/],
    [
      "template placeholders",
      "# Review: spec | quality\nVerdict: PASS | FAIL | SKIPPED\nReason: <one line>\nFindings:\n- [Critical|Important|Minor] <path:line> — <fact>\nReviewed-Diff: <HEAD sha>\n",
      "spec",
      /invalid review kind/
    ],
    ["mismatched review kind header", VALID_QUALITY_PASS, "spec", /expected "# Review: spec"/],
    [
      "duplicate Verdict line forgery",
      `${VALID_SPEC_PASS.replace("Verdict: PASS", "Verdict: FAIL\nReason: broken")}\nVerdict: PASS\n`,
      "spec",
      /duplicate Verdict/
    ],
    ["spec cannot be SKIPPED", VALID_QUALITY_SKIPPED.replace("# Review: quality", "# Review: spec"), "spec", /spec review cannot be SKIPPED/],
    [
      "SKIPPED without Reason",
      "# Review: quality\nVerdict: SKIPPED\nFindings:\n- None.\nReviewed-Diff: abc1234\n",
      "quality",
      /Reason is required when Verdict is SKIPPED/
    ],
    [
      "SKIPPED with placeholder/None Reason",
      "# Review: quality\nVerdict: SKIPPED\nReason: None\nFindings:\n- None.\nReviewed-Diff: abc1234\n",
      "quality",
      /Reason is required when Verdict is SKIPPED/
    ],
    [
      "FAIL without Reason",
      "# Review: spec\nVerdict: FAIL\nFindings:\n- [Critical] src/a.mjs:1 — missing feature\nReviewed-Diff: abc1234\n",
      "spec",
      /Reason is required when Verdict is FAIL/
    ],
    [
      "PASS with Important finding",
      "# Review: spec\nVerdict: PASS\nFindings:\n- [Important] src/a.mjs:1 — contract mismatch\nReviewed-Diff: abc1234\n",
      "spec",
      /cannot contain Critical or Important/
    ],
    [
      "fenced Critical finding smuggled inside Findings",
      "# Review: spec\nVerdict: PASS\nFindings:\n```\n- [Critical] src/a.mjs:1 — hidden bug\n```\nReviewed-Diff: abc1234\n",
      "spec",
      /cannot contain Critical or Important|malformed finding line/
    ],
    [
      "fenced duplicate Verdict line smuggled inside Reviewed-Diff",
      "# Review: spec\nVerdict: PASS\nFindings:\n- None.\nReviewed-Diff:\n```\n1 file changed\nVerdict: FAIL\n```\n",
      "spec",
      /duplicate Verdict/
    ],
    [
      "empty code fence under Reviewed-Diff",
      "# Review: spec\nVerdict: PASS\nFindings:\n- None.\nReviewed-Diff:\n```\n```\n",
      "spec",
      /missing Reviewed-Diff/
    ],
    [
      "malformed finding bullet",
      "# Review: quality\nVerdict: FAIL\nReason: broken\nFindings:\n- src/a.mjs:1 missing severity tag\nReviewed-Diff: abc1234\n",
      "quality",
      /malformed finding line/
    ],
    [
      "missing Reviewed-Diff",
      "# Review: spec\nVerdict: PASS\nFindings:\n- None.\n",
      "spec",
      /missing Reviewed-Diff/
    ],
    [
      "legacy non-sha256 Reviewed-Diff (HEAD or diffstat)",
      "# Review: spec\nVerdict: PASS\nFindings:\n- None.\nReviewed-Diff: 1 file changed, 12 insertions(+)\n",
      "spec",
      /invalid Reviewed-Diff format/
    ],
    [
      "short or non-hex sha256 Reviewed-Diff",
      `# Review: spec\nVerdict: PASS\nFindings:\n- None.\nReviewed-Diff: sha256:${"g".repeat(64)}\n`,
      "spec",
      /invalid Reviewed-Diff format/
    ],
    [
      "duplicate Reviewed-Diff lines",
      `${VALID_SPEC_PASS}Reviewed-Diff: ${SAMPLE_FP}\n`,
      "spec",
      /duplicate Reviewed-Diff/
    ]
  ];

  for (const [label, text, kind, pattern] of cases) {
    const r = parseVerdict(text, kind);
    assert.equal(r.valid, false, label);
    assert.match(r.errors.join("; "), pattern, label);
  }
});

test("isCountedDiffPath and parseNumstat exclude tests, docs, and .swarm across ecosystems while handling binary and renames", () => {
  for (const counted of [
    "src/app.mjs",
    "scripts/lib/review.mjs",
    "src/PilotScheduler/SlotChecker.cs",
    "src/Domain/Contest.cs",
    "src/main/java/Latest.java",
    "src/auth/Attest.kt",
    "public/index.html",
    "requirements.txt",
    "package.json"
  ]) {
    assert.equal(isCountedDiffPath(counted), true, counted);
  }

  for (const ignored of [
    "tests/review.test.mjs",
    "src/app.test.ts",
    "src/app.spec.js",
    "src/__tests__/helper.js",
    "tests/PilotScheduler.Tests/SlotCheckerTests.cs",
    "Order.Tests/OrderServiceTests.cs",
    "pkg/server_test.go",
    "app/test_auth.py",
    "src/test/java/AppTest.java",
    "README.md",
    "CHANGELOG.md",
    "AGENTS.md",
    "docs/diagram.svg",
    "spec/SWARM_SPEC.md",
    "LICENSE",
    ".swarm/SHARED_MEMORY.md",
    ".swarm/reviews/spec.md"
  ]) {
    assert.equal(isCountedDiffPath(ignored), false, ignored);
  }

  const textNumstat = [
    "14\t6\tsrc/engine.mjs",
    "-\t-\tpublic/favicon.ico",
    "120\t10\ttests/engine.test.mjs",
    "45\t0\tREADME.md",
    "5\t2\tsrc/{old.mjs => new.mjs}",
    "3\t1\tsrc/removed.mjs => docs/archived.md"
  ].join("\n");
  const parsedText = parseNumstat(textNumstat);
  assert.equal(parsedText.files, 4);
  assert.equal(parsedText.lines, 31);

  const nulNumstat = "10\t2\tsrc/a.mjs\0" + "4\t1\t\0src/old.mjs\0src/renamed.mjs\0" + "80\t0\ttests/a.test.mjs\0";
  const parsedNul = parseNumstat(nulNumstat, { zeroDelimited: true });
  assert.equal(parsedNul.files, 2);
  assert.equal(parsedNul.lines, 17);
});

test("measureReviewDiff and checkClose enforce E6 skip thresholds against Base Commit (not HEAD)", (t) => {
  assert.deepEqual(DEFAULT_REVIEW_THRESHOLDS, { qualityMinLines: 30, qualityMinFiles: 2 });

  const root = initGitRepo(t, {
    "src/a.mjs": "export const a = 1;\n",
    "src/b.mjs": "export const b = 1;\n",
    "tests/a.test.mjs": "test('a', () => {});\n",
    "README.md": "# Demo\n"
  });
  const baseSha = git(root, ["rev-parse", "HEAD"]).trim();

  const stampVerdicts = ({ quality = "SKIPPED" } = {}) => {
    const fp = computeReviewFingerprint(root).fingerprint;
    writeFiles(root, {
      ".swarm/reviews/spec.md": specPassFor(fp),
      ".swarm/reviews/quality.md": quality === "PASS" ? qualityPassFor(fp) : qualitySkippedFor(fp)
    });
  };

  // Modify 2 code files with < 30 total changed lines, plus huge test & doc edits (ignored for E6 threshold).
  const tenLines = Array.from({ length: 10 }, (_, i) => `export const x${i} = ${i};`).join("\n") + "\n";
  const bigTest = Array.from({ length: 100 }, (_, i) => `// test line ${i}`).join("\n") + "\n";
  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${baseSha}\`\n`,
    "src/a.mjs": tenLines,
    "src/b.mjs": tenLines,
    "tests/a.test.mjs": bigTest,
    "README.md": "# Demo\n" + bigTest
  });
  stampVerdicts({ quality: "SKIPPED" });

  const smallDiff = measureReviewDiff(root);
  assert.equal(smallDiff.files, 2);
  assert.equal(smallDiff.lines, 22);
  assert.equal(smallDiff.qualityRequired, false);

  const okSkipped = checkClose(root);
  assert.equal(okSkipped.ok, true, okSkipped.reasons.join("; "));
  assert.equal(okSkipped.spec, "PASS");
  assert.equal(okSkipped.quality, "SKIPPED");
  assert.equal(okSkipped.qualityRequired, false);

  // Add a 3rd untracked non-test/non-doc file -> files = 3 (> 2) -> even with fresh fingerprint, SKIPPED above threshold is blocked!
  writeFiles(root, { "src/c.mjs": "export const c = 3;\n" });
  stampVerdicts({ quality: "SKIPPED" });
  const threeFilesBlock = checkClose(root);
  assert.equal(threeFilesBlock.ok, false);
  assert.equal(threeFilesBlock.qualityRequired, true);
  assert.equal(threeFilesBlock.quality, "SKIPPED");
  assert.match(threeFilesBlock.reasons.join("; "), /SKIPPED above threshold/);

  // Raising review.qualityMinFiles in .swarm/swarm.config.json allows SKIPPED again.
  writeFiles(root, {
    ".swarm/swarm.config.json": JSON.stringify({ review: { qualityMinLines: 30, qualityMinFiles: 3 } })
  });
  assert.equal(checkClose(root).ok, true);

  // Exceeding qualityMinLines (>= 30 lines) AND committing so HEAD has 0 unstaged diff STILL blocks SKIPPED (threshold vs Base Commit!).
  const thirtyLines = Array.from({ length: 30 }, (_, i) => `export const z${i} = ${i};`).join("\n") + "\n";
  writeFiles(root, { "src/c.mjs": thirtyLines });
  git(root, ["add", "."]);
  git(root, ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "commit above threshold"]);
  assert.equal(git(root, ["diff", "HEAD"]).trim(), "", "working tree vs HEAD is empty after commit");
  stampVerdicts({ quality: "SKIPPED" });

  const overLinesBlock = checkClose(root);
  assert.equal(overLinesBlock.ok, false);
  assert.equal(overLinesBlock.qualityRequired, true);
  assert.match(overLinesBlock.reasons.join("; "), /SKIPPED above threshold/);

  stampVerdicts({ quality: "PASS" });
  const passAbove = checkClose(root);
  assert.equal(passAbove.ok, true, passAbove.reasons.join("; "));
  assert.equal(passAbove.quality, "PASS");
});

test("checkClose blocks missing Base Commit, missing/FAIL verdicts, junctions/hardlinks, and escaping/unready Source Plan; supports unborn HEAD in measureReviewDiff", (t) => {
  // Non-git directory fails closed even with PASS + PASS because Base Commit cannot be verified.
  const nonGit = makeTempDir(t, {
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_PASS
  });
  const nonGitRes = checkClose(nonGit);
  assert.equal(nonGitRes.ok, false);
  assert.equal(nonGitRes.qualityRequired, true);
  assert.match(nonGitRes.reasons.join("; "), /Base Commit/);

  // Missing verdict files & FAIL verdicts in a git repo with valid Base Commit.
  const missingRepo = initGitRepo(t, { "src/a.mjs": "export const a = 1;\n" });
  const mBase = git(missingRepo, ["rev-parse", "HEAD"]).trim();
  writeFiles(missingRepo, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${mBase}\`\n`
  });
  const mFp = computeReviewFingerprint(missingRepo).fingerprint;

  const missingRes = checkClose(missingRepo);
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.spec, null);
  assert.equal(missingRes.quality, null);
  assert.equal(missingRes.reasons.length, 2);

  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": `# Review: spec\nVerdict: FAIL\nReason: Missing criterion 2\nFindings:\n- [Critical] src/a.mjs:1 — missing\nReviewed-Diff: ${mFp}\n`,
    ".swarm/reviews/quality.md": qualityPassFor(mFp)
  });
  const failRes = checkClose(missingRepo);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.spec, "FAIL");
  assert.match(failRes.reasons.join("; "), /\.swarm\/reviews\/spec\.md: verdict is FAIL/);

  // Direct checkClose coverage for quality: FAIL, malformed -> INVALID, and diffStats override without thresholds.
  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": specPassFor(mFp),
    ".swarm/reviews/quality.md": `# Review: quality\nVerdict: FAIL\nReason: Unhandled rejection\nFindings:\n- [Important] src/a.mjs:9 — missing catch\nReviewed-Diff: ${mFp}\n`
  });
  const qualFailRes = checkClose(missingRepo);
  assert.equal(qualFailRes.ok, false);
  assert.equal(qualFailRes.spec, "PASS");
  assert.equal(qualFailRes.quality, "FAIL");
  assert.match(qualFailRes.reasons.join("; "), /\.swarm\/reviews\/quality\.md: verdict is FAIL/);

  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": `# Review: spec\nVerdict: PASS\nFindings:\n- [Critical] src/a.mjs:1 — contradiction\nReviewed-Diff: ${mFp}\n`,
    ".swarm/reviews/quality.md": `# Review: quality\nVerdict: UNKNOWN\nFindings:\n- None.\nReviewed-Diff: ${mFp}\n`
  });
  const invalidRes = checkClose(missingRepo);
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.spec, "INVALID");
  assert.equal(invalidRes.quality, "INVALID");

  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": specPassFor(mFp),
    ".swarm/reviews/quality.md": qualitySkippedFor(mFp)
  });
  const customStatsRes = checkClose(missingRepo, { diffStats: { qualityRequired: true, lines: 42, files: 1 } });
  assert.equal(customStatsRes.ok, false);
  assert.equal(customStatsRes.quality, "SKIPPED");
  assert.match(customStatsRes.reasons.join("; "), /SKIPPED above threshold \(42 lines across 1/);

  // Directory junction (.swarm/reviews -> .swarm/artifacts/fake) and hardlinked verdict files are rejected.
  const linkRepo = initGitRepo(t, { "src/a.mjs": "export const a = 1;\n" });
  const lBase = git(linkRepo, ["rev-parse", "HEAD"]).trim();
  writeFiles(linkRepo, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${lBase}\`\n`
  });
  const lFp = computeReviewFingerprint(linkRepo).fingerprint;
  writeFiles(linkRepo, {
    ".swarm/artifacts/fake/spec.md": specPassFor(lFp),
    ".swarm/artifacts/fake/quality.md": qualityPassFor(lFp)
  });
  let createdReviewsJunction = false;
  try {
    fs.symlinkSync(
      path.join(linkRepo, ".swarm", "artifacts", "fake"),
      path.join(linkRepo, ".swarm", "reviews"),
      "junction"
    );
    createdReviewsJunction = true;
  } catch {}
  if (createdReviewsJunction) {
    const juncRes = checkClose(linkRepo);
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.spec, "INVALID");
    assert.match(juncRes.reasons.join("; "), /symlinks\/junctions are not allowed|outside \.swarm\/reviews/);
  }

  const hardlinkRepo = initGitRepo(t, { "src/a.mjs": "export const a = 1;\n" });
  const hBase = git(hardlinkRepo, ["rev-parse", "HEAD"]).trim();
  writeFiles(hardlinkRepo, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${hBase}\`\n`
  });
  const hFp = computeReviewFingerprint(hardlinkRepo).fingerprint;
  writeFiles(hardlinkRepo, {
    ".swarm/artifacts/forged-spec.md": specPassFor(hFp),
    ".swarm/reviews/quality.md": qualityPassFor(hFp)
  });
  let createdHardlink = false;
  try {
    fs.linkSync(
      path.join(hardlinkRepo, ".swarm", "artifacts", "forged-spec.md"),
      path.join(hardlinkRepo, ".swarm", "reviews", "spec.md")
    );
    createdHardlink = true;
  } catch {}
  if (createdHardlink) {
    const hlRes = checkClose(hardlinkRepo);
    assert.equal(hlRes.ok, false);
    assert.equal(hlRes.spec, "INVALID");
    assert.match(hlRes.reasons.join("; "), /hardlink/);
  }

  // Source Plan link validation (escaping repo, junction escape, unready plan, ready plan).
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-close-out-"));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outsideDir, "outside.md"), READY_PLAN);

  const planRepo = initGitRepo(t, {
    "docs/plans/ready.md": READY_PLAN,
    "docs/plans/bad.md": "# Plan\n## Objective\nincomplete\n"
  });
  const pBase = git(planRepo, ["rev-parse", "HEAD"]).trim();
  writeFiles(planRepo, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`../outside.md\`\n- **Base Commit:** \`${pBase}\`\n`
  });
  const pFp = computeReviewFingerprint(planRepo).fingerprint;
  writeFiles(planRepo, {
    ".swarm/reviews/spec.md": specPassFor(pFp),
    ".swarm/reviews/quality.md": qualityPassFor(pFp)
  });
  assert.match(checkClose(planRepo).reasons.join("; "), /escapes the repository/);

  let hasJunction = false;
  try {
    fs.symlinkSync(outsideDir, path.join(planRepo, "docs", "escaped-dir"), "junction");
    hasJunction = true;
  } catch {}
  if (hasJunction) {
    writeFiles(planRepo, {
      ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/escaped-dir/outside.md\`\n- **Base Commit:** \`${pBase}\`\n`
    });
    assert.match(checkClose(planRepo).reasons.join("; "), /escapes the repository/);
    fs.rmSync(path.join(planRepo, "docs", "escaped-dir"), { recursive: true, force: true });
  }

  writeFiles(planRepo, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/bad.md\`\n- **Base Commit:** \`${pBase}\`\n`
  });
  assert.match(checkClose(planRepo).reasons.join("; "), /failed check-plan/);

  writeFiles(planRepo, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${pBase}\`\n`
  });
  const cleanPlanFp = computeReviewFingerprint(planRepo).fingerprint;
  writeFiles(planRepo, {
    ".swarm/reviews/spec.md": specPassFor(cleanPlanFp),
    ".swarm/reviews/quality.md": qualityPassFor(cleanPlanFp)
  });
  const readyPlanClose = checkClose(planRepo);
  assert.equal(readyPlanClose.ok, true, readyPlanClose.reasons.join("; "));

  // Unborn HEAD git repo: staged-then-edited and staged-then-deleted files do not double-count in measureReviewDiff, while checkClose blocks without Base Commit.
  const unborn = makeTempDir(t, {
    "src/only.mjs": "export const x = 1;\nexport const y = 2;\n",
    "src/temp.mjs": "export const gone = true;\n"
  });
  git(unborn, ["init", "-q"]);
  git(unborn, ["add", "src/only.mjs", "src/temp.mjs"]);
  writeFiles(unborn, { "src/only.mjs": "export const x = 1;\nexport const y = 2;\nexport const z = 3;\n" });
  fs.rmSync(path.join(unborn, "src", "temp.mjs"));
  const unbornDiff = measureReviewDiff(unborn);
  assert.equal(unbornDiff.files, 1);
  assert.equal(unbornDiff.lines, 3);
  assert.equal(checkClose(unborn).ok, false);
});

test("check-close CLI exit codes (0 CLOSE_OK, 2 CLOSE_BLOCKED, 1 usage), --fingerprint, and --json contract shape", (t) => {
  const root = initGitRepo(t, { "src/app.mjs": "export const ok = true;\n" });
  const baseSha = git(root, ["rev-parse", "HEAD"]).trim();
  writeFiles(root, {
    "src/app.mjs": "export const ok = 2;\n",
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${baseSha}\`\n`
  });

  const fpOut = runCli(["--repo", root, "--fingerprint"]);
  assert.equal(fpOut.status, 0, fpOut.stderr);
  assert.match(fpOut.stdout, /^sha256:[0-9a-f]{64}\n$/);
  const fp = fpOut.stdout.trim();

  const fpJson = runCli(["--repo", root, "--fingerprint", "--json"]);
  assert.equal(fpJson.status, 0);
  assert.equal(JSON.parse(fpJson.stdout).fingerprint, fp);

  writeFiles(root, {
    ".swarm/reviews/spec.md": specPassFor(fp),
    ".swarm/reviews/quality.md": qualitySkippedFor(fp)
  });

  const okTxt = runCli(["--repo", root]);
  assert.equal(okTxt.status, 0, okTxt.stderr);
  assert.match(okTxt.stdout, /^CLOSE_OK /);

  const okJson = runCli(["--repo", root, "--json"]);
  assert.equal(okJson.status, 0);
  const parsed = JSON.parse(okJson.stdout);
  assert.deepEqual(Object.keys(parsed).sort(), ["ok", "quality", "qualityRequired", "reasons", "spec", "ui", "uiRequired"]);
  assert.deepEqual(parsed, {
    ok: true,
    spec: "PASS",
    quality: "SKIPPED",
    qualityRequired: false,
    ui: null,
    uiRequired: false,
    reasons: []
  });

  fs.rmSync(path.join(root, ".swarm", "reviews", "spec.md"));
  const blockedTxt = runCli(["--repo", root]);
  assert.equal(blockedTxt.status, 2);
  assert.match(blockedTxt.stdout, /^CLOSE_BLOCKED /);
  assert.match(blockedTxt.stdout, /missing verdict file: \.swarm\/reviews\/spec\.md/);

  const blockedJson = JSON.parse(runCli(["--repo", root, "--json"]).stdout);
  assert.equal(blockedJson.ok, false);
  assert.equal(blockedJson.spec, null);

  fs.rmSync(path.join(root, ".swarm", "SHARED_MEMORY.md"));
  const noBaseFp = runCli(["--repo", root, "--fingerprint"]);
  assert.equal(noBaseFp.status, 2);
  assert.match(noBaseFp.stderr, /Base Commit/);

  assert.equal(runCli(["--repo"]).status, 1);
  assert.equal(runCli(["--unknown"]).status, 1);
  assert.equal(runCli(["--repo", path.join(root, "nope")]).status, 1);
  assert.equal(runCli(["--repo", path.join(root, "src", "app.mjs")]).status, 1);
});

test("repro (2.5 / E14): stale verdicts from a previous run + a new 200-line commit are rejected by check-close and CLOSED hook", async (t) => {
  const { normalize } = await import("../scripts/lib/normalize.mjs");
  const { evaluate } = await import("../scripts/lib/policy-core.mjs");
  const { loadState } = await import("../scripts/lib/state.mjs");

  const root = initGitRepo(t, {
    "src/app.mjs": "export const v = 1;\n",
    "docs/plans/ready.md": READY_PLAN
  });
  const baseSha = git(root, ["rev-parse", "HEAD"]).trim();
  const staleFp = `sha256:${"a".repeat(64)}`;

  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${baseSha}\`\n`,
    ".swarm/reviews/spec.md": `# Review: spec\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- \`npm test\` -> exit 0 (previous run)\nReviewed-Diff: ${staleFp}\n`,
    ".swarm/reviews/quality.md": `# Review: quality\nVerdict: SKIPPED\nReason: 4 changed lines in 1 file (< 30 lines and <= 2 files)\nFindings:\n- None.\nReviewed-Diff: ${staleFp}\n`,
    "src/big.mjs": `${Array.from({ length: 200 }, (_, i) => `export const line${i} = ${i};`).join("\n")}\n`
  });
  git(root, ["add", "src/big.mjs"]);
  git(root, ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "new 200-line commit"]);

  const closeRes = checkClose(root);
  assert.equal(closeRes.ok, false, "checkClose must reject stale verdicts + committed 200-line diff");
  assert.equal(closeRes.qualityRequired, true, "200-line commit since Base Commit must require quality review");
  assert.equal(runCli(["--repo", root]).status, 2, "check-close CLI must exit 2 CLOSE_BLOCKED");

  const closeCtx = normalize("agy", {
    cwd: root,
    workspacePaths: [root],
    conversationId: "orch-1",
    toolCall: {
      name: "write_file",
      args: {
        Path: ".swarm/SHARED_MEMORY.md",
        Content: `- **Status:** \`CLOSED\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${baseSha}\`\n`
      }
    }
  });
  const hookRes = evaluate(closeCtx, loadState(root, { env: {}, bundleRoot: repoRoot }));
  assert.equal(hookRes.verdict, "deny", "CLOSED hook must reject stale verdicts + committed 200-line diff");
});

test("verdict freshness (2.5 / E14): edited-after-review (tracked, untracked, docs), run-2 new Base Commit, EOL normalisation, and .swarm state invariance", (t) => {
  // Use a repo WITHOUT .swarm in .gitignore to prove .swarm state edits never perturb the fingerprint!
  const root = makeTempDir(t, {
    "src/app.mjs": "export const v = 1;\n",
    "README.md": "# App\n",
    "docs/plans/ready.md": READY_PLAN
  });
  git(root, ["init", "-q"]);
  git(root, ["add", "."]);
  git(root, ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "run1 base"]);
  const run1Base = git(root, ["rev-parse", "HEAD"]).trim();
  const shortRun1Base = git(root, ["rev-parse", "--short", "HEAD"]).trim();

  // Short Base Commit SHA resolves to the exact same canonical fingerprint as full 40-char SHA.
  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${shortRun1Base}\`\n`,
    "src/app.mjs": "export const v = 2;\n",
    "src/new-helper.mjs": "export const h = 1;\r\nexport const h2 = 2;\r\n"
  });
  const fpCrlf = computeReviewFingerprint(root).fingerprint;

  // EOL normalisation on untracked files: CRLF and LF produce identical fingerprints; .swarm writes do NOT alter fingerprint.
  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${run1Base}\`\n| Ledger | Updated |\n`,
    ".swarm/inbox.md": "[done] code-agent finished\n",
    "src/new-helper.mjs": "export const h = 1;\nexport const h2 = 2;\n"
  });
  const fpLf = computeReviewFingerprint(root).fingerprint;
  assert.equal(fpLf, fpCrlf, "untracked CRLF/LF normalisation and .swarm state edits must keep identical fingerprint");

  // Matching fingerprint passes checkClose.
  writeFiles(root, {
    ".swarm/reviews/spec.md": specPassFor(fpLf),
    ".swarm/reviews/quality.md": qualitySkippedFor(fpLf)
  });
  assert.equal(checkClose(root).ok, true);

  // 1) Edited-after-review on tracked source file -> rejected as STALE.
  writeFiles(root, { "src/app.mjs": "export const v = 999;\n" });
  const afterTrackedEdit = checkClose(root);
  assert.equal(afterTrackedEdit.ok, false);
  assert.equal(afterTrackedEdit.spec, "STALE");
  assert.equal(afterTrackedEdit.quality, "STALE");
  assert.match(afterTrackedEdit.reasons.join("; "), /does not match current diff fingerprint/);

  // Restore tracked file -> passes again.
  writeFiles(root, { "src/app.mjs": "export const v = 2;\n" });
  assert.equal(checkClose(root).ok, true);

  // 2) Edited-after-review via new untracked file -> rejected as STALE.
  writeFiles(root, { "src/sneak.mjs": "export const backdoor = true;\n" });
  assert.equal(checkClose(root).ok, false);
  fs.rmSync(path.join(root, "src", "sneak.mjs"));
  assert.equal(checkClose(root).ok, true);

  // 3) Edited-after-review on docs (README.md) -> rejected as STALE (E14: docs-agent runs before reviews so fingerprint covers docs).
  writeFiles(root, { "README.md": "# App\nTampered after review.\n" });
  const afterDocEdit = checkClose(root);
  assert.equal(afterDocEdit.ok, false);
  assert.equal(afterDocEdit.spec, "STALE");
  writeFiles(root, { "README.md": "# App\n" });
  assert.equal(checkClose(root).ok, true);

  // 4) Staged-in-index backdoor (`git add`) while restoring working tree back to reviewed bytes -> rejected via `git diff --cached`!
  writeFiles(root, { "src/app.mjs": "export const v = 2;\nexport const stagedBackdoor = true;\n" });
  git(root, ["add", "src/app.mjs"]);
  writeFiles(root, { "src/app.mjs": "export const v = 2;\n" });
  const afterStagedOnly = checkClose(root);
  assert.equal(afterStagedOnly.ok, false, "unreviewed staged index changes must invalidate fingerprint");
  assert.equal(afterStagedOnly.spec, "STALE");
  git(root, ["reset", "-q", "HEAD", "--", "src/app.mjs"]);
  assert.equal(checkClose(root).ok, true);

  // 5) `..` range / `--output=...` injection in Base Commit (SHARED_MEMORY.md or measureReviewDiff({ base })) fails closed without writing files!
  const pwnFile = path.join(root, "pwn..out");
  const flagInjection = `--output=${pwnFile}`;
  const injectDirect = measureReviewDiff(root, { base: flagInjection });
  assert.equal(injectDirect.available, false);
  assert.equal(injectDirect.qualityRequired, true);
  assert.equal(fs.existsSync(pwnFile), false, "measureReviewDiff must never pass --output= flag to git diff");

  const rangeDirect = measureReviewDiff(root, { base: "HEAD..HEAD" });
  assert.equal(rangeDirect.available, false);
  assert.equal(rangeDirect.qualityRequired, true);

  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${flagInjection}\`\n`
  });
  const injectMem = measureReviewDiff(root);
  assert.equal(injectMem.available, false);
  assert.equal(injectMem.qualityRequired, true);
  assert.equal(fs.existsSync(pwnFile), false);

  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`HEAD..HEAD\`\n`
  });
  const rangeMem = measureReviewDiff(root);
  assert.equal(rangeMem.available, false);
  assert.equal(rangeMem.qualityRequired, true);

  // 6) Run 1 commits and closes; Run 2 starts with new Base Commit -> leftover Run 1 verdicts are rejected even before any Run 2 edits!
  git(root, ["add", "src/app.mjs", "src/new-helper.mjs"]);
  git(root, ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "run1 done"]);
  const run2Base = git(root, ["rev-parse", "HEAD"]).trim();
  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ready.md\`\n- **Base Commit:** \`${run2Base}\`\n`
  });
  const staleInRun2 = checkClose(root);
  assert.equal(staleInRun2.ok, false);
  assert.equal(staleInRun2.spec, "STALE");
  assert.equal(staleInRun2.quality, "STALE");
});

test("TC-02: validatePlanFile, checkClose, and activation reject lane conflicts in linked Source Plan", async (t) => {
  const { normalize } = await import("../scripts/lib/normalize.mjs");
  const { evaluate } = await import("../scripts/lib/policy-core.mjs");
  const { loadState } = await import("../scripts/lib/state.mjs");

  const badLanePlan = READY_PLAN.replace(
    /## Scope \/ Lanes[\s\S]*?## Contracts/,
    "## Scope / Lanes\n- `tests/app.test.mjs` — code-agent\n- `spec/SWARM_SPEC.md` — docs-agent\n\n## Contracts"
  );
  const goodLanePlan = READY_PLAN.replace(
    /## Scope \/ Lanes[\s\S]*?## Contracts/,
    "## Scope / Lanes\n- `src/app.mjs` — code-agent\n- `spec/SWARM_SPEC.md` — docs-agent (roles.json owns)\n\n## Contracts"
  );

  const root = initGitRepo(t, {
    "src/app.mjs": "export const a = 1;\n",
    "docs/plans/bad-lane.md": badLanePlan,
    "docs/plans/good-lane.md": goodLanePlan
  });
  const baseSha = git(root, ["rev-parse", "HEAD"]).trim();

  const directBad = validatePlanFile(root, "docs/plans/bad-lane.md");
  assert.equal(typeof directBad, "string");
  assert.match(directBad, /failed check-plan/);
  assert.match(directBad, /lane conflict:/);

  const directGood = validatePlanFile(root, "docs/plans/good-lane.md");
  assert.equal(directGood, null);

  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/bad-lane.md\`\n- **Base Commit:** \`${baseSha}\`\n`
  });
  const fp = computeReviewFingerprint(root).fingerprint;
  assert.match(fp, /^sha256:[0-9a-f]{64}$/);
  writeFiles(root, {
    ".swarm/reviews/spec.md": specPassFor(fp),
    ".swarm/reviews/quality.md": qualitySkippedFor(fp)
  });

  const closeBad = checkClose(root);
  assert.equal(closeBad.ok, false);
  assert.match(closeBad.reasons.join("; "), /failed check-plan.*lane conflict:/);
  assert.equal(runCli(["--repo", root]).status, 2);

  const activeDenyCtx = normalize("agy", {
    cwd: root,
    workspacePaths: [root],
    conversationId: "orch-1",
    toolCall: {
      name: "write_file",
      args: {
        Path: ".swarm/SHARED_MEMORY.md",
        Content: `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/bad-lane.md\`\n- **Base Commit:** \`${baseSha}\`\n`
      }
    }
  });
  const activeDeny = evaluate(activeDenyCtx, loadState(root, { env: {} }));
  assert.equal(activeDeny.verdict, "deny");
  assert.match(activeDeny.reason, /PLAN_NOT_READY.*lane conflict:/);

  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/good-lane.md\`\n- **Base Commit:** \`${baseSha}\`\n`
  });
  assert.equal(checkClose(root).ok, true);
  assert.equal(runCli(["--repo", root]).status, 0);
});
