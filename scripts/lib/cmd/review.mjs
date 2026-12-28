import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_FILE_BYTES,
  SwarmError,
  capHint,
  envelope,
  exitFor,
  fail,
  parseFlags,
  readJsonCapped,
  readRetryCaps
} from "./common.mjs";
import { assertPlanUnchanged, loadActive, snapshotPlan } from "./guards.mjs";
import { isFull } from "../baseline.mjs";
import { readReviewVerdict } from "../evidence.mjs";
import { fpOfFiles, hashFiles } from "../git.mjs";
import { toPosix } from "../glob.mjs";
import { agyModels, dispatchFor, loadModels, matchesModel, modelList, pickEntry } from "../models.mjs";
import { ROLE_TO_REVIEW_KIND, specDirOf } from "../perm.mjs";
import { resolveRun, writeRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { reviewSkills } from "../skills.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
/** How often per kind a start that a dead session left costs no attempt. */
export const MAX_INTERRUPTED = 6;
const VALID_KINDS = new Set(["spec", "quality", "ui", "security"]);
const REVIEW_KIND_TO_ROLE = Object.fromEntries(
  Object.entries(ROLE_TO_REVIEW_KIND).map(([role, kind]) => [kind, role])
);

function parseStartArgs(args) {
  const { flags, positionals } = parseFlags(args, {
    value: ["--model", "--effort", "--token"],
    bool: ["--json", "--full"],
    allowEmpty: ["--token"],
    maxPositionals: 1
  });
  const kind = positionals[0];
  const { model, effort, token, json, full } = flags;

  if (!kind || !VALID_KINDS.has(kind)) {
    fail(
      "E_USAGE",
      { kind: kind ?? null },
      `Invalid or missing review kind: ${kind ?? "(none)"}`
    );
  }
  if (typeof model !== "string" || model.length === 0) {
    fail("E_USAGE", { flag: "--model" }, "Missing required --model flag");
  }

  return { kind, model, effort, token, json, full };
}

/** What the reviewer must read: the files changed since its last complete review, or everything. */
function reviewScope(fsImpl, { repoRoot, currentDir }, kind, prevReview, planFp, files, full) {
  const fullScope = (reason) => ({ mode: "full", reason });
  if (full) return fullScope("requested");
  if (!prevReview || prevReview.planFp !== planFp) return fullScope("first");

  const review = readReviewVerdict(fsImpl, currentDir, kind);
  if (review === null || review.verdict === "INCONCLUSIVE") return fullScope("inconclusive");
  if (!review.hasEvidence) return fullScope("no-evidence");

  // Recomputing the fingerprint also catches a snapshot with missing or edited entries, which would hide a change.
  const snap = readJsonCapped(fsImpl, path.join(currentDir, "reviews", `${kind}.files.json`));
  const before = new Map(Object.entries(snap?.files ?? {}));
  if (snap?.contentFp !== prevReview.contentFp || fpOfFiles(before) !== prevReview.contentFp) {
    return fullScope("no-snapshot");
  }

  const now = new Map(files);
  const changed = [...new Set([...before.keys(), ...now.keys()])].filter((p) => before.get(p) !== now.get(p)).sort();
  if (changed.length === 0) return fullScope("no-changes");
  const previous = toPosix(path.relative(repoRoot, path.join(currentDir, "reviews", `${kind}.prev.md`)));
  return { mode: "delta", changed, previous };
}

/** Checks the model of a reviewer; also used by `plan amend --propose`. */
export function pickReviewer({ paths, run, snapshot, model, effort, bundleRoot, fs: fsImpl }) {
  // Model allowlist (AC-6)
  const models = loadModels(bundleRoot);
  const list = modelList("reviewer", { plan: snapshotPlan(snapshot), models, paths, bundleRoot, fs: fsImpl });
  const entry = pickEntry(list, model, effort);
  if (entry === null) {
    fail(
      "E_MODEL_NOT_ALLOWED",
      { allowed: Array.isArray(list) ? list.map((e) => e.model) : [] },
      `Model "${model}" is not allowed for reviewer`
    );
  }

  // Smart model diversity (R-024): block if an unused reviewer model for the owner harness exists; else warn
  const builderSet = new Set();
  for (const t of Array.isArray(run.tasks) ? run.tasks : []) {
    if (
      t &&
      (t.role === "code-agent" || t.role === "docs-agent") &&
      t.state === "done" &&
      typeof t.model === "string"
    ) {
      builderSet.add(t.model);
    }
  }
  const builders = Array.from(builderSet);
  const warnings = [];
  const family = list.filter((e) => matchesModel(e, model));
  if (builders.some((b) => family.some((e) => matchesModel(e, b)))) {
    const harnessPrefix = `${run.owner?.harness ?? ""}:`;
    const unused = list.filter((e) => e.model.startsWith(harnessPrefix) && !builders.some((b) => matchesModel(e, b)));
    // The list names more models than one agy account may have, so ask agy before refusing.
    const available = unused.length > 0 && harnessPrefix === "agy:" ? agyModels() : null;
    const hasUnusedSameHarness = unused.some((e) => !available || available.some((m) => matchesModel(e, m)));
    if (hasUnusedSameHarness) {
      fail(
        "E_MODEL_DIVERSITY",
        { builders },
        "Reviewer model must differ from builder models"
      );
    }
    warnings.push({ kind: "model-diversity", builders });
  }
  return { effort: entry.effort ?? null, dispatch: dispatchFor(entry, { agySubagent: models.agySubagent }), warnings };
}

export async function start(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { kind, model, effort, token, full } = parseStartArgs(args);
    const paths = resolveRun(cwd, gitOpts);

    // 1. E_NO_RUN, E_NOT_OWNER, E_PAUSED
    const { run, snapshot } = loadActive(paths, token, { bundleRoot, fs: fsImpl });

    // 2. E_PLAN_CHANGED
    assertPlanUnchanged(paths, run, snapshot, { fs: fsImpl });

    // 2b. All tasks must be done before starting reviews (R-008)
    const openTasks = (Array.isArray(run.tasks) ? run.tasks : [])
      .filter((t) => t && t.state !== "done")
      .map((t) => t.id);
    if (openTasks.length > 0) {
      fail("E_TASKS_OPEN", { open: openTasks }, "All tasks must be done before starting a review");
    }

    // 2c. Per-review-kind retry cap (prevents infinite INCONCLUSIVE / reopen review loops)
    const caps = readRetryCaps(paths, { bundleRoot, fs: fsImpl, run });
    const prevReview = run.reviews?.[kind];
    const prevAttempts =
      typeof prevReview?.attempts === "number"
        ? prevReview.attempts
        : prevReview
          ? 1
          : 0;
    const prevInterrupted = prevReview?.interrupted ?? 0;
    // A resume after the last start, and no verdict: the session died during that review.
    const wasInterrupted =
      prevAttempts > 0 && // 0 after a reset by a human: a new count, not a retry
      prevInterrupted < MAX_INTERRUPTED &&
      Date.parse(run.owner.since) > Date.parse(prevReview.startedAt) &&
      readReviewVerdict(fsImpl, paths.currentDir, kind) === null &&
      isFull(readConfig(paths, { bundleRoot, fs: fsImpl }).config);
    if (!wasInterrupted && prevAttempts >= caps.maxReviewStarts) {
      fail(
        "E_ATTEMPTS_EXHAUSTED",
        { kind, attempts: prevAttempts, maxReviewStarts: caps.maxReviewStarts, ...capHint(paths, run, { bundleRoot, fs: fsImpl }) },
        `Review "${kind}" reached start limit (${caps.maxReviewStarts}); ask the human to run plan amend without --token, or abort`
      );
    }

    // 3. and 4. Model allowlist (AC-6) and diversity (R-024)
    const { effort: nextEffort, dispatch, warnings } = pickReviewer({ paths, run, snapshot, model, effort, bundleRoot, fs: fsImpl });

    // Snapshot & reset review file
    const files = hashFiles(paths.repoRoot, {
      excludeDirs: [paths.swarmDir, specDirOf(run), "docs/LESSONS.md"],
      ...gitOpts,
      ...(fsOverride ? { fs: fsImpl } : {})
    });
    const fp = fpOfFiles(files);
    const scope = reviewScope(fsImpl, paths, kind, prevReview, run.planFp, files, full);
    const startedAt = now().toISOString();
    const nextAttempts = wasInterrupted ? prevAttempts : prevAttempts + 1;
    const interrupted = wasInterrupted ? prevInterrupted + 1 : prevInterrupted;
    const nextRun = {
      ...run,
      reviews: {
        ...run.reviews,
        [kind]: {
          planFp: run.planFp,
          contentFp: fp,
          model,
          effort: nextEffort,
          startedAt,
          attempts: nextAttempts,
          ...(interrupted > 0 ? { interrupted } : {})
        }
      }
    };
    const reviewsDir = path.join(paths.currentDir, "reviews");
    fsImpl.mkdirSync(reviewsDir, { recursive: true });
    const verdictFile = path.join(reviewsDir, `${kind}.md`);
    const prevFile = path.join(reviewsDir, `${kind}.prev.md`);
    const snapshotFile = path.join(reviewsDir, `${kind}.files.json`);

    // Clear the verdict before writeRun, so a start that stops halfway never binds an old PASS to new code.
    const prevText = scope.mode === "delta" ? fsImpl.readFileSync(verdictFile, "utf8") : null;
    fsImpl.rmSync(snapshotFile, { force: true });
    const snapshotText = JSON.stringify({ contentFp: fp, files: Object.fromEntries(files) });
    if (Buffer.byteLength(snapshotText, "utf8") <= MAX_FILE_BYTES) {
      fsImpl.writeFileSync(snapshotFile, snapshotText, "utf8");
    }
    fsImpl.writeFileSync(verdictFile, "", "utf8");

    writeRun(paths, nextRun, run.rev, { bundleRoot });

    // Only the start that won the rev check may touch the previous verdict.
    fsImpl.rmSync(prevFile, { force: true });
    if (prevText !== null) fsImpl.writeFileSync(prevFile, prevText, "utf8");

    const workerRoles = [...new Set((Array.isArray(run.tasks) ? run.tasks : []).map((t) => t.role))];
    const skills = reviewSkills(paths, REVIEW_KIND_TO_ROLE[kind], workerRoles, {
      bundleRoot,
      fs: fsImpl,
      spawn,
      base: run.base ?? null
    });
    // The reviewer reads this file itself: live orchestrators dropped or reworded the list.
    const skillsFile = path.join(paths.currentDir, "orchestrator", `skills-${kind}.json`);
    fsImpl.rmSync(skillsFile, { force: true });
    if (skills) {
      fsImpl.mkdirSync(path.dirname(skillsFile), { recursive: true });
      fsImpl.writeFileSync(skillsFile, `${JSON.stringify(skills, null, 2)}\n`, "utf8");
    }

    return {
      exitCode: 0,
      result: envelope({
        kind,
        scope,
        ...(skills ? { skills } : {}),
        effort: nextEffort,
        dispatch,
        contentFp: fp,
        attempts: nextAttempts,
        warnings
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
