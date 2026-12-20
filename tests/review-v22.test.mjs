import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkClose,
  computeReviewFingerprint,
  isUiReviewRequired,
  listChangedPaths,
  parsePlanAudit,
  parseVerdict,
  readReviewFile
} from "../scripts/lib/review.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repoRoot, "scripts", "check-close.mjs");
const SAMPLE_FP = `sha256:${"0123456789abcdef".repeat(4)}`;

const passVerdict = (kind, fp = SAMPLE_FP, extra = "") => `# Review: ${kind}
Verdict: PASS
Findings:
- None.
Evidence:
- \`node --test\` -> exit 0 (verified ${kind} checks)
${extra}Reviewed-Diff: ${fp}
`;

const skippedVerdict = (kind, fp = SAMPLE_FP, reason = "Not required for this change") => `# Review: ${kind}
Verdict: SKIPPED
Reason: ${reason}
Findings:
- None.
Reviewed-Diff: ${fp}
`;

const inconclusiveVerdict = (kind, fp = SAMPLE_FP, reason = "Headless browser unavailable", findings = "- None.") => `# Review: ${kind}
Verdict: INCONCLUSIVE
Reason: ${reason}
Findings:
${findings}
Reviewed-Diff: ${fp}
`;

const failVerdict = (kind, fp = SAMPLE_FP, reason = "Contract mismatch") => `# Review: ${kind}
Verdict: FAIL
Reason: ${reason}
Findings:
- [Important] src/app.mjs:1 — ${reason}
Reviewed-Diff: ${fp}
`;

function makeTempDir(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-rev22-"));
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

function setupActiveRepo(t, seedFiles = {}) {
  const root = initGitRepo(t, seedFiles);
  const baseSha = git(root, ["rev-parse", "HEAD"]).trim();
  writeFiles(root, {
    ".swarm/SHARED_MEMORY.md": `- **Status:** \`ACTIVE\`\n- **Base Commit:** \`${baseSha}\`\n`
  });
  return { root, baseSha };
}

function runCli(args) {
  return spawnSync(process.execPath, ["--throw-deprecation", cli, ...args], { encoding: "utf8", windowsHide: true });
}

test("TC-01: parseVerdict accepts # Review: ui with Evidence, rejects kind mismatch, and readReviewFile rejects unknown kind", (t) => {
  const ok = parseVerdict(passVerdict("ui"), "ui");
  assert.equal(ok.valid, true, ok.errors.join("; "));
  assert.equal(ok.kind, "ui");
  assert.equal(ok.verdict, "PASS");
  assert.equal(ok.reviewedDiff, SAMPLE_FP);
  assert.ok(Array.isArray(ok.evidence) && ok.evidence.length === 1);
  assert.match(ok.evidence[0], /node --test/);

  const inferred = parseVerdict(passVerdict("ui"));
  assert.equal(inferred.valid, true);
  assert.equal(inferred.kind, "ui");

  const mismatch = parseVerdict(passVerdict("ui"), "spec");
  assert.equal(mismatch.valid, false);
  assert.match(mismatch.errors.join("; "), /expected "# Review: spec"/);

  const root = makeTempDir(t, {
    ".swarm/reviews/ui.md": passVerdict("ui")
  });
  const readOk = readReviewFile(root, "ui");
  assert.equal(readOk.exists, true);
  assert.equal(readOk.rel, ".swarm/reviews/ui.md");
  assert.equal(readOk.parsed.valid, true);
  assert.equal(readOk.parsed.kind, "ui");

  assert.throws(() => readReviewFile(root, "plan"), TypeError);
  assert.throws(() => readReviewFile(root, "plan"), /Unknown review kind: plan/);
  assert.throws(() => readReviewFile(root, "other"), TypeError);
});

test("TC-02: Evidence is required for PASS on spec/quality/ui; optional on FAIL/SKIPPED; empty text returns evidence: []", () => {
  const emptyRes = parseVerdict("", "spec");
  assert.equal(emptyRes.valid, false);
  assert.deepEqual(emptyRes.evidence, []);

  for (const kind of ["spec", "quality", "ui"]) {
    const missingHeader = `# Review: ${kind}\nVerdict: PASS\nFindings:\n- None.\nReviewed-Diff: ${SAMPLE_FP}\n`;
    const emptyHeader = `# Review: ${kind}\nVerdict: PASS\nFindings:\n- None.\nEvidence:\nReviewed-Diff: ${SAMPLE_FP}\n`;
    const placeholder = `# Review: ${kind}\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- <placeholder>\nReviewed-Diff: ${SAMPLE_FP}\n`;
    const noneItem = `# Review: ${kind}\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- none\nReviewed-Diff: ${SAMPLE_FP}\n`;
    const naItem = `# Review: ${kind}\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- N/A\nReviewed-Diff: ${SAMPLE_FP}\n`;

    for (const [label, doc] of [
      ["missing header", missingHeader],
      ["empty header", emptyHeader],
      ["placeholder", placeholder],
      ["none", noneItem],
      ["N/A", naItem]
    ]) {
      const r = parseVerdict(doc, kind);
      assert.equal(r.valid, false, `${kind} PASS ${label}`);
      assert.ok(r.errors.includes("Evidence is required when Verdict is PASS"), `${kind} PASS ${label}: ${r.errors.join("; ")}`);
    }

    const failNoEv = parseVerdict(failVerdict(kind), kind);
    assert.equal(failNoEv.valid, true, `${kind} FAIL without Evidence: ${failNoEv.errors.join("; ")}`);
    assert.deepEqual(failNoEv.evidence, []);
  }

  for (const kind of ["quality", "ui"]) {
    const skipNoEv = parseVerdict(skippedVerdict(kind), kind);
    assert.equal(skipNoEv.valid, true, `${kind} SKIPPED without Evidence: ${skipNoEv.errors.join("; ")}`);
    assert.deepEqual(skipNoEv.evidence, []);
  }

  // Inline Evidence item and multiple bullets
  const multiEv = parseVerdict(
    `# Review: spec\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- \`npm test\` -> exit 0\n- artifact .swarm/artifacts/log.txt\nReviewed-Diff: ${SAMPLE_FP}\n`,
    "spec"
  );
  assert.equal(multiEv.valid, true);
  assert.equal(multiEv.evidence.length, 2);
});

test("TC-03: INCONCLUSIVE requires Reason, allows any findings, and blocks checkClose as INCONCLUSIVE/INVALID/STALE", (t) => {
  const validInc = parseVerdict(
    inconclusiveVerdict(
      "ui",
      SAMPLE_FP,
      "Playwright runtime not installed",
      "- [Critical] src/app.css:10 — unmeasured layout shift\n- [Important] src/app.css:20 — contrast unverified\n- [Minor] src/app.css:30 — nit"
    ),
    "ui"
  );
  assert.equal(validInc.valid, true, validInc.errors.join("; "));
  assert.equal(validInc.verdict, "INCONCLUSIVE");
  assert.equal(validInc.reason, "Playwright runtime not installed");
  assert.equal(validInc.findings.length, 3);

  for (const [label, reasonLine] of [
    ["missing Reason", ""],
    ["placeholder Reason", "Reason: <why>\n"],
    ["none Reason", "Reason: none\n"],
    ["N/A Reason", "Reason: N/A\n"]
  ]) {
    const bad = parseVerdict(
      `# Review: spec\nVerdict: INCONCLUSIVE\n${reasonLine}Findings:\n- None.\nReviewed-Diff: ${SAMPLE_FP}\n`,
      "spec"
    );
    assert.equal(bad.valid, false, label);
    assert.ok(bad.errors.includes("Reason is required when Verdict is INCONCLUSIVE"), `${label}: ${bad.errors.join("; ")}`);
  }

  // checkClose blocks INCONCLUSIVE for each of spec, quality, ui
  const { root } = setupActiveRepo(t, { "src/app.mjs": "export const v = 1;\n" });
  const fp = computeReviewFingerprint(root).fingerprint;
  const staleFp = `sha256:${"f".repeat(64)}`;

  for (const kind of ["spec", "quality", "ui"]) {
    writeFiles(root, {
      ".swarm/reviews/spec.md": kind === "spec" ? inconclusiveVerdict("spec", fp, "Missing spec fixture") : passVerdict("spec", fp),
      ".swarm/reviews/quality.md": kind === "quality" ? inconclusiveVerdict("quality", fp, "Missing lint log") : passVerdict("quality", fp),
      ".swarm/reviews/ui.md": kind === "ui" ? inconclusiveVerdict("ui", fp, "No browser") : passVerdict("ui", fp)
    });
    const res = checkClose(root, { changedPaths: { available: true, paths: ["src/app.mjs"] } });
    assert.equal(res.ok, false, `INCONCLUSIVE ${kind} must block`);
    assert.equal(res[kind], "INCONCLUSIVE");
    assert.match(res.reasons.join("; "), new RegExp(`\\.swarm/reviews/${kind}\\.md: verdict is INCONCLUSIVE`));
  }

  // Invalid INCONCLUSIVE file (no Reason) -> INVALID
  writeFiles(root, {
    ".swarm/reviews/spec.md": passVerdict("spec", fp),
    ".swarm/reviews/quality.md": passVerdict("quality", fp),
    ".swarm/reviews/ui.md": `# Review: ui\nVerdict: INCONCLUSIVE\nFindings:\n- None.\nReviewed-Diff: ${fp}\n`
  });
  const invRes = checkClose(root, { changedPaths: { available: true, paths: ["src/app.mjs"] } });
  assert.equal(invRes.ok, false);
  assert.equal(invRes.ui, "INVALID");

  // Valid but stale INCONCLUSIVE file -> STALE
  writeFiles(root, {
    ".swarm/reviews/ui.md": inconclusiveVerdict("ui", staleFp, "Old run")
  });
  const staleRes = checkClose(root, { changedPaths: { available: true, paths: ["src/app.mjs"] } });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.ui, "STALE");
});

test("TC-04: v2.1 parseVerdict error strings and parsePlanAudit format remain backward-compatible", () => {
  const cases = [
    ["missing header", `Verdict: PASS\nFindings:\n- None.\nEvidence:\n- ok\nReviewed-Diff: ${SAMPLE_FP}\n`, "spec", /missing "# Review: spec" header/],
    ["duplicate Verdict", `${passVerdict("spec")}Verdict: PASS\n`, "spec", /duplicate Verdict line/],
    ["duplicate Reason", `# Review: spec\nVerdict: FAIL\nReason: a\nReason: b\nFindings:\n- None.\nReviewed-Diff: ${SAMPLE_FP}\n`, "spec", /duplicate Reason line/],
    ["duplicate Reviewed-Diff", `${passVerdict("spec")}Reviewed-Diff: ${SAMPLE_FP}\n`, "spec", /duplicate Reviewed-Diff line/],
    ["malformed finding", `# Review: quality\nVerdict: FAIL\nReason: bad\nFindings:\n- bad bullet\nReviewed-Diff: ${SAMPLE_FP}\n`, "quality", /malformed finding line/],
    ["unexpected line", `# Review: spec\nstray text\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- ok\nReviewed-Diff: ${SAMPLE_FP}\n`, "spec", /unexpected line/],
    ["spec SKIPPED", skippedVerdict("spec"), "spec", /spec review cannot be SKIPPED/]
  ];

  for (const [label, doc, kind, re] of cases) {
    const r = parseVerdict(doc, kind);
    assert.equal(r.valid, false, label);
    assert.match(r.errors.join("; "), re, label);
  }

  // parsePlanAudit remains unchanged (no Evidence required, rejects INCONCLUSIVE & SKIPPED)
  const planPass = parsePlanAudit(`# Review: plan\nVerdict: PASS\nFindings:\n- None.\nReviewed-Plan: ${SAMPLE_FP}\n`);
  assert.equal(planPass.valid, true, planPass.errors.join("; "));
  assert.equal(planPass.verdict, "PASS");
  assert.equal(parsePlanAudit(`# Review: plan\nVerdict: INCONCLUSIVE\nReason: x\nReviewed-Plan: ${SAMPLE_FP}\n`).valid, false);
  assert.equal(parsePlanAudit(`# Review: plan\nVerdict: SKIPPED\nReason: x\nReviewed-Plan: ${SAMPLE_FP}\n`).valid, false);
});

test("TC-05: UI gate auto mode blocks missing/SKIPPED ui.md when UI paths change and loads swarm.config.json in lib and CLI", (t) => {
  const { root } = setupActiveRepo(t, {
    "src/app.css": "body { color: black; }\n",
    "scripts/x.mjs": "export const x = 1;\n"
  });
  writeFiles(root, {
    "src/app.css": "body { color: red; }\n",
    ".swarm/swarm.config.json": JSON.stringify({ uiGlobs: ["**/*.css"] })
  });
  const fp = computeReviewFingerprint(root).fingerprint;
  writeFiles(root, {
    ".swarm/reviews/spec.md": passVerdict("spec", fp),
    ".swarm/reviews/quality.md": skippedVerdict("quality", fp, "small diff")
  });

  // 1) Missing ui.md with changed CSS -> blocked (config auto-loaded from .swarm/swarm.config.json)
  const libMissing = checkClose(root);
  assert.equal(libMissing.ok, false);
  assert.equal(libMissing.uiRequired, true);
  assert.equal(libMissing.ui, null);
  assert.ok(libMissing.reasons.includes("missing verdict file: .swarm/reviews/ui.md"), libMissing.reasons.join("; "));

  const cliMissing = runCli(["--repo", root, "--json"]);
  assert.equal(cliMissing.status, 2);
  assert.deepEqual(JSON.parse(cliMissing.stdout), libMissing);

  // 2) SKIPPED ui.md when UI review is required -> blocked
  writeFiles(root, { ".swarm/reviews/ui.md": skippedVerdict("ui", fp, "skipped") });
  const skipBlocked = checkClose(root);
  assert.equal(skipBlocked.ok, false);
  assert.equal(skipBlocked.uiRequired, true);
  assert.equal(skipBlocked.ui, "SKIPPED");
  assert.ok(
    skipBlocked.reasons.includes(".swarm/reviews/ui.md: verdict is SKIPPED but UI review is required"),
    skipBlocked.reasons.join("; ")
  );

  // 3) Fresh PASS ui.md -> OK
  writeFiles(root, { ".swarm/reviews/ui.md": passVerdict("ui", fp) });
  const okPass = checkClose(root);
  assert.equal(okPass.ok, true, okPass.reasons.join("; "));
  assert.equal(okPass.ui, "PASS");
  assert.equal(okPass.uiRequired, true);

  // 4) Non-UI change only -> uiRequired: false, ui: null, close OK
  fs.rmSync(path.join(root, ".swarm", "reviews", "ui.md"));
  const nonUi = checkClose(root, { changedPaths: { available: true, paths: ["scripts/x.mjs"] } });
  assert.equal(nonUi.ok, true, nonUi.reasons.join("; "));
  assert.equal(nonUi.uiRequired, false);
  assert.equal(nonUi.ui, null);

  // 5) uiGlobs empty or non-array -> never required
  for (const uiGlobs of [[], "*.css", null, 123]) {
    assert.equal(
      isUiReviewRequired({ available: true, paths: ["src/app.css"] }, { uiGlobs }),
      false,
      `uiGlobs=${JSON.stringify(uiGlobs)}`
    );
  }
  assert.equal(
    checkClose(root, { config: { uiGlobs: [] }, changedPaths: { available: true, paths: ["src/app.css"] } }).uiRequired,
    false
  );
  assert.equal(
    checkClose(root, { config: { uiGlobs: "**/*.css" }, changedPaths: { available: true, paths: ["src/app.css"] } }).uiRequired,
    false
  );

  // 6) Malformed swarm.config.json behaves like no config (does not throw)
  writeFiles(root, { ".swarm/swarm.config.json": "{malformed" });
  const malformedCfgRes = checkClose(root);
  assert.equal(malformedCfgRes.ok, true, malformedCfgRes.reasons.join("; "));
  assert.equal(malformedCfgRes.uiRequired, false);
});

test("TC-06: UI gate opt-out requires boolean false and fails closed when changedPaths is unavailable", (t) => {
  const uiChanged = { available: true, paths: ["src/app.css"] };
  const unavailable = { available: false, paths: [] };

  assert.equal(
    isUiReviewRequired(uiChanged, { uiGlobs: ["**/*.css"], review: { requireUiReview: false } }),
    false
  );
  assert.equal(
    isUiReviewRequired(uiChanged, { uiGlobs: ["**/*.css"], review: { requireUiReview: "false" } }),
    true
  );
  assert.equal(
    isUiReviewRequired(unavailable, { uiGlobs: ["**/*.css"] }),
    true
  );
  assert.equal(
    isUiReviewRequired(unavailable, { uiGlobs: ["**/*.css"], review: { requireUiReview: false } }),
    false
  );
  assert.equal(isUiReviewRequired(unavailable, { uiGlobs: [] }), false);

  const { root } = setupActiveRepo(t, { "src/app.css": "a{}\n" });
  writeFiles(root, { "src/app.css": "a{color:red}\n" });
  const fp = computeReviewFingerprint(root).fingerprint;
  writeFiles(root, {
    ".swarm/reviews/spec.md": passVerdict("spec", fp),
    ".swarm/reviews/quality.md": skippedVerdict("quality", fp, "small diff")
  });

  const optOut = checkClose(root, {
    config: { uiGlobs: ["**/*.css"], review: { requireUiReview: false } },
    changedPaths: uiChanged
  });
  assert.equal(optOut.ok, true, optOut.reasons.join("; "));
  assert.equal(optOut.uiRequired, false);

  const stringFalse = checkClose(root, {
    config: { uiGlobs: ["**/*.css"], review: { requireUiReview: "false" } },
    changedPaths: uiChanged
  });
  assert.equal(stringFalse.ok, false);
  assert.equal(stringFalse.uiRequired, true);

  const failClosed = checkClose(root, {
    config: { uiGlobs: ["**/*.css"] },
    changedPaths: unavailable
  });
  assert.equal(failClosed.ok, false);
  assert.equal(failClosed.uiRequired, true);

  // listChangedPaths excludes .swarm/** and returns available: false on bad base
  writeFiles(root, { "src/b.css": "b{}\n", ".swarm/tmp.txt": "ignored\n" });
  const listed = listChangedPaths(root, { base: git(root, ["rev-parse", "HEAD"]).trim() });
  assert.equal(listed.available, true);
  assert.deepEqual(listed.paths, ["src/app.css", "src/b.css"]);
  assert.equal(listChangedPaths(root, { base: "deadbeefdeadbeef" }).available, false);
});

test("TC-07: optional ui.md truth table when uiRequired is false", (t) => {
  const { root } = setupActiveRepo(t, { "scripts/x.mjs": "export const x = 1;\n" });
  const fp = computeReviewFingerprint(root).fingerprint;
  const staleFp = `sha256:${"e".repeat(64)}`;
  const opts = { config: { uiGlobs: ["**/*.css"] }, changedPaths: { available: true, paths: ["scripts/x.mjs"] } };

  writeFiles(root, {
    ".swarm/reviews/spec.md": passVerdict("spec", fp),
    ".swarm/reviews/quality.md": skippedVerdict("quality", fp, "small diff")
  });

  // PASS and SKIPPED accepted
  writeFiles(root, { ".swarm/reviews/ui.md": passVerdict("ui", fp) });
  assert.equal(checkClose(root, opts).ok, true);
  assert.equal(checkClose(root, opts).ui, "PASS");

  writeFiles(root, { ".swarm/reviews/ui.md": skippedVerdict("ui", fp, "no UI changed") });
  assert.equal(checkClose(root, opts).ok, true);
  assert.equal(checkClose(root, opts).ui, "SKIPPED");

  // FAIL, INCONCLUSIVE, malformed INVALID, STALE all block
  for (const [label, content, expectedStatus] of [
    ["FAIL", failVerdict("ui", fp, "contrast bug"), "FAIL"],
    ["INCONCLUSIVE", inconclusiveVerdict("ui", fp, "unmeasurable"), "INCONCLUSIVE"],
    ["malformed", "# Review: ui\nVerdict: BOGUS\n", "INVALID"],
    ["STALE", passVerdict("ui", staleFp), "STALE"]
  ]) {
    writeFiles(root, { ".swarm/reviews/ui.md": content });
    const res = checkClose(root, opts);
    assert.equal(res.ok, false, `optional ui.md ${label} must block`);
    assert.equal(res.uiRequired, false);
    assert.equal(res.ui, expectedStatus, `optional ui.md ${label}`);
    assert.ok(res.reasons.length >= 1);
  }

  // Hardlink rejected as INVALID
  writeFiles(root, { ".swarm/artifacts/forged-ui.md": passVerdict("ui", fp) });
  fs.rmSync(path.join(root, ".swarm", "reviews", "ui.md"));
  let madeHardlink = false;
  try {
    fs.linkSync(path.join(root, ".swarm", "artifacts", "forged-ui.md"), path.join(root, ".swarm", "reviews", "ui.md"));
    madeHardlink = true;
  } catch {}
  if (madeHardlink) {
    const hlRes = checkClose(root, opts);
    assert.equal(hlRes.ok, false);
    assert.equal(hlRes.ui, "INVALID");
    fs.rmSync(path.join(root, ".swarm", "reviews", "ui.md"));
  }

  // Symlink rejected as INVALID
  let madeSymlink = false;
  try {
    fs.symlinkSync(path.join(root, ".swarm", "artifacts", "forged-ui.md"), path.join(root, ".swarm", "reviews", "ui.md"));
    madeSymlink = true;
  } catch {}
  if (madeSymlink) {
    const symRes = checkClose(root, opts);
    assert.equal(symRes.ok, false);
    assert.equal(symRes.ui, "INVALID");
  }
});

test("TC-08: check-close --json has exact 7 keys and human output prints ui: NOT_REQUIRED when absent and not required", (t) => {
  const { root } = setupActiveRepo(t, { "scripts/x.mjs": "export const x = 1;\n" });
  const fp = computeReviewFingerprint(root).fingerprint;
  writeFiles(root, {
    ".swarm/reviews/spec.md": passVerdict("spec", fp),
    ".swarm/reviews/quality.md": skippedVerdict("quality", fp, "small diff")
  });

  const jsonRes = runCli(["--repo", root, "--json"]);
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.deepEqual(Object.keys(parsed).sort(), ["ok", "quality", "qualityRequired", "reasons", "spec", "ui", "uiRequired"]);
  assert.equal(parsed.ui, null);
  assert.equal(parsed.uiRequired, false);

  const okTxt = runCli(["--repo", root]);
  assert.equal(okTxt.status, 0, okTxt.stderr);
  assert.match(okTxt.stdout, /^CLOSE_OK \(spec: PASS, quality: SKIPPED, qualityRequired: false, ui: NOT_REQUIRED, uiRequired: false\)/);

  fs.rmSync(path.join(root, ".swarm", "reviews", "spec.md"));
  const blockedTxt = runCli(["--repo", root]);
  assert.equal(blockedTxt.status, 2);
  assert.match(blockedTxt.stdout, /^CLOSE_BLOCKED \(spec: MISSING, quality: SKIPPED, qualityRequired: false, ui: NOT_REQUIRED, uiRequired: false\)/);
});

test("TC-16: listChangedPaths handles 2,000 untracked files returning 2,000 sorted POSIX paths", (t) => {
  const { root, baseSha } = setupActiveRepo(t, { "README.md": "# scale\n" });
  const dir = path.join(root, "bulk");
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 2000; i++) {
    fs.writeFileSync(path.join(dir, `f-${String(i).padStart(4, "0")}.txt`), "");
  }

  const res = listChangedPaths(root, { base: baseSha });
  assert.equal(res.available, true);
  assert.equal(res.paths.length, 2000);
  assert.equal(res.paths[0], "bulk/f-0000.txt");
  assert.equal(res.paths[1999], "bulk/f-1999.txt");
  for (let i = 1; i < res.paths.length; i++) {
    assert.ok(res.paths[i - 1] < res.paths[i], `paths not sorted at index ${i}`);
    assert.equal(res.paths[i].includes("\\"), false, "paths must be POSIX");
  }
});

test("TC-05b: listChangedPaths reports both sides of a rename so the UI gate sees a renamed UI file", (t) => {
  const { root, baseSha } = setupActiveRepo(t, { "src/Btn.tsx": "export const Btn = () => null;\n" });
  git(root, ["mv", "src/Btn.tsx", "src/Btn.ts"]);

  const changed = listChangedPaths(root, { base: baseSha });
  assert.equal(changed.available, true);
  assert.ok(changed.paths.includes("src/Btn.ts"), `expected src/Btn.ts in ${JSON.stringify(changed.paths)}`);
  assert.ok(changed.paths.includes("src/Btn.tsx"), `expected src/Btn.tsx in ${JSON.stringify(changed.paths)}`);
  assert.equal(isUiReviewRequired(changed, { uiGlobs: ["**/*.tsx"] }), true);
});
