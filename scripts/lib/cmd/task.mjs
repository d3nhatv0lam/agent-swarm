import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readReviewVerdict } from "../evidence.mjs";
import { contentFp, head } from "../git.mjs";
import { dispatchFor, loadModels, matchesModel, modelList, pickEntry } from "../models.mjs";
import { specDirOf } from "../perm.mjs";
import { RUN_FILE_RESERVE, resolveRun, writeRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { SwarmError, envelope, capHint, exitFor, fail as throwFail, parseFlags, readRetryCaps } from "./common.mjs";
import { assertPlanUnchanged, diffGate, findTask, loadActive, requiredReviews, snapshotPlan } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const VALID_EXITS = new Set(["quota", "model-unavailable", "error"]);

function parseStartArgs(args = []) {
  const { flags, positionals } = parseFlags(args, {
    value: ["--model", "--effort", "--token"],
    allowEmpty: ["--token"],
    maxPositionals: 1
  });
  const id = positionals[0];
  const { model, effort, token } = flags;

  if (!id) {
    throwFail("E_USAGE", { arg: "id" }, "Missing required task id");
  }
  if (!model) {
    throwFail("E_USAGE", { flag: "--model" }, "Missing required --model <model>");
  }

  return { id, model, effort, token };
}

function parseDoneArgs(args = []) {
  const { flags, positionals } = parseFlags(args, {
    value: ["--token"],
    allowEmpty: ["--token"],
    maxPositionals: 1
  });
  const id = positionals[0];
  const { token } = flags;

  if (!id) {
    throwFail("E_USAGE", { arg: "id" }, "Missing required task id");
  }

  return { id, token };
}

function parseFailArgs(args = []) {
  const { flags, positionals } = parseFlags(args, {
    value: ["--exit", "--token"],
    allowEmpty: ["--token"],
    maxPositionals: 1
  });
  const id = positionals[0];
  const exitKind = flags.exit;

  if (!id) {
    throwFail("E_USAGE", { arg: "id" }, "Missing required task id");
  }
  if (!VALID_EXITS.has(exitKind)) {
    throwFail(
      "E_USAGE",
      { flag: "--exit", exit: exitKind ?? null },
      "Invalid or missing --exit <quota|model-unavailable|error>"
    );
  }

  return { id, exitKind, token: flags.token };
}

function parseReopenArgs(args = []) {
  const { flags, positionals } = parseFlags(args, {
    value: ["--reason", "--token"],
    allowEmpty: ["--token"],
    maxPositionals: 1
  });
  const id = positionals[0];
  if (!id) {
    throwFail("E_USAGE", { arg: "id" }, "Missing required task id");
  }
  const reason = typeof flags.reason === "string" && flags.reason.trim().length > 0
    ? flags.reason.trim()
    : undefined;
  return { id, reason, token: flags.token };
}

export async function start(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsImpl,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { id, model, effort, token } = parseStartArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run, snapshot } = loadActive(paths, token, { bundleRoot, fs: fsImpl });
    assertPlanUnchanged(paths, run, snapshot, { fs: fsImpl });

    const task = findTask(run, id);
    if (task.state === "done") {
      throwFail("E_BAD_TASK_STATE", { task: id, state: task.state }, "Task is already done");
    }
    if (task.state === "blocked") {
      throwFail(
        "E_ATTEMPTS_EXHAUSTED",
        { task: id, attempts: task.attempts, ...capHint(paths, run, { bundleRoot, fs: fsImpl }) },
        "Task is blocked after failed attempts"
      );
    }

    const open = (task.deps ?? []).filter(
      (depId) => run.tasks.find((t) => t.id === depId)?.state !== "done"
    );
    if (open.length > 0) {
      throwFail("E_DEPS_OPEN", { open }, "Task has unfinished dependencies");
    }

    const models = loadModels(bundleRoot);
    // After an escalation, what already went wrong gets the stronger models.
    const heavy =
      run.escalated !== undefined &&
      task.history.some(
        (h) =>
          (h.event === "fail" && h.exit === "error") ||
          (h.event === "reopen" && Date.parse(h.at) > Date.parse(run.escalated.at))
      );
    const weight = heavy ? "heavy" : task.weight;
    const list = modelList(weight, { plan: snapshotPlan(snapshot), models, paths, bundleRoot, fs: fsImpl });
    const entry = pickEntry(list, model, effort);
    if (entry === null) {
      throwFail(
        "E_MODEL_NOT_ALLOWED",
        { allowed: Array.isArray(list) ? list.map((e) => e.model) : [] },
        `Model "${model}" is not allowed for weight "${weight}"`
      );
    }

    const nextEffort = entry.effort ?? null;
    const warnings = [];
    const used = task.history.flatMap((h) => (typeof h.model === "string" ? [h.model] : []));
    if (heavy && used.includes(model)) {
      const unused = list
        .filter((e) => e.model.startsWith(`${run.owner.harness}:`) && !used.some((m) => matchesModel(e, m)))
        .map((e) => e.model);
      if (unused.length > 0) warnings.push({ kind: "model-reused", unused });
    }
    const histEntry = { at: now().toISOString(), event: "start", model };
    const nextTasks = run.tasks.map((t) =>
      t.id === id
        ? {
            ...t,
            state: "running",
            model,
            effort: nextEffort,
            history: [...t.history, histEntry]
          }
        : t
    );

    writeRun(paths, { ...run, tasks: nextTasks }, run.rev, { bundleRoot });
    const dispatch = dispatchFor(entry, { agySubagent: models.agySubagent });
    return {
      exitCode: 0,
      result: envelope({ task: id, model, effort: nextEffort, dispatch, ...(warnings.length > 0 ? { warnings } : {}) })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function done(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsImpl,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { id, token } = parseDoneArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run, snapshot } = loadActive(paths, token, { bundleRoot, fs: fsImpl });
    assertPlanUnchanged(paths, run, snapshot, { fs: fsImpl });

    const task = findTask(run, id);
    if (task.state !== "running") {
      throwFail("E_BAD_TASK_STATE", { task: id, state: task.state }, "Task must be running");
    }

    const curHead = head(paths.repoRoot, gitOpts);
    if (curHead !== run.base) {
      throwFail("E_HEAD_MOVED", { base: run.base, head: curHead }, "HEAD moved from run base");
    }

    const { strays, byTask, hashFn } = diffGate(paths, run, { fs: fsImpl, gitOpts });
    if (strays.length > 0) {
      throwFail("E_OUT_OF_SCOPE", { paths: strays }, "Out-of-scope or tampered paths detected");
    }

    const owned = byTask[id] ?? [];
    const files = Object.fromEntries(owned.map((p) => [p, hashFn(p)]));

    const histEntry = {
      at: now().toISOString(),
      event: "done",
      ...(typeof task.model === "string" ? { model: task.model } : {})
    };
    const nextTasks = run.tasks.map((t) => {
      if (t.id !== id) return t;
      const { leftover: _used, ...rest } = t;
      return { ...rest, state: "done", files, history: [...t.history, histEntry] };
    });

    writeRun(paths, { ...run, tasks: nextTasks }, run.rev, { bundleRoot, reserve: owned.length > 0 ? RUN_FILE_RESERVE : 0 });
    return {
      exitCode: 0,
      result: envelope({ task: id, files: owned.length })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function fail(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsImpl,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { id, exitKind, token } = parseFailArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run } = loadActive(paths, token, { bundleRoot, fs: fsImpl });

    const task = findTask(run, id);
    if (task.state !== "running") {
      throwFail("E_BAD_TASK_STATE", { task: id, state: task.state }, "Task must be running");
    }

    const caps = readRetryCaps(paths, { bundleRoot, fs: fsImpl, run });
    let attempts = task.attempts;
    let quotaRetries = task.quotaRetries;
    let state;
    if (exitKind === "error") {
      attempts = task.attempts + 1;
      state = attempts >= caps.maxAttempts ? "blocked" : "failed";
    } else {
      quotaRetries = task.quotaRetries + 1;
      state = quotaRetries >= caps.maxQuotaRetries ? "blocked" : "failed";
    }

    // `fail` is the way out of a broken attempt, so it must work even when the diff or a file cannot be read.
    // Without hashes, other tasks are refused until this one runs again.
    let leftover = {};
    const warnings = [];
    const dropped = (err) => warnings.push({ kind: "leftover-not-recorded", message: `Other tasks are refused until "${id}" runs again${state === "blocked" ? ` (a human must run \`plan amend --reset-task ${id}\` first)` : ""}: ${err?.message}` });
    try {
      const { byTask, hashFn } = diffGate(paths, run, { fs: fsImpl, gitOpts });
      leftover = Object.fromEntries((byTask[id] ?? []).map((p) => [p, hashFn(p)]));
    } catch (err) {
      dropped(err);
    }

    const histEntry = {
      at: now().toISOString(),
      event: "fail",
      ...(typeof task.model === "string" ? { model: task.model } : {}),
      exit: exitKind
    };
    const write = (left, reserve) =>
      writeRun(
        paths,
        {
          ...run,
          tasks: run.tasks.map((t) =>
            t.id === id
              ? { ...t, state, attempts, quotaRetries, leftover: left, history: [...t.history, histEntry] }
              : t
          )
        },
        run.rev,
        { bundleRoot, reserve }
      );
    try {
      write(leftover, Object.keys(leftover).length > 0 ? RUN_FILE_RESERVE : 0);
    } catch (err) {
      if (err?.code !== "E_OUT_OF_SCOPE") throw err;
      write({}); // too many files to record
      dropped(err);
    }
    return {
      exitCode: 0,
      result: envelope({
        task: id,
        state,
        attempts,
        quotaRetries,
        ...(state === "blocked" ? capHint(paths, run, { bundleRoot, fs: fsImpl }) : {}),
        ...(warnings.length > 0 ? { warnings } : {})
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

/**
 * Once `spec` has passed on the present files, the required reviews that still have no verdict on them.
 * Fixing one review before the others have looked costs a reopen per review. A kind at its start limit cannot give a verdict.
 */
function pendingReviews(paths, run, caps, { bundleRoot, fs: fsOverride, gitOpts }) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  if (run.tasks.some((t) => t.state !== "done")) return [];
  const verdict = (kind) => readReviewVerdict(fsImpl, paths.currentDir, kind)?.verdict;
  if (!run.reviews?.spec || verdict("spec") !== "PASS") return [];
  const now = contentFp(paths.repoRoot, {
    excludeDirs: [paths.swarmDir, specDirOf(run), "docs/LESSONS.md"],
    ...gitOpts,
    ...(fsOverride ? { fs: fsImpl } : {})
  });
  const current = (kind) => run.reviews[kind]?.planFp === run.planFp && run.reviews[kind].contentFp === now;
  if (!current("spec")) return [];
  const { config } = readConfig(paths, { bundleRoot, fs: fsImpl });
  const { changed } = diffGate(paths, run, { fs: fsOverride, gitOpts });
  return requiredReviews(run, changed, config).filter(
    (kind) => !(current(kind) && verdict(kind)) && (run.reviews[kind]?.attempts ?? 0) < caps.maxReviewStarts
  );
}

export async function reopen(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsImpl,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { id, reason, token } = parseReopenArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run, snapshot } = loadActive(paths, token, { bundleRoot, fs: fsImpl });
    assertPlanUnchanged(paths, run, snapshot, { fs: fsImpl });

    const task = findTask(run, id);
    if (task.state !== "done") {
      throwFail("E_BAD_TASK_STATE", { task: id, state: task.state }, "Task must be done to reopen");
    }

    const caps = readRetryCaps(paths, { bundleRoot, fs: fsImpl, run });
    const prevReopens = typeof task.reopens === "number" ? task.reopens : 0;
    if (prevReopens >= caps.maxReopens) {
      throwFail(
        "E_ATTEMPTS_EXHAUSTED",
        { task: id, reopens: prevReopens, maxReopens: caps.maxReopens, ...capHint(paths, run, { bundleRoot, fs: fsImpl }) },
        `Task "${id}" reached reopen limit (${caps.maxReopens}); ask the human to run plan amend without --token, or abort`
      );
    }

    const pending = pendingReviews(paths, run, caps, { bundleRoot, fs: fsImpl, gitOpts });
    if (pending.length > 0) {
      const text = `finish these reviews on the present version first, then fix all findings together: ${pending.join(", ")}`;
      throwFail("E_REVIEW_INVALID", { task: id, pending, hint: text }, `Reopen refused: ${text}`);
    }

    const nextReopens = prevReopens + 1;
    const histEntry = {
      at: now().toISOString(),
      event: "reopen",
      ...(reason ? { reason } : {})
    };
    const nextTasks = run.tasks.map((t) => {
      if (t.id !== id) return t;
      const reopened = {
        ...t,
        state: "pending",
        reopens: nextReopens,
        leftover: t.files ?? {},
        history: [...t.history, histEntry]
      };
      delete reopened.files;
      return reopened;
    });

    writeRun(paths, { ...run, tasks: nextTasks }, run.rev, { bundleRoot });
    return {
      exitCode: 0,
      result: envelope({
        task: id,
        state: "pending",
        reopens: nextReopens,
        ...(reason ? { reason } : {})
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
