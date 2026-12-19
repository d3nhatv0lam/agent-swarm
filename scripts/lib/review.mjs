/**
 * Two-stage review verdict parser, diff fingerprint computer, non-test/non-doc
 * diff threshold calculator, and swarm close readiness evaluator (v2.1, E5/E6/E8/E9/E14).
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "./agents.mjs";
import { matchesAny, relativeTo, toPosix } from "./glob.mjs";
import { analyzePlan, computePlanFingerprint, DEFAULT_SINGLE_AGENT, resolvePlanPath } from "./plan.mjs";
import { BASE_COMMIT_LINE, SOURCE_PLAN_LINE, extractBaseCommit, extractSourcePlan, resolveSwarmDir } from "./state.mjs";

const DEFAULT_AGENTS_DIR = fileURLToPath(new URL("../../agents", import.meta.url));

export const DEFAULT_REVIEW_THRESHOLDS = Object.freeze({
  qualityMinLines: 30,
  qualityMinFiles: 2
});

const VALID_VERDICTS = new Set(["PASS", "FAIL", "INCONCLUSIVE", "SKIPPED"]);
const VALID_KINDS = new Set(["spec", "quality", "ui"]);
const FINGERPRINT_RE = /^sha256:[0-9a-f]{64}$/i;
const COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i;
const DUP_BASE_COMMIT_RE = /^[ \t*-]*\**Base\s+Commit\**\s*:/gim;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const PLACEHOLDER_RE = /^<[^>]*>\.?$/;
const EMPTY_TOKEN_RE = /^(?:none|\(none\)|n\/a|-)\.?$/i;
const FINDING_RE = /^\[(Critical|Important|Minor)\]\s+(\S.*?)(?:\s*(?:—|–)\s*|\s+(?:--|-)\s+)(\S.*)$/i;
const DOC_EXT_RE = /\.(?:md|mdx|rst|adoc)$/i;
const DOC_BASE_RE = /^(?:LICENSE|LICENCE|NOTICE|AUTHORS|CONTRIBUTORS|COPYING|PATENTS)(?:\.[^/]+)?$/i;
const DELIMITED_TEST_FILE_RE = /(?:[._-](?:tests?|specs?)\.[^.]+|^tests?_[^/]+\.[^.]+|^conftest\.py$)$/i;
const CAMEL_TEST_CLASS_RE = /(?:^|[A-Za-z0-9])Tests?\.(?:cs|fs|java|kt|groovy|scala)$/;

function normalizeSeverity(raw) {
  const lower = raw.toLowerCase();
  if (lower === "critical") return "Critical";
  if (lower === "important") return "Important";
  return "Minor";
}

export function isTestPath(relPath) {
  const p = toPosix(relPath).replace(/^\/+|^\.\//, "");
  if (!p) return false;
  const parts = p.split("/");
  const base = parts[parts.length - 1];
  const dirs = parts.slice(0, -1);
  if (dirs.some((d) => /^(?:tests?|__tests__)$/i.test(d) || /\.(?:Tests?|Specs?)$/i.test(d))) {
    return true;
  }
  return DELIMITED_TEST_FILE_RE.test(base) || CAMEL_TEST_CLASS_RE.test(base);
}

export function isDocPath(relPath) {
  const p = toPosix(relPath).replace(/^\/+|^\.\//, "");
  if (!p) return false;
  const parts = p.split("/");
  const base = parts[parts.length - 1];
  const dirs = parts.slice(0, -1);
  if (dirs.some((d) => /^docs?$/i.test(d))) return true;
  return DOC_EXT_RE.test(base) || DOC_BASE_RE.test(base);
}

/** True when `relPath` counts toward the non-test, non-doc quality review threshold (E6). */
export function isCountedDiffPath(relPath) {
  const p = toPosix(relPath).replace(/^\/+|^\.\//, "");
  if (!p) return false;
  const first = p.split("/")[0].toLowerCase();
  if (first === ".swarm") return false;
  return !isTestPath(p) && !isDocPath(p);
}

export function loadReviewThresholds(repoRoot, configOverride = null) {
  let cfg = configOverride;
  if (!cfg && repoRoot) {
    try {
      cfg = JSON.parse(fs.readFileSync(path.join(resolveSwarmDir(repoRoot), "swarm.config.json"), "utf8"));
    } catch {
      cfg = {};
    }
  }
  const raw = cfg?.review ?? {};
  const minLines =
    typeof raw.qualityMinLines === "number" && Number.isFinite(raw.qualityMinLines) && raw.qualityMinLines >= 0
      ? raw.qualityMinLines
      : DEFAULT_REVIEW_THRESHOLDS.qualityMinLines;
  const minFiles =
    typeof raw.qualityMinFiles === "number" && Number.isFinite(raw.qualityMinFiles) && raw.qualityMinFiles >= 0
      ? raw.qualityMinFiles
      : DEFAULT_REVIEW_THRESHOLDS.qualityMinFiles;
  return { qualityMinLines: minLines, qualityMinFiles: minFiles };
}

function readJsonOrNull(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Parses a `.swarm/reviews/{spec,quality,ui}.md` verdict document.
 * @param {string} text
 * @param {"spec"|"quality"|"ui"|null} [expectedKind]
 */
export function parseVerdict(text, expectedKind = null) {
  const errors = [];
  if (typeof text !== "string" || !text.trim()) {
    return {
      kind: null,
      verdict: null,
      reason: null,
      findings: [],
      evidence: [],
      reviewedDiff: null,
      valid: false,
      errors: ["verdict file is empty"]
    };
  }

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let startIdx = 0;
  while (startIdx < lines.length && !lines[startIdx].trim()) startIdx++;

  let kind = null;
  const headerMatch = (lines[startIdx] ?? "").match(/^#\s+Review:\s*(.+?)\s*$/i);
  if (!headerMatch) {
    errors.push(
      expectedKind ? `missing "# Review: ${expectedKind}" header` : 'missing "# Review: <spec|quality|ui>" header'
    );
  } else {
    const rawKind = headerMatch[1].trim().toLowerCase();
    if (!VALID_KINDS.has(rawKind)) {
      errors.push(`invalid review kind "${headerMatch[1].trim()}" in header`);
    } else {
      kind = rawKind;
      if (expectedKind && kind !== expectedKind) {
        errors.push(`expected "# Review: ${expectedKind}" header (found "${kind}")`);
      }
    }
  }

  let verdict = null;
  let verdictCount = 0;
  let reason = null;
  let reasonCount = 0;
  let hasFindingsHeader = false;
  let hasDiffHeader = false;
  let diffCount = 0;
  const findings = [];
  const evidence = [];
  const diffLines = [];
  let mode = "meta";

  const parseFindingItem = (rawLine) => {
    const body = rawLine.replace(/^\s*[-*+]\s+/, "").trim();
    if (!body || EMPTY_TOKEN_RE.test(body)) return;
    const fm = body.match(FINDING_RE);
    if (!fm || PLACEHOLDER_RE.test(fm[2].trim()) || PLACEHOLDER_RE.test(fm[3].trim())) {
      errors.push(`malformed finding line: "${rawLine.trim()}"`);
      return;
    }
    findings.push({
      severity: normalizeSeverity(fm[1]),
      location: fm[2].trim(),
      message: fm[3].trim()
    });
  };

  const parseEvidenceItem = (rawLine) => {
    const body = rawLine.replace(/^\s*[-*+]\s+/, "").trim();
    if (!body || EMPTY_TOKEN_RE.test(body) || PLACEHOLDER_RE.test(body)) return;
    evidence.push(body);
  };

  for (let i = headerMatch ? startIdx + 1 : startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    const vm = line.match(/^Verdict:\s*(.*?)\s*$/i);
    if (vm) {
      mode = "meta";
      verdictCount++;
      const rawV = vm[1].trim();
      if (VALID_VERDICTS.has(rawV)) {
        verdict = rawV;
      } else {
        errors.push(`invalid Verdict "${rawV || "(empty)"}" (expected PASS, FAIL, INCONCLUSIVE, or SKIPPED)`);
      }
      continue;
    }

    const rm = line.match(/^Reason:\s*(.*?)\s*$/i);
    if (rm) {
      mode = "meta";
      reasonCount++;
      reason = rm[1].trim();
      continue;
    }

    const fnm = line.match(/^Findings:\s*(.*?)\s*$/i);
    if (fnm) {
      mode = "findings";
      hasFindingsHeader = true;
      if (fnm[1].trim()) parseFindingItem(fnm[1].trim());
      continue;
    }

    const evm = line.match(/^Evidence:\s*(.*?)\s*$/i);
    if (evm) {
      mode = "evidence";
      if (evm[1].trim()) parseEvidenceItem(evm[1].trim());
      continue;
    }

    const dm = line.match(/^Reviewed-Diff:\s*(.*?)\s*$/i);
    if (dm) {
      mode = "diff";
      hasDiffHeader = true;
      diffCount++;
      if (dm[1].trim()) diffLines.push(dm[1].trim());
      continue;
    }

    if (mode === "findings") {
      parseFindingItem(line);
    } else if (mode === "evidence") {
      parseEvidenceItem(line);
    } else if (mode === "diff") {
      if (/^\s*(?:```|~~~)\S*\s*$/.test(line)) continue;
      diffLines.push(line.trim());
    } else {
      errors.push(`unexpected line "${line.trim()}"`);
    }
  }

  if (verdictCount === 0) errors.push("missing Verdict line");
  if (verdictCount > 1) errors.push("duplicate Verdict line");
  if (reasonCount > 1) errors.push("duplicate Reason line");
  if (diffCount > 1) errors.push("duplicate Reviewed-Diff line");

  const effectiveKind = expectedKind ?? kind;
  if (effectiveKind === "spec" && verdict === "SKIPPED") {
    errors.push("spec review cannot be SKIPPED");
  }

  const hasValidReason = Boolean(reason && !PLACEHOLDER_RE.test(reason) && !EMPTY_TOKEN_RE.test(reason));
  if ((verdict === "FAIL" || verdict === "INCONCLUSIVE" || verdict === "SKIPPED") && !hasValidReason) {
    errors.push(`Reason is required when Verdict is ${verdict}`);
  }

  if (verdict === "PASS" && evidence.length === 0) {
    errors.push("Evidence is required when Verdict is PASS");
  }

  if (!hasFindingsHeader) {
    errors.push("missing Findings section");
  }

  const rawReviewedDiff = diffLines.join(" ").trim() || null;
  let reviewedDiff = null;
  if (!hasDiffHeader || !rawReviewedDiff || PLACEHOLDER_RE.test(rawReviewedDiff) || EMPTY_TOKEN_RE.test(rawReviewedDiff)) {
    errors.push("missing Reviewed-Diff value");
  } else {
    const cleanedDiff = rawReviewedDiff.replace(/^`([^`]+)`$/, "$1").trim();
    if (!FINGERPRINT_RE.test(cleanedDiff)) {
      errors.push('invalid Reviewed-Diff format (expected "sha256:<64-hex>" from check-close.mjs --fingerprint)');
    } else {
      reviewedDiff = cleanedDiff.toLowerCase();
    }
  }

  if (
    (verdict === "PASS" || verdict === "SKIPPED") &&
    findings.some((f) => f.severity === "Critical" || f.severity === "Important")
  ) {
    errors.push(`Verdict: ${verdict} cannot contain Critical or Important findings`);
  }

  return {
    kind,
    verdict,
    reason: hasValidReason ? reason : null,
    findings,
    evidence,
    reviewedDiff,
    valid: errors.length === 0,
    errors
  };
}

function normalizeBraceRename(rawPath) {
  const brace = rawPath.match(/^(.*?)\{([^{}]*?)\s*=>\s*([^{}]*)\}(.*)$/);
  if (brace) {
    const oldP = toPosix(`${brace[1]}${brace[2]}${brace[4]}`).replace(/\/+/g, "/").replace(/^\//, "");
    const newP = toPosix(`${brace[1]}${brace[3]}${brace[4]}`).replace(/\/+/g, "/").replace(/^\//, "");
    return isCountedDiffPath(newP) ? newP : oldP;
  }
  const arrow = rawPath.match(/^(.+?)\s+=>\s+(.+)$/);
  if (arrow) {
    const oldP = toPosix(arrow[1].trim());
    const newP = toPosix(arrow[2].trim());
    return isCountedDiffPath(newP) ? newP : oldP;
  }
  return toPosix(rawPath.trim());
}

/**
 * Parses `git diff --numstat` (standard newline or `-z` NUL-delimited) into
 * non-test, non-doc `{ files, lines, byFile }`.
 */
export function parseNumstat(raw, { zeroDelimited = false } = {}) {
  const byFile = new Map();
  if (typeof raw !== "string" || !raw) {
    return { files: 0, lines: 0, byFile };
  }

  const addEntry = (addedStr, deletedStr, filePath) => {
    const clean = toPosix(filePath).replace(/^\.\//, "");
    if (!isCountedDiffPath(clean)) return;
    const added = addedStr === "-" ? 0 : Number.parseInt(addedStr, 10) || 0;
    const deleted = deletedStr === "-" ? 0 : Number.parseInt(deletedStr, 10) || 0;
    byFile.set(clean, (byFile.get(clean) ?? 0) + added + deleted);
  };

  if (zeroDelimited) {
    const tokens = raw.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const rec = tokens[i];
      if (!rec) continue;
      const m = rec.match(/^(\d+|-)\t(\d+|-)\t(.*)$/);
      if (!m) continue;
      if (m[3] === "") {
        const oldPath = tokens[i + 1] ?? "";
        const newPath = tokens[i + 2] ?? oldPath;
        i += 2;
        const target = isCountedDiffPath(newPath) ? newPath : oldPath;
        if (target) addEntry(m[1], m[2], target);
      } else {
        addEntry(m[1], m[2], m[3]);
      }
    }
  } else {
    for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!m) continue;
      addEntry(m[1], m[2], normalizeBraceRename(m[3]));
    }
  }

  let lines = 0;
  for (const count of byFile.values()) lines += count;
  return { files: byFile.size, lines, byFile };
}

function runGit(repoRoot, args, input = undefined) {
  return spawnSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: repoRoot,
    input,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: GIT_MAX_BUFFER
  });
}

function isGitToplevel(repoRoot) {
  const top = runGit(repoRoot, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || !top.stdout.trim()) return false;
  try {
    return relativeTo(fs.realpathSync.native(top.stdout.trim()), fs.realpathSync.native(repoRoot)) === "";
  } catch {
    return relativeTo(path.resolve(top.stdout.trim()), path.resolve(repoRoot)) === "";
  }
}

function readMemoryText(repoRoot) {
  try {
    return fs.readFileSync(path.join(resolveSwarmDir(repoRoot), "SHARED_MEMORY.md"), "utf8");
  } catch {
    return null;
  }
}

export function resolveBaseCommit(repoRoot, rawBase) {
  if (!rawBase || typeof rawBase !== "string") {
    return { ok: false, sha: null, error: 'missing Base Commit in .swarm/SHARED_MEMORY.md (record `- **Base Commit:** \`<sha>\``)' };
  }
  const trimmed = rawBase.trim();
  if (!COMMIT_SHA_RE.test(trimmed)) {
    return {
      ok: false,
      sha: null,
      error: `invalid Base Commit "${trimmed}" (expected immutable hex commit SHA from \`git rev-parse HEAD\`, not a symbolic ref)`
    };
  }
  if (!isGitToplevel(repoRoot)) {
    return { ok: false, sha: null, error: `cannot verify Base Commit "${trimmed}" (repository is not a git working tree root)` };
  }
  const rev = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`]);
  const sha = rev.status === 0 ? rev.stdout.trim().toLowerCase() : "";
  if (!sha || !COMMIT_SHA_RE.test(sha)) {
    return { ok: false, sha: null, error: `Base Commit "${trimmed}" could not be resolved to a commit in git` };
  }
  return { ok: true, sha, error: null };
}

export function validateBaseCommit(repoRoot, rawBase) {
  const r = resolveBaseCommit(repoRoot, rawBase);
  return r.ok ? null : r.error;
}

function normalizeTextEolBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return Buffer.alloc(0);
  return Buffer.from(buf.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
}

/**
 * Computes `sha256:<64-hex>` over the resolved Base Commit, `git diff --binary <base>`
 * (excluding `.swarm`), and sorted EOL-normalised untracked non-`.swarm` files (E14).
 */
export function computeReviewFingerprint(repoRoot, { base = null } = {}) {
  const root = path.resolve(repoRoot);
  let rawBase = base;
  if (rawBase === null || rawBase === undefined) {
    const mem = readMemoryText(root);
    if (mem && [...mem.matchAll(DUP_BASE_COMMIT_RE)].length > 1) {
      return { ok: false, base: null, fingerprint: null, error: "duplicate Base Commit lines in .swarm/SHARED_MEMORY.md" };
    }
    rawBase = extractBaseCommit(mem);
  }
  const resolved = resolveBaseCommit(root, rawBase);
  if (!resolved.ok) {
    return { ok: false, base: null, fingerprint: null, error: resolved.error };
  }

  const diffCommonArgs = [
    "-c",
    "core.quotepath=false",
    "-c",
    "color.ui=false",
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--full-index",
    "--binary"
  ];
  const diff = spawnSync(
    "git",
    [...diffCommonArgs, resolved.sha, "--", ".", ":(exclude).swarm"],
    { cwd: root, windowsHide: true, maxBuffer: GIT_MAX_BUFFER }
  );
  if (diff.status !== 0 || diff.error) {
    return { ok: false, base: resolved.sha, fingerprint: null, error: "git diff --binary failed while computing fingerprint" };
  }

  const cachedDiff = spawnSync(
    "git",
    [...diffCommonArgs, "--cached", resolved.sha, "--", ".", ":(exclude).swarm"],
    { cwd: root, windowsHide: true, maxBuffer: GIT_MAX_BUFFER }
  );
  if (cachedDiff.status !== 0 || cachedDiff.error) {
    return { ok: false, base: resolved.sha, fingerprint: null, error: "git diff --cached --binary failed while computing fingerprint" };
  }

  const untracked = runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status !== 0 || untracked.error) {
    return { ok: false, base: resolved.sha, fingerprint: null, error: "git ls-files failed while computing fingerprint" };
  }

  const hash = crypto.createHash("sha256");
  hash.update(`base\0${resolved.sha}\n`);
  hash.update("diff\0");
  hash.update(normalizeTextEolBuffer(diff.stdout));
  hash.update("\n--cached--\n");
  hash.update(normalizeTextEolBuffer(cachedDiff.stdout));
  hash.update("\n--untracked--\n");

  const untrackedPaths = [];
  if (untracked.stdout) {
    for (const rawRel of untracked.stdout.split("\0")) {
      if (!rawRel) continue;
      const clean = toPosix(rawRel).replace(/^\.\//, "");
      if (!clean || clean === ".swarm" || clean.startsWith(".swarm/")) continue;
      untrackedPaths.push(clean);
    }
  }
  untrackedPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const rel of untrackedPaths) {
    const abs = path.join(root, rel);
    let lst;
    try {
      lst = fs.lstatSync(abs);
    } catch {
      return { ok: false, base: resolved.sha, fingerprint: null, error: `cannot stat untracked file "${rel}"` };
    }
    if (lst.isSymbolicLink()) {
      let target = "";
      try {
        target = toPosix(fs.readlinkSync(abs));
      } catch {
        return { ok: false, base: resolved.sha, fingerprint: null, error: `cannot read untracked symlink "${rel}"` };
      }
      hash.update(`symlink\0${rel}\0${target}\0\n`);
    } else if (lst.isFile()) {
      let buf;
      try {
        buf = fs.readFileSync(abs);
      } catch {
        return { ok: false, base: resolved.sha, fingerprint: null, error: `cannot read untracked file "${rel}"` };
      }
      const isBin = buf.includes(0);
      const norm = isBin ? buf : normalizeTextEolBuffer(buf);
      hash.update(`${isBin ? "bin" : "text"}\0${rel}\0${norm.length}\0`);
      hash.update(norm);
      hash.update("\n");
    }
  }

  return {
    ok: true,
    base: resolved.sha,
    fingerprint: `sha256:${hash.digest("hex")}`,
    error: null
  };
}

function resolveEmptyTree(repoRoot) {
  const r = runGit(repoRoot, ["hash-object", "-t", "tree", "--stdin"], "");
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

function countUntrackedFileLines(absFile) {
  let buf;
  try {
    const st = fs.statSync(absFile);
    if (!st.isFile()) return null;
    buf = fs.readFileSync(absFile);
  } catch {
    return null;
  }
  if (buf.includes(0)) return 0;
  const text = buf.toString("utf8");
  if (text.length === 0) return 0;
  return text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").length;
}

/**
 * Measures non-test, non-doc diff size in `repoRoot` against `Base Commit` (E14)
 * via `git diff --numstat` plus untracked working-tree files, and computes
 * `qualityRequired` against `review.{qualityMinLines,qualityMinFiles}` (E6).
 */
export function measureReviewDiff(repoRoot, { base = null, config = null } = {}) {
  const thresholds = loadReviewThresholds(repoRoot, config);
  if (!isGitToplevel(repoRoot)) {
    return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
  }

  const memText = base === null ? readMemoryText(repoRoot) : null;
  const hasMemBase = memText !== null && BASE_COMMIT_LINE.test(memText);
  const effectiveBase = base ?? (hasMemBase ? extractBaseCommit(memText) : null);

  let ref = null;
  if (effectiveBase !== null || hasMemBase) {
    const resolved = resolveBaseCommit(repoRoot, effectiveBase);
    if (!resolved.ok) {
      return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
    }
    ref = resolved.sha;
  } else {
    const hasHead = runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]).status === 0;
    ref = hasHead ? "HEAD" : resolveEmptyTree(repoRoot);
    if (!ref) {
      return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
    }
  }

  const byFile = new Map();
  const mergeStat = (stdout) => {
    const parsed = parseNumstat(stdout, { zeroDelimited: true });
    for (const [file, count] of parsed.byFile.entries()) {
      byFile.set(file, (byFile.get(file) ?? 0) + count);
    }
  };

  const diff = runGit(repoRoot, ["diff", "--numstat", "-z", ref, "--"]);
  if (diff.status !== 0) {
    return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
  }
  mergeStat(diff.stdout);

  const untracked = runGit(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status !== 0) {
    return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
  }
  if (untracked.stdout) {
    for (const rel of untracked.stdout.split("\0")) {
      if (!rel) continue;
      const clean = toPosix(rel).replace(/^\.\//, "");
      if (!isCountedDiffPath(clean) || byFile.has(clean)) continue;
      const lineCount = countUntrackedFileLines(path.join(repoRoot, rel));
      if (lineCount !== null) byFile.set(clean, lineCount);
    }
  }

  let lines = 0;
  for (const count of byFile.values()) lines += count;
  const files = byFile.size;
  const canSkip = lines < thresholds.qualityMinLines && files <= thresholds.qualityMinFiles;
  return {
    available: true,
    files,
    lines,
    qualityRequired: !canSkip,
    thresholds
  };
}

export function inspectPlanFile(repoRoot, rawPlan, { singleAgent = null } = {}) {
  if (!rawPlan) {
    return { ok: false, planText: null, result: null, error: "Source Plan in .swarm/SHARED_MEMORY.md is empty or a placeholder" };
  }
  const resolved = resolvePlanPath(repoRoot, rawPlan);
  if (!resolved) {
    return { ok: false, planText: null, result: null, error: `Source Plan "${rawPlan}" escapes the repository` };
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync.native(repoRoot);
  } catch {
    realRoot = path.resolve(repoRoot);
  }
  let realPlan;
  try {
    realPlan = fs.realpathSync.native(resolved);
  } catch {
    return { ok: false, planText: null, result: null, error: `Cannot read Source Plan "${rawPlan}"` };
  }
  if (!relativeTo(realPlan, realRoot)) {
    return { ok: false, planText: null, result: null, error: `Source Plan "${rawPlan}" escapes the repository` };
  }
  let planText;
  try {
    planText = fs.readFileSync(realPlan, "utf8");
  } catch {
    return { ok: false, planText: null, result: null, error: `Cannot read Source Plan "${rawPlan}"` };
  }
  const analysis = analyzePlan(planText, {
    singleAgent: singleAgent ?? DEFAULT_SINGLE_AGENT,
    roles: loadAgents(DEFAULT_AGENTS_DIR),
    planId: path.basename(realPlan).replace(/\.md$/i, "")
  });
  if (!analysis.ready) {
    return {
      ok: false,
      planText,
      result: analysis,
      error: `Source Plan "${rawPlan}" failed check-plan (${analysis.missing.join("; ")})`
    };
  }
  return { ok: true, planText, result: analysis, error: null };
}

export function validatePlanFile(repoRoot, rawPlan) {
  const res = inspectPlanFile(repoRoot, rawPlan);
  return res.ok ? null : res.error;
}

/**
 * Parses a `.swarm/reviews/plan.md` Phase-0 plan audit verdict document.
 * Requires `Verdict: PASS | FAIL` (never SKIPPED) and `Reviewed-Plan: sha256:<64-hex>`.
 */
export function parsePlanAudit(text) {
  const errors = [];
  if (typeof text !== "string" || !text.trim()) {
    return { kind: "plan", verdict: null, reason: null, findings: [], reviewedPlan: null, valid: false, errors: ["plan audit file is empty"] };
  }

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let verdict = null;
  let verdictCount = 0;
  let reason = null;
  let reviewedPlan = null;
  let reviewedPlanCount = 0;
  const findings = [];
  let mode = "meta";

  const parseFindingItem = (rawLine) => {
    const body = rawLine.replace(/^\s*[-*+]\s+/, "").trim();
    if (!body || EMPTY_TOKEN_RE.test(body)) return;
    const fm = body.match(FINDING_RE);
    if (!fm || PLACEHOLDER_RE.test(fm[2].trim()) || PLACEHOLDER_RE.test(fm[3].trim())) {
      errors.push(`malformed finding line: "${rawLine.trim()}"`);
      return;
    }
    findings.push({
      severity: normalizeSeverity(fm[1]),
      location: fm[2].trim(),
      message: fm[3].trim()
    });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const hm = trimmed.match(/^#\s+Review:\s*(.+?)\s*$/i);
    if (hm) {
      const k = hm[1].trim().toLowerCase();
      if (k !== "plan") {
        errors.push(`expected "# Review: plan" header (found "${k}")`);
      }
      continue;
    }

    const vm = trimmed.match(/^Verdict:\s*(.*?)\s*$/i);
    if (vm) {
      mode = "meta";
      verdictCount++;
      const rawV = vm[1].trim();
      if (rawV === "PASS" || rawV === "FAIL") {
        verdict = rawV;
      } else {
        errors.push(`invalid Verdict "${rawV || "(empty)"}" (expected PASS or FAIL)`);
      }
      continue;
    }

    const rm = trimmed.match(/^Reason:\s*(.*?)\s*$/i);
    if (rm) {
      mode = "meta";
      reason = rm[1].trim();
      continue;
    }

    const pm = trimmed.match(/^Reviewed-Plan:\s*(.*?)\s*$/i);
    if (pm) {
      mode = "meta";
      reviewedPlanCount++;
      const rawVal = pm[1].trim().replace(/^`([^`]+)`$/, "$1").trim();
      if (!rawVal || PLACEHOLDER_RE.test(rawVal) || EMPTY_TOKEN_RE.test(rawVal)) {
        errors.push("missing Reviewed-Plan value");
      } else if (!FINGERPRINT_RE.test(rawVal)) {
        errors.push('invalid Reviewed-Plan format (expected "sha256:<64-hex>" from check-plan.mjs --fingerprint)');
      } else {
        reviewedPlan = rawVal.toLowerCase();
      }
      continue;
    }

    const fnm = trimmed.match(/^Findings:\s*(.*?)\s*$/i);
    if (fnm) {
      mode = "findings";
      if (fnm[1].trim()) parseFindingItem(fnm[1].trim());
      continue;
    }

    if (mode === "findings") {
      parseFindingItem(line);
    }
  }

  if (verdictCount === 0) errors.push("missing Verdict line");
  if (verdictCount > 1) errors.push("duplicate Verdict line");
  if (reviewedPlanCount === 0) errors.push("missing Reviewed-Plan line");
  if (reviewedPlanCount > 1) errors.push("duplicate Reviewed-Plan line");
  if (verdict === "PASS" && findings.some((f) => f.severity === "Critical" || f.severity === "Important")) {
    errors.push("Verdict: PASS cannot contain Critical or Important findings");
  }

  return {
    kind: "plan",
    verdict,
    reason,
    findings,
    reviewedPlan,
    valid: errors.length === 0,
    errors
  };
}

export function validatePlanAudit(repoRoot, planText, { swarmDir = null } = {}) {
  const effectiveSwarmDir = swarmDir ? path.resolve(swarmDir) : resolveSwarmDir(repoRoot);
  const reviewsDir = path.join(effectiveSwarmDir, "reviews");
  const full = path.join(reviewsDir, "plan.md");

  for (const [dirPath, label] of [
    [effectiveSwarmDir, ".swarm"],
    [reviewsDir, ".swarm/reviews"]
  ]) {
    let dst;
    try {
      dst = fs.lstatSync(dirPath);
    } catch {
      return "missing .swarm/reviews/plan.md";
    }
    if (dst.isSymbolicLink() || !dst.isDirectory()) {
      return `plan audit parent "${label}" must be a real directory (symlinks/junctions are not allowed)`;
    }
  }

  let lst;
  try {
    lst = fs.lstatSync(full);
  } catch {
    return "missing .swarm/reviews/plan.md";
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    return ".swarm/reviews/plan.md must be a regular file (symlinks are not allowed)";
  }
  if (typeof lst.nlink === "number" && lst.nlink > 1) {
    return ".swarm/reviews/plan.md must not be a hardlink";
  }

  try {
    const realSwarm = fs.realpathSync.native(effectiveSwarmDir);
    const realFile = fs.realpathSync.native(full);
    const expectedReal = path.join(realSwarm, "reviews", "plan.md");
    if (relativeTo(realFile, expectedReal) !== "") {
      return ".swarm/reviews/plan.md resolves outside .swarm/reviews (symlink or junction detected)";
    }
  } catch {
    return "cannot resolve .swarm/reviews/plan.md";
  }

  let raw;
  try {
    raw = fs.readFileSync(full, "utf8");
  } catch {
    return "cannot read .swarm/reviews/plan.md";
  }

  const parsed = parsePlanAudit(raw);
  if (!parsed.valid) {
    return `.swarm/reviews/plan.md invalid (${parsed.errors.join("; ")})`;
  }
  if (parsed.verdict !== "PASS") {
    return `.swarm/reviews/plan.md verdict is ${parsed.verdict}${parsed.reason ? ` (${parsed.reason})` : ""}`;
  }
  const expectedFp = computePlanFingerprint(planText);
  if (parsed.reviewedPlan !== expectedFp) {
    return `.swarm/reviews/plan.md Reviewed-Plan ${parsed.reviewedPlan} does not match current plan fingerprint ${expectedFp} (plan edited after audit)`;
  }
  return null;
}

function checkLinkedPlan(repoRoot) {
  const memory = readMemoryText(repoRoot);
  if (!memory || !SOURCE_PLAN_LINE.test(memory)) return null;
  return validatePlanFile(repoRoot, extractSourcePlan(memory));
}

function invalidReviewResult(rel, kind, error) {
  return {
    exists: true,
    rel,
    parsed: { kind, verdict: null, reason: null, findings: [], evidence: [], reviewedDiff: null, valid: false, errors: [error] }
  };
}

export function readReviewFile(repoRoot, kind) {
  if (!VALID_KINDS.has(kind)) {
    throw new TypeError(`Unknown review kind: ${kind}`);
  }
  const rel = `.swarm/reviews/${kind}.md`;
  const swarmDir = resolveSwarmDir(repoRoot);
  const reviewsDir = path.join(swarmDir, "reviews");
  const full = path.join(reviewsDir, `${kind}.md`);

  for (const [dirPath, label] of [
    [swarmDir, ".swarm"],
    [reviewsDir, ".swarm/reviews"]
  ]) {
    let dst;
    try {
      dst = fs.lstatSync(dirPath);
    } catch {
      return { exists: false, rel, parsed: null };
    }
    if (dst.isSymbolicLink() || !dst.isDirectory()) {
      return invalidReviewResult(rel, kind, `verdict parent "${label}" must be a real directory (symlinks/junctions are not allowed)`);
    }
  }

  let lst;
  try {
    lst = fs.lstatSync(full);
  } catch {
    return { exists: false, rel, parsed: null };
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    return invalidReviewResult(rel, kind, "verdict path must be a regular file (symlinks are not allowed)");
  }
  if (typeof lst.nlink === "number" && lst.nlink > 1) {
    return invalidReviewResult(rel, kind, "verdict file must not be a hardlink");
  }

  try {
    const realSwarm = fs.realpathSync.native(swarmDir);
    const realFile = fs.realpathSync.native(full);
    const expectedReal = path.join(realSwarm, "reviews", `${kind}.md`);
    if (relativeTo(realFile, expectedReal) !== "") {
      return invalidReviewResult(rel, kind, "verdict path resolves outside .swarm/reviews (symlink or junction detected)");
    }
  } catch {
    return { exists: false, rel, parsed: null };
  }

  let raw;
  try {
    raw = fs.readFileSync(full, "utf8");
  } catch {
    return { exists: false, rel, parsed: null };
  }
  return { exists: true, rel, parsed: parseVerdict(raw, kind) };
}

/**
 * Lists changed paths since `base` (tracked diff + untracked files, excluding `.swarm/**`),
 * as sorted, deduplicated, repo-relative POSIX paths (C-09).
 * @returns {{ available: boolean, paths: string[] }}
 */
export function listChangedPaths(repoRoot, { base = null } = {}) {
  const root = path.resolve(repoRoot);
  let rawBase = base;
  if (rawBase === null || rawBase === undefined) {
    const mem = readMemoryText(root);
    if (mem && [...mem.matchAll(DUP_BASE_COMMIT_RE)].length > 1) {
      return { available: false, paths: [] };
    }
    rawBase = extractBaseCommit(mem);
  }
  const resolved = resolveBaseCommit(root, rawBase);
  if (!resolved.ok) {
    return { available: false, paths: [] };
  }

  const diff = runGit(root, ["diff", "--name-only", "--no-renames", "-z", resolved.sha, "--"]);
  if (diff.status !== 0 || diff.error) {
    return { available: false, paths: [] };
  }

  const untracked = runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status !== 0 || untracked.error) {
    return { available: false, paths: [] };
  }

  const seen = new Set();
  const addFromZeroOutput = (raw) => {
    if (!raw) return;
    for (const entry of raw.split("\0")) {
      if (!entry) continue;
      const clean = toPosix(entry).replace(/^\.\//, "");
      const lower = clean.toLowerCase();
      if (!clean || lower === ".swarm" || lower.startsWith(".swarm/")) continue;
      seen.add(clean);
    }
  };
  addFromZeroOutput(diff.stdout);
  addFromZeroOutput(untracked.stdout);

  const paths = [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { available: true, paths };
}

/**
 * Pure C-09 UI gate evaluator. Fail-closed when `changed.available === false`
 * with non-empty `uiGlobs` unless `config.review.requireUiReview === false`.
 */
export function isUiReviewRequired(changed, config) {
  const cfg = config && typeof config === "object" ? config : {};
  if (cfg.review?.requireUiReview === false) return false;
  const uiGlobs = Array.isArray(cfg.uiGlobs) ? cfg.uiGlobs.filter((g) => typeof g === "string") : [];
  if (uiGlobs.length === 0) return false;
  if (!changed || changed.available === false) return true;
  const paths = Array.isArray(changed.paths) ? changed.paths : [];
  return paths.some((p) => matchesAny(p, uiGlobs));
}

/**
 * Evaluates whether the swarm in `repoRoot` may transition to `Status: CLOSED`.
 * @returns {{ ok: boolean, spec: string|null, quality: string|null, qualityRequired: boolean, ui: string|null, uiRequired: boolean, reasons: string[] }}
 */
export function checkClose(repoRoot, { base = null, config = null, diffStats = null, changedPaths = null } = {}) {
  const root = path.resolve(repoRoot);
  const reasons = [];

  const cfg =
    config ??
    readJsonOrNull(path.join(resolveSwarmDir(root), "swarm.config.json")) ??
    {};

  const planErr = checkLinkedPlan(root);
  if (planErr) reasons.push(planErr);

  const fp = computeReviewFingerprint(root, { base });
  if (!fp.ok) {
    reasons.push(fp.error);
  }

  const diff =
    diffStats ??
    (fp.ok
      ? measureReviewDiff(root, { base: fp.base, config: cfg })
      : { available: false, files: 0, lines: 0, qualityRequired: true, thresholds: loadReviewThresholds(root, cfg) });
  const thresholds = diff.thresholds ?? loadReviewThresholds(root, cfg);
  const qualityRequired = Boolean(diff.qualityRequired);

  const uiGlobs = Array.isArray(cfg.uiGlobs) ? cfg.uiGlobs.filter((g) => typeof g === "string") : [];
  const uiCheckNeeded = cfg.review?.requireUiReview !== false && uiGlobs.length > 0;
  const changed =
    changedPaths ??
    (uiCheckNeeded ? listChangedPaths(root, { base: fp.ok ? fp.base : base }) : { available: true, paths: [] });
  const uiRequired = isUiReviewRequired(changed, cfg);

  const evaluateStatus = (file) => {
    const p = file.parsed;
    let status = p.valid ? p.verdict : "INVALID";
    for (const err of p.errors) {
      reasons.push(`${file.rel}: ${err}`);
    }
    if (fp.ok && p.reviewedDiff && p.reviewedDiff !== fp.fingerprint) {
      if (p.valid) status = "STALE";
      reasons.push(
        `${file.rel}: Reviewed-Diff ${p.reviewedDiff} does not match current diff fingerprint ${fp.fingerprint} (stale or edited after review)`
      );
    }
    return { p, status };
  };

  const specFile = readReviewFile(root, "spec");
  let specStatus = null;
  if (!specFile.exists) {
    reasons.push(`missing verdict file: ${specFile.rel}`);
  } else {
    const { p, status } = evaluateStatus(specFile);
    specStatus = status;
    if (p.valid && p.verdict !== "PASS") {
      reasons.push(`${specFile.rel}: verdict is ${p.verdict}${p.reason ? ` (${p.reason})` : ""}`);
    }
  }

  const qualityFile = readReviewFile(root, "quality");
  let qualityStatus = null;
  if (!qualityFile.exists) {
    reasons.push(`missing verdict file: ${qualityFile.rel}`);
  } else {
    const { p, status } = evaluateStatus(qualityFile);
    qualityStatus = status;
    if (p.valid) {
      if (p.verdict === "FAIL" || p.verdict === "INCONCLUSIVE") {
        reasons.push(`${qualityFile.rel}: verdict is ${p.verdict}${p.reason ? ` (${p.reason})` : ""}`);
      } else if (p.verdict === "SKIPPED" && qualityRequired) {
        if (diff.available === false) {
          reasons.push(`${qualityFile.rel}: verdict is SKIPPED, but diff size could not be verified via git`);
        } else {
          reasons.push(
            `${qualityFile.rel}: verdict is SKIPPED above threshold (${diff.lines} lines across ${diff.files} non-test/non-doc files; requires < ${thresholds.qualityMinLines} lines and <= ${thresholds.qualityMinFiles} files)`
          );
        }
      }
    }
  }

  const uiFile = readReviewFile(root, "ui");
  let uiStatus = null;
  if (!uiFile.exists) {
    if (uiRequired) {
      reasons.push(`missing verdict file: ${uiFile.rel}`);
    }
  } else {
    const { p, status } = evaluateStatus(uiFile);
    uiStatus = status;
    if (p.valid) {
      if (p.verdict === "FAIL" || p.verdict === "INCONCLUSIVE") {
        reasons.push(`${uiFile.rel}: verdict is ${p.verdict}${p.reason ? ` (${p.reason})` : ""}`);
      } else if (p.verdict === "SKIPPED" && uiRequired) {
        reasons.push(`${uiFile.rel}: verdict is SKIPPED but UI review is required`);
      }
    }
  }

  return {
    ok: reasons.length === 0,
    spec: specStatus,
    quality: qualityStatus,
    qualityRequired,
    ui: uiStatus,
    uiRequired,
    reasons
  };
}
