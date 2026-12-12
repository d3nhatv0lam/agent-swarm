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
  isCountedDiffPath,
  measureReviewDiff,
  parseNumstat,
  parseVerdict
} from "../scripts/lib/review.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repoRoot, "scripts", "check-close.mjs");

const VALID_SPEC_PASS = `# Review: spec
Verdict: PASS
Findings:
- None.
Reviewed-Diff: 1 file changed, 12 insertions(+)
`;

const VALID_QUALITY_PASS = `# Review: quality
Verdict: PASS
Findings:
- [Minor] src/app.mjs:10 — small naming nit
Reviewed-Diff: 43e0332
`;

const VALID_QUALITY_SKIPPED = `# Review: quality
Verdict: SKIPPED
Reason: 12 changed lines across 1 non-test/non-doc file (< 30 lines and <= 2 files)
Findings:
- None.
Reviewed-Diff: 1 file changed, 12 insertions(+)
`;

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

test("parseVerdict accepts valid PASS, FAIL, and quality SKIPPED verdicts (including Minor findings and multi-line diff)", () => {
  const sp = parseVerdict(VALID_SPEC_PASS, "spec");
  assert.equal(sp.valid, true);
  assert.equal(sp.kind, "spec");
  assert.equal(sp.verdict, "PASS");
  assert.deepEqual(sp.findings, []);
  assert.equal(sp.reviewedDiff, "1 file changed, 12 insertions(+)");

  const qp = parseVerdict(
    "# Review: quality\r\nVerdict: PASS\r\nReason: Clean diff.\r\nFindings:\r\n- [Minor] scripts/check-close.mjs:10-20 - nit on -1 exit\r\nReviewed-Diff:\r\n```text\r\n src/a.mjs | 4 ++++\r\n 1 file changed, 4 insertions(+)\r\n```\r\n",
    "quality"
  );
  assert.equal(qp.valid, true);
  assert.equal(qp.findings.length, 1);
  assert.equal(qp.findings[0].severity, "Minor");
  assert.equal(qp.findings[0].location, "scripts/check-close.mjs:10-20");
  assert.match(qp.reviewedDiff, /1 file changed/);

  const qs = parseVerdict(VALID_QUALITY_SKIPPED, "quality");
  assert.equal(qs.valid, true);
  assert.equal(qs.verdict, "SKIPPED");
  assert.match(qs.reason, /12 changed lines/);

  const qf = parseVerdict(
    "# Review: quality\nVerdict: FAIL\nReason: Missing null guard\nFindings:\n- [Important] src/a.mjs:12 — throws on null\nReviewed-Diff: deadbeef\n",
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

test("measureReviewDiff and checkClose enforce E6 skip thresholds (staged, unstaged, untracked, and custom swarm.config.json)", (t) => {
  assert.deepEqual(DEFAULT_REVIEW_THRESHOLDS, { qualityMinLines: 30, qualityMinFiles: 2 });

  const root = initGitRepo(t, {
    "src/a.mjs": "export const a = 1;\n",
    "src/b.mjs": "export const b = 1;\n",
    "tests/a.test.mjs": "test('a', () => {});\n",
    "README.md": "# Demo\n"
  });

  // Modify 2 code files with < 30 total changed lines, plus huge test & doc edits (ignored).
  const tenLines = Array.from({ length: 10 }, (_, i) => `export const x${i} = ${i};`).join("\n") + "\n";
  const bigTest = Array.from({ length: 100 }, (_, i) => `// test line ${i}`).join("\n") + "\n";
  writeFiles(root, {
    "src/a.mjs": tenLines,
    "src/b.mjs": tenLines,
    "tests/a.test.mjs": bigTest,
    "README.md": "# Demo\n" + bigTest,
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_SKIPPED
  });

  const smallDiff = measureReviewDiff(root);
  assert.equal(smallDiff.files, 2);
  assert.equal(smallDiff.lines, 22);
  assert.equal(smallDiff.qualityRequired, false);

  const okSkipped = checkClose(root);
  assert.equal(okSkipped.ok, true, okSkipped.reasons.join("; "));
  assert.equal(okSkipped.spec, "PASS");
  assert.equal(okSkipped.quality, "SKIPPED");
  assert.equal(okSkipped.qualityRequired, false);

  // Add a 3rd untracked non-test/non-doc file -> files = 3 (> 2) -> SKIPPED above threshold is blocked!
  writeFiles(root, { "src/c.mjs": "export const c = 3;\n" });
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

  // Exceeding qualityMinLines (>= 30 lines) blocks SKIPPED, while quality = PASS succeeds.
  const thirtyLines = Array.from({ length: 30 }, (_, i) => `export const z${i} = ${i};`).join("\n") + "\n";
  writeFiles(root, { "src/c.mjs": thirtyLines });
  const overLinesBlock = checkClose(root);
  assert.equal(overLinesBlock.ok, false);
  assert.equal(overLinesBlock.qualityRequired, true);
  assert.match(overLinesBlock.reasons.join("; "), /SKIPPED above threshold/);

  writeFiles(root, { ".swarm/reviews/quality.md": VALID_QUALITY_PASS });
  const passAbove = checkClose(root);
  assert.equal(passAbove.ok, true);
  assert.equal(passAbove.quality, "PASS");
});

test("checkClose blocks missing verdicts, FAIL verdicts, non-git SKIPPED fallback, and escaping/unready Source Plan; supports unborn HEAD", (t) => {
  // Non-git directory: PASS + PASS succeeds, PASS + SKIPPED fails closed.
  const nonGit = makeTempDir(t, {
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_SKIPPED
  });
  const nonGitSkip = checkClose(nonGit);
  assert.equal(nonGitSkip.ok, false);
  assert.equal(nonGitSkip.qualityRequired, true);
  assert.match(nonGitSkip.reasons.join("; "), /could not be verified via git/);

  writeFiles(nonGit, { ".swarm/reviews/quality.md": VALID_QUALITY_PASS });
  assert.equal(checkClose(nonGit).ok, true);

  // Missing verdict files & FAIL verdicts.
  const missingRepo = makeTempDir(t, {});
  const missingRes = checkClose(missingRepo);
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.spec, null);
  assert.equal(missingRes.quality, null);
  assert.equal(missingRes.reasons.length, 2);

  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": "# Review: spec\nVerdict: FAIL\nReason: Missing criterion 2\nFindings:\n- [Critical] src/a.mjs:1 — missing\nReviewed-Diff: 1234567\n",
    ".swarm/reviews/quality.md": VALID_QUALITY_PASS
  });
  const failRes = checkClose(missingRepo);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.spec, "FAIL");
  assert.match(failRes.reasons.join("; "), /\.swarm\/reviews\/spec\.md: verdict is FAIL/);

  // Direct checkClose coverage for quality: FAIL, malformed -> INVALID, and diffStats override without thresholds.
  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md":
      "# Review: quality\nVerdict: FAIL\nReason: Unhandled rejection\nFindings:\n- [Important] src/a.mjs:9 — missing catch\nReviewed-Diff: 1234567\n"
  });
  const qualFailRes = checkClose(missingRepo);
  assert.equal(qualFailRes.ok, false);
  assert.equal(qualFailRes.spec, "PASS");
  assert.equal(qualFailRes.quality, "FAIL");
  assert.match(qualFailRes.reasons.join("; "), /\.swarm\/reviews\/quality\.md: verdict is FAIL/);

  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": "# Review: spec\nVerdict: PASS\nFindings:\n- [Critical] src/a.mjs:1 — contradiction\nReviewed-Diff: 123\n",
    ".swarm/reviews/quality.md": "# Review: quality\nVerdict: UNKNOWN\nFindings:\n- None.\nReviewed-Diff: 123\n"
  });
  const invalidRes = checkClose(missingRepo);
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.spec, "INVALID");
  assert.equal(invalidRes.quality, "INVALID");

  writeFiles(missingRepo, {
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_SKIPPED
  });
  const customStatsRes = checkClose(missingRepo, { diffStats: { qualityRequired: true, lines: 42, files: 1 } });
  assert.equal(customStatsRes.ok, false);
  assert.equal(customStatsRes.quality, "SKIPPED");
  assert.match(customStatsRes.reasons.join("; "), /SKIPPED above threshold \(42 lines across 1/);

  // Directory junction (.swarm/reviews -> .swarm/artifacts/fake) and hardlinked verdict files are rejected.
  const linkRepo = makeTempDir(t, {
    ".swarm/artifacts/fake/spec.md": VALID_SPEC_PASS,
    ".swarm/artifacts/fake/quality.md": VALID_QUALITY_PASS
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

  const hardlinkRepo = makeTempDir(t, {
    ".swarm/artifacts/forged-spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_PASS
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

  const planRepo = makeTempDir(t, {
    "docs/plans/ready.md": READY_PLAN,
    "docs/plans/bad.md": "# Plan\n## Objective\nincomplete\n",
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_PASS,
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n- **Source Plan:** `../outside.md`\n"
  });
  assert.match(checkClose(planRepo).reasons.join("; "), /escapes the repository/);

  let hasJunction = false;
  try {
    fs.symlinkSync(outsideDir, path.join(planRepo, "docs", "escaped-dir"), "junction");
    hasJunction = true;
  } catch {}
  if (hasJunction) {
    writeFiles(planRepo, { ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n- **Source Plan:** `docs/escaped-dir/outside.md`\n" });
    assert.match(checkClose(planRepo).reasons.join("; "), /escapes the repository/);
  }

  writeFiles(planRepo, { ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n- **Source Plan:** `docs/plans/bad.md`\n" });
  assert.match(checkClose(planRepo).reasons.join("; "), /failed check-plan/);

  writeFiles(planRepo, { ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n- **Source Plan:** `docs/plans/ready.md`\n" });
  assert.equal(checkClose(planRepo).ok, true);

  // Unborn HEAD git repo: staged-then-edited and staged-then-deleted files must not double-count.
  const unborn = makeTempDir(t, {
    "src/only.mjs": "export const x = 1;\nexport const y = 2;\n",
    "src/temp.mjs": "export const gone = true;\n",
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_SKIPPED
  });
  git(unborn, ["init", "-q"]);
  git(unborn, ["add", "src/only.mjs", "src/temp.mjs"]);
  writeFiles(unborn, { "src/only.mjs": "export const x = 1;\nexport const y = 2;\nexport const z = 3;\n" });
  fs.rmSync(path.join(unborn, "src", "temp.mjs"));
  const unbornDiff = measureReviewDiff(unborn);
  assert.equal(unbornDiff.files, 1);
  assert.equal(unbornDiff.lines, 3);
  assert.equal(checkClose(unborn).ok, true);
});

test("check-close CLI exit codes (0 CLOSE_OK, 2 CLOSE_BLOCKED, 1 usage) and --json contract shape", (t) => {
  const root = initGitRepo(t, { "src/app.mjs": "export const ok = true;\n" });
  writeFiles(root, {
    "src/app.mjs": "export const ok = 2;\n",
    ".swarm/reviews/spec.md": VALID_SPEC_PASS,
    ".swarm/reviews/quality.md": VALID_QUALITY_SKIPPED
  });

  const okTxt = runCli(["--repo", root]);
  assert.equal(okTxt.status, 0, okTxt.stderr);
  assert.match(okTxt.stdout, /^CLOSE_OK /);

  const okJson = runCli(["--repo", root, "--json"]);
  assert.equal(okJson.status, 0);
  const parsed = JSON.parse(okJson.stdout);
  assert.deepEqual(Object.keys(parsed).sort(), ["ok", "quality", "qualityRequired", "reasons", "spec"]);
  assert.deepEqual(parsed, {
    ok: true,
    spec: "PASS",
    quality: "SKIPPED",
    qualityRequired: false,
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

  assert.equal(runCli(["--repo"]).status, 1);
  assert.equal(runCli(["--unknown"]).status, 1);
  assert.equal(runCli(["--repo", path.join(root, "nope")]).status, 1);
  assert.equal(runCli(["--repo", path.join(root, "src", "app.mjs")]).status, 1);
});
