#!/usr/bin/env node
/**
 * resume: read-only reconciler and Resume Brief generator (C-10, C-11).
 * Usage: node scripts/resume.mjs [--repo <dir>] [--json]
 * Exit: 0 resumable/brief printed · 2 nothing to resume · 1 usage error.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { matchesAny, toPosix } from "./lib/glob.mjs";
import {
  computeReviewFingerprint,
  isUiReviewRequired,
  listChangedPaths,
  measureReviewDiff,
  readReviewFile,
  resolveBaseCommit
} from "./lib/review.mjs";
import {
  ACTIVE_LINE,
  CLOSED_LINE,
  extractBaseCommit,
  extractSourcePlan,
  loadState,
  parseCheckpoint,
  resolveSwarmDir
} from "./lib/state.mjs";

const REVIEW_KINDS = ["spec", "quality", "ui"];
const MAX_OUT_OF_LANE = 5;

const NEXT_NO_RUN = "No run state. For a task folder run: node <bundle>/scripts/check-task.mjs --task <folder>";
const NEXT_CLOSED = "Run is CLOSED: write boundary handover + TASK.md, then node <bundle>/scripts/archive-run.mjs";
const NEXT_NOT_ACTIVE = "Run is not ACTIVE: finish Phase 0, then set Status: ACTIVE after human approval";
const NEXT_RECONSTRUCT = "Reconstruct .swarm/CHECKPOINT.md from inbox.md and git diff before continuing";
const NEXT_RERUN_REVIEWS = "Re-run Phase 2.5 reviews: fingerprint changed";

function readTextOrNull(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function computeReviews(repoRoot) {
  const fp = computeReviewFingerprint(repoRoot);
  const reviews = {};
  for (const kind of REVIEW_KINDS) {
    const r = readReviewFile(repoRoot, kind);
    if (!r.exists) {
      reviews[kind] = "MISSING";
    } else if (!r.parsed?.valid) {
      reviews[kind] = "INVALID";
    } else if (fp.ok && r.parsed.reviewedDiff === fp.fingerprint) {
      reviews[kind] = "FRESH";
    } else {
      reviews[kind] = "STALE";
    }
  }
  return reviews;
}

function collectLaneOwns(roles) {
  const owns = new Set();
  const roleMap = roles?.roles;
  if (roleMap && typeof roleMap === "object" && !Array.isArray(roleMap)) {
    for (const entry of Object.values(roleMap)) {
      if (!entry || !Array.isArray(entry.owns)) continue;
      for (const glob of entry.owns) {
        if (typeof glob === "string") owns.add(glob);
      }
    }
  }
  return [...owns];
}

/**
 * Reconciles current swarm run state in `repoRoot` without writing any file.
 * Returns the exact 11 C-11 (amended) keys.
 */
export function buildResume(repoRoot, { now = new Date() } = {}) {
  void now;
  const state = loadState(repoRoot);
  const memory = state.memory;
  const sourcePlan = extractSourcePlan(memory);
  const baseCommit = extractBaseCommit(memory);
  const reviews = computeReviews(repoRoot);

  if (memory === null) {
    return {
      active: false,
      paused: false,
      runState: null,
      phase: null,
      taskId: null,
      planId: null,
      sourcePlan,
      baseCommit,
      reviews,
      driftWarnings: [],
      nextAction: NEXT_NO_RUN
    };
  }

  const active = Boolean(state.active || ACTIVE_LINE.test(memory));
  if (!active) {
    const closed = CLOSED_LINE.test(memory);
    return {
      active: false,
      paused: false,
      runState: null,
      phase: null,
      taskId: null,
      planId: null,
      sourcePlan,
      baseCommit,
      reviews,
      driftWarnings: [],
      nextAction: closed ? NEXT_CLOSED : NEXT_NOT_ACTIVE
    };
  }

  const cpText = readTextOrNull(path.join(state.swarmDir, "CHECKPOINT.md"));
  const cp = cpText === null ? null : parseCheckpoint(cpText);
  const paused = state.paused;
  const runState = cp?.runState ?? null;
  const phase = cp?.phase ?? null;
  const taskId = cp?.taskId ?? null;
  const planId = cp?.planId ?? null;

  const driftWarnings = [];
  let hasMissingCheckpoint = false;
  let hasStaleRequiredReview = false;

  if (cpText === null) {
    hasMissingCheckpoint = true;
    driftWarnings.push("CHECKPOINT.md missing while ACTIVE");
  }

  if (!resolveBaseCommit(repoRoot, baseCommit).ok) {
    driftWarnings.push(`Base Commit unresolvable: ${baseCommit ?? "(missing)"}`);
  }

  if (planId && sourcePlan) {
    const sourcePlanBase = path.posix.basename(toPosix(sourcePlan), ".md");
    if (planId !== sourcePlanBase) {
      driftWarnings.push(`Plan-Id mismatch: checkpoint ${planId} vs Source Plan ${sourcePlanBase}`);
    }
  }

  const changed = listChangedPaths(repoRoot);

  if (phase === "4") {
    const requiredKinds = ["spec"];
    if (measureReviewDiff(repoRoot, { config: state.config }).qualityRequired) {
      requiredKinds.push("quality");
    }
    if (isUiReviewRequired(changed, state.config)) {
      requiredKinds.push("ui");
    }
    const nonFresh = requiredKinds
      .filter((kind) => reviews[kind] !== "FRESH")
      .map((kind) => `${kind}=${reviews[kind]}`);
    if (nonFresh.length > 0) {
      hasStaleRequiredReview = true;
      driftWarnings.push(`Phase 4 with non-FRESH required review: ${nonFresh.join(", ")}`);
    }
  }

  if (runState === "PAUSED_HANDOFF" && !paused) {
    driftWarnings.push(`PAUSED_HANDOFF without valid .swarm/handovers/${planId ?? "None"}-pause.md`);
  }

  if (changed.available) {
    const owns = collectLaneOwns(state.roles);
    const out = changed.paths.filter((p) => !matchesAny(p, owns));
    if (out.length > 0) {
      const shown = out.slice(0, MAX_OUT_OF_LANE).join(", ");
      const more = out.length > MAX_OUT_OF_LANE ? ` (+${out.length - MAX_OUT_OF_LANE} more)` : "";
      driftWarnings.push(`Changes outside every lane: ${shown}${more}`);
    }
  }

  const nextAction = hasMissingCheckpoint
    ? NEXT_RECONSTRUCT
    : hasStaleRequiredReview
      ? NEXT_RERUN_REVIEWS
      : cp?.nextAction ?? NEXT_RECONSTRUCT;

  return {
    active: true,
    paused,
    runState,
    phase,
    taskId,
    planId,
    sourcePlan,
    baseCommit,
    reviews,
    driftWarnings,
    nextAction
  };
}

export function resumeExitCode(_result, memoryPresent) {
  return memoryPresent ? 0 : 2;
}

function parseArgs(argv) {
  let repo = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--repo") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --repo" };
      repo = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  return { repo, json, error: null };
}

function formatHuman(result, runLabel) {
  const runParts = [`Run: ${runLabel}`];
  if (result.paused) runParts[0] += " (paused)";
  if (result.runState) runParts[0] += ` · ${result.runState}`;

  const lines = [
    "Resume Brief",
    runParts[0],
    `Phase: ${result.phase ?? "-"}`,
    `Plan: ${result.planId ?? "-"} (${result.sourcePlan ?? "-"})`,
    `Base: ${result.baseCommit ?? "-"}`,
    `Reviews: spec=${result.reviews.spec} quality=${result.reviews.quality} ui=${result.reviews.ui}`,
    `Drift: ${result.driftWarnings.length === 0 ? "none" : result.driftWarnings.length}`
  ];
  for (const warning of result.driftWarnings) {
    lines.push(`  - ${warning}`);
  }
  lines.push(`Next: ${result.nextAction}`);
  return `${lines.join("\n")}\n`;
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`Usage: resume [--repo <dir>] [--json] (${parsed.error})\n`);
    return 1;
  }
  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  const memory = readTextOrNull(path.join(resolveSwarmDir(repoRoot), "SHARED_MEMORY.md"));
  const memoryPresent = memory !== null;
  const result = buildResume(repoRoot);
  if (parsed.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const runLabel = !memoryPresent
      ? "NONE"
      : result.active
        ? "ACTIVE"
        : CLOSED_LINE.test(memory)
          ? "CLOSED"
          : "NOT_ACTIVE";
    stdout.write(formatHuman(result, runLabel));
  }
  return resumeExitCode(result, memoryPresent);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runCli();
}
