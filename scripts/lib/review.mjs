/**
 * Two-stage review verdict parser, non-test/non-doc diff threshold calculator,
 * and swarm close readiness evaluator (v2.1, E5/E6/E8/E9).
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { relativeTo, toPosix } from "./glob.mjs";
import { analyzePlan, resolvePlanPath } from "./plan.mjs";
import { SOURCE_PLAN_LINE, extractSourcePlan } from "./state.mjs";

export const DEFAULT_REVIEW_THRESHOLDS = Object.freeze({
  qualityMinLines: 30,
  qualityMinFiles: 2
});

const VALID_VERDICTS = new Set(["PASS", "FAIL", "SKIPPED"]);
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
      cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, ".swarm", "swarm.config.json"), "utf8"));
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

/**
 * Parses a `.swarm/reviews/{spec,quality}.md` verdict document.
 * @param {string} text
 * @param {"spec"|"quality"|null} [expectedKind]
 */
export function parseVerdict(text, expectedKind = null) {
  const errors = [];
  if (typeof text !== "string" || !text.trim()) {
    return { kind: null, verdict: null, reason: null, findings: [], reviewedDiff: null, valid: false, errors: ["verdict file is empty"] };
  }

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let startIdx = 0;
  while (startIdx < lines.length && !lines[startIdx].trim()) startIdx++;

  let kind = null;
  const headerMatch = (lines[startIdx] ?? "").match(/^#\s+Review:\s*(.+?)\s*$/i);
  if (!headerMatch) {
    errors.push(expectedKind ? `missing "# Review: ${expectedKind}" header` : 'missing "# Review: <spec|quality>" header');
  } else {
    const rawKind = headerMatch[1].trim().toLowerCase();
    if (rawKind !== "spec" && rawKind !== "quality") {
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
  const findings = [];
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
        errors.push(`invalid Verdict "${rawV || "(empty)"}" (expected PASS, FAIL, or SKIPPED)`);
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

    const dm = line.match(/^Reviewed-Diff:\s*(.*?)\s*$/i);
    if (dm) {
      mode = "diff";
      hasDiffHeader = true;
      if (dm[1].trim()) diffLines.push(dm[1].trim());
      continue;
    }

    if (mode === "findings") {
      parseFindingItem(line);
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

  const effectiveKind = expectedKind ?? kind;
  if (effectiveKind === "spec" && verdict === "SKIPPED") {
    errors.push("spec review cannot be SKIPPED");
  }

  const hasValidReason = Boolean(reason && !PLACEHOLDER_RE.test(reason) && !EMPTY_TOKEN_RE.test(reason));
  if ((verdict === "FAIL" || verdict === "SKIPPED") && !hasValidReason) {
    errors.push(`Reason is required when Verdict is ${verdict}`);
  }

  if (!hasFindingsHeader) {
    errors.push("missing Findings section");
  }

  const reviewedDiff = diffLines.join(" ").trim() || null;
  if (!hasDiffHeader || !reviewedDiff || PLACEHOLDER_RE.test(reviewedDiff) || EMPTY_TOKEN_RE.test(reviewedDiff)) {
    errors.push("missing Reviewed-Diff value");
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
    reviewedDiff: errors.includes("missing Reviewed-Diff value") ? null : reviewedDiff,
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
    windowsHide: true
  });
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
 * Measures non-test, non-doc diff size in `repoRoot` via `git diff --numstat`
 * (plus untracked working-tree files unless `base` is explicitly compared as a range)
 * and computes `qualityRequired` against `review.{qualityMinLines,qualityMinFiles}` (E6).
 */
export function measureReviewDiff(repoRoot, { base = null, config = null } = {}) {
  const thresholds = loadReviewThresholds(repoRoot, config);
  const top = runGit(repoRoot, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || !top.stdout.trim()) {
    return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
  }
  let sameRoot = false;
  try {
    sameRoot = relativeTo(fs.realpathSync.native(top.stdout.trim()), fs.realpathSync.native(repoRoot)) === "";
  } catch {
    sameRoot = relativeTo(path.resolve(top.stdout.trim()), path.resolve(repoRoot)) === "";
  }
  if (!sameRoot) {
    return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
  }

  const byFile = new Map();
  const mergeStat = (stdout) => {
    const parsed = parseNumstat(stdout, { zeroDelimited: true });
    for (const [file, count] of parsed.byFile.entries()) {
      byFile.set(file, (byFile.get(file) ?? 0) + count);
    }
  };

  if (base) {
    const diff = runGit(repoRoot, ["diff", "--numstat", "-z", base]);
    if (diff.status !== 0) {
      return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
    }
    mergeStat(diff.stdout);
  } else {
    const hasHead = runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]).status === 0;
    const ref = hasHead ? "HEAD" : resolveEmptyTree(repoRoot);
    if (!ref) {
      return { available: false, files: 0, lines: 0, qualityRequired: true, thresholds };
    }
    const diff = runGit(repoRoot, ["diff", "--numstat", "-z", ref]);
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

export function validatePlanFile(repoRoot, rawPlan) {
  if (!rawPlan) {
    return "Source Plan in .swarm/SHARED_MEMORY.md is empty or a placeholder";
  }
  const resolved = resolvePlanPath(repoRoot, rawPlan);
  if (!resolved) {
    return `Source Plan "${rawPlan}" escapes the repository`;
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
    return `Cannot read Source Plan "${rawPlan}"`;
  }
  if (!relativeTo(realPlan, realRoot)) {
    return `Source Plan "${rawPlan}" escapes the repository`;
  }
  let planText;
  try {
    planText = fs.readFileSync(realPlan, "utf8");
  } catch {
    return `Cannot read Source Plan "${rawPlan}"`;
  }
  const analysis = analyzePlan(planText);
  if (!analysis.ready) {
    return `Source Plan "${rawPlan}" failed check-plan (${analysis.missing.join("; ")})`;
  }
  return null;
}

function checkLinkedPlan(repoRoot) {
  let memory;
  try {
    memory = fs.readFileSync(path.join(repoRoot, ".swarm", "SHARED_MEMORY.md"), "utf8");
  } catch {
    return null;
  }
  if (!SOURCE_PLAN_LINE.test(memory)) return null;
  return validatePlanFile(repoRoot, extractSourcePlan(memory));
}

function invalidReviewResult(rel, kind, error) {
  return {
    exists: true,
    rel,
    parsed: { kind, verdict: null, reason: null, findings: [], reviewedDiff: null, valid: false, errors: [error] }
  };
}

function readReviewFile(repoRoot, kind) {
  const rel = `.swarm/reviews/${kind}.md`;
  const swarmDir = path.join(repoRoot, ".swarm");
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
    const realRoot = fs.realpathSync.native(repoRoot);
    const realFile = fs.realpathSync.native(full);
    const expectedReal = path.join(realRoot, ".swarm", "reviews", `${kind}.md`);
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
 * Evaluates whether the swarm in `repoRoot` may transition to `Status: CLOSED`.
 * @returns {{ ok: boolean, spec: string|null, quality: string|null, qualityRequired: boolean, reasons: string[] }}
 */
export function checkClose(repoRoot, { base = null, config = null, diffStats = null } = {}) {
  const root = path.resolve(repoRoot);
  const reasons = [];

  const planErr = checkLinkedPlan(root);
  if (planErr) reasons.push(planErr);

  const diff = diffStats ?? measureReviewDiff(root, { base, config });
  const thresholds = diff.thresholds ?? loadReviewThresholds(root, config);
  const qualityRequired = Boolean(diff.qualityRequired);

  const specFile = readReviewFile(root, "spec");
  let specStatus = null;
  if (!specFile.exists) {
    reasons.push(`missing verdict file: ${specFile.rel}`);
  } else {
    const p = specFile.parsed;
    specStatus = p.valid ? p.verdict : p.verdict === "FAIL" || p.verdict === "SKIPPED" ? p.verdict : "INVALID";
    for (const err of p.errors) {
      reasons.push(`${specFile.rel}: ${err}`);
    }
    if (p.valid && p.verdict !== "PASS") {
      reasons.push(`${specFile.rel}: verdict is ${p.verdict}${p.reason ? ` (${p.reason})` : ""}`);
    }
  }

  const qualityFile = readReviewFile(root, "quality");
  let qualityStatus = null;
  if (!qualityFile.exists) {
    reasons.push(`missing verdict file: ${qualityFile.rel}`);
  } else {
    const p = qualityFile.parsed;
    qualityStatus = p.valid ? p.verdict : p.verdict === "FAIL" || p.verdict === "SKIPPED" ? p.verdict : "INVALID";
    for (const err of p.errors) {
      reasons.push(`${qualityFile.rel}: ${err}`);
    }
    if (p.valid) {
      if (p.verdict === "FAIL") {
        reasons.push(`${qualityFile.rel}: verdict is FAIL${p.reason ? ` (${p.reason})` : ""}`);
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

  return {
    ok: reasons.length === 0,
    spec: specStatus,
    quality: qualityStatus,
    qualityRequired,
    reasons
  };
}
