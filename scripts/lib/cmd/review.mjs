import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SwarmError, envelope, exitFor, fail, parseFlags, readRetryCaps } from "./common.mjs";
import { assertPlanUnchanged, loadActive, snapshotPlan } from "./guards.mjs";
import { contentFp } from "../git.mjs";
import { dispatchFor, loadModels, pickEntry } from "../models.mjs";
import { specDirOf } from "../perm.mjs";
import { resolveRun, writeRun } from "../run.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const VALID_KINDS = new Set(["spec", "quality", "ui", "security"]);

function parseStartArgs(args) {
  const { flags, positionals } = parseFlags(args, {
    value: ["--model", "--effort", "--token"],
    allowEmpty: ["--token"],
    maxPositionals: 1
  });
  const kind = positionals[0];
  const { model, effort, token, json } = flags;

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

  return { kind, model, effort, token, json };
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
    const { kind, model, effort, token } = parseStartArgs(args);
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
    const caps = readRetryCaps(paths, { bundleRoot, fs: fsImpl });
    const prevReview = run.reviews?.[kind];
    const prevAttempts =
      typeof prevReview?.attempts === "number"
        ? prevReview.attempts
        : prevReview
          ? 1
          : 0;
    if (prevAttempts >= caps.maxReviewStarts) {
      fail(
        "E_ATTEMPTS_EXHAUSTED",
        { kind, attempts: prevAttempts, maxReviewStarts: caps.maxReviewStarts },
        `Review "${kind}" reached start limit (${caps.maxReviewStarts}); escalate to human or amend plan`
      );
    }

    // 3. Model allowlist (AC-6)
    const models = loadModels(bundleRoot);
    const snapPlan = snapshotPlan(snapshot);
    const list = snapPlan?.models?.reviewer ?? models.reviewer;
    const entry = pickEntry(list, model, effort);
    if (entry === null) {
      fail(
        "E_MODEL_NOT_ALLOWED",
        { allowed: Array.isArray(list) ? list.map((e) => e.model) : [] },
        `Model "${model}" is not allowed for reviewer`
      );
    }
    const nextEffort = entry.effort ?? null;
    const dispatch = dispatchFor(entry, { agySubagent: models.agySubagent });

    // 4. Smart model diversity (R-024): block if an unused reviewer model for the owner harness exists; else warn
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
    if (builders.includes(model)) {
      const harnessPrefix = `${run.owner?.harness ?? ""}:`;
      const hasUnusedSameHarness =
        Array.isArray(list) &&
        list.some(
          (e) =>
            typeof e?.model === "string" &&
            e.model.startsWith(harnessPrefix) &&
            !builderSet.has(e.model)
        );
      if (hasUnusedSameHarness) {
        fail(
          "E_MODEL_DIVERSITY",
          { builders },
          "Reviewer model must differ from builder models"
        );
      }
      warnings.push({ kind: "model-diversity", builders });
    }

    // Snapshot & reset review file
    const fp = contentFp(paths.repoRoot, {
      excludeDirs: [paths.swarmDir, specDirOf(run), "docs/LESSONS.md"],
      ...gitOpts,
      ...(fsOverride ? { fs: fsImpl } : {})
    });
    const startedAt = now().toISOString();
    const nextAttempts = prevAttempts + 1;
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
          attempts: nextAttempts
        }
      }
    };
    const reviewsDir = path.join(paths.currentDir, "reviews");
    fsImpl.mkdirSync(reviewsDir, { recursive: true });
    fsImpl.writeFileSync(path.join(reviewsDir, `${kind}.md`), "", "utf8");

    writeRun(paths, nextRun, run.rev, { bundleRoot });

    return {
      exitCode: 0,
      result: envelope({ kind, effort: nextEffort, dispatch, contentFp: fp, attempts: nextAttempts, warnings })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
