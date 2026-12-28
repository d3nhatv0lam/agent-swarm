import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_FILE_BYTES,
  SwarmError,
  checkToken,
  envelope,
  exitFor,
  fail,
  parseFlags,
  planDirAbs,
  readJsonCapped
} from "./common.mjs";
import { assertNotParking, snapshotPlan } from "./guards.mjs";
import { approveTexts, contractName, isFull } from "../baseline.mjs";
import { changesBetween, show } from "../config-edit.mjs";
import { confirmHuman } from "../human.mjs";
import { checkPlan, loadTestGlobs } from "../plancheck.mjs";
import { specDirOf } from "../perm.mjs";
import { readRun, resolveRun, writeRun } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function parseArgs(args) {
  const { flags } = parseFlags(args, {
    value: ["--reason", "--token"],
    repeatable: ["--reset-task"],
    allowEmpty: ["--token"],
    maxPositionals: 0
  });

  const rawReason = flags.reason;
  if (typeof rawReason !== "string" || rawReason.trim().length === 0) {
    fail("E_USAGE", { missing: "--reason" }, "Missing or empty --reason option");
  }

  return {
    reason: rawReason.trim(),
    resetTasks: flags["reset-task"],
    token: flags.token,
    json: flags.json
  };
}

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeReadCacheFs(fsImpl) {
  const lstatCache = new Map();
  const realpathCache = new Map();
  const readCache = new Map();

  function cached(map, key, fn) {
    if (map.has(key)) {
      const entry = map.get(key);
      if (!entry.ok) throw entry.err;
      return entry.val;
    }
    try {
      const val = fn();
      map.set(key, { ok: true, val });
      return val;
    } catch (err) {
      map.set(key, { ok: false, err });
      throw err;
    }
  }

  return {
    ...fsImpl,
    lstatSync(p, opts) {
      if (opts !== undefined) return fsImpl.lstatSync(p, opts);
      return cached(lstatCache, path.resolve(String(p)), () => fsImpl.lstatSync(p));
    },
    realpathSync(p, opts) {
      if (opts !== undefined) return fsImpl.realpathSync(p, opts);
      return cached(realpathCache, path.resolve(String(p)), () => fsImpl.realpathSync(p));
    },
    readFileSync(p, opts) {
      const isUtf8 = opts === "utf8" || opts === "utf-8";
      if (!isUtf8) return fsImpl.readFileSync(p, opts);
      return cached(readCache, path.resolve(String(p)), () => fsImpl.readFileSync(p, "utf8"));
    }
  };
}

// Hashes already-read plan bytes for a single-read amend; must stay identical to planFp (contract C-03).
function hashPlanContents(rawPlanJson, rawPlanMd, contractPaths, contractsMap) {
  const uniqueSorted = Array.from(new Set(contractPaths ?? [])).sort(compareCodePoint);
  const hash = crypto.createHash("sha256");
  hash.update(`${lf(rawPlanJson)}\0${lf(rawPlanMd)}`, "utf8");
  for (const cp of uniqueSorted) {
    hash.update(`\0${cp}\0${lf(contractsMap[cp])}`, "utf8");
  }
  return `sha256:${hash.digest("hex")}`;
}

export function lf(s) {
  return String(s ?? "").replace(/\r\n/g, "\n");
}

function canonicalize(v) {
  if (Array.isArray(v)) {
    return v.map(canonicalize);
  }
  if (v !== null && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) {
        out[k] = canonicalize(v[k]);
      }
    }
    return out;
  }
  return v;
}

function canonical(v) {
  return JSON.stringify(canonicalize(v));
}

const byId = (list, valueOf) => Object.fromEntries((list ?? []).map((x) => [x.id, valueOf(x)]));

function listChanges(before, after, label) {
  const [a, b] = [before ?? [], after ?? []].map(canonicalize);
  const [aIds, bIds] = [a, b].map((list) => list.map((x) => x.id));
  // A repeated id (allowed for invariants) would hide an entry from a comparison by id.
  if ([aIds, bIds].some((ids) => new Set(ids).size < ids.length)) return changesBetween(a, b, label);
  const changes = changesBetween(byId(a, (x) => x), byId(b, (x) => x), label);
  const common = (ids, others) => canonical(ids.filter((id) => others.includes(id)));
  if (common(aIds, bIds) !== common(bIds, aIds)) changes.push(`${label}: order changed`);
  return changes;
}

// Keyed by task id, so moving a list to another task is a change too.
const packagesByTask = (plan) => byId((plan.tasks ?? []).filter((t) => t.packages), (t) => t.packages);

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export const STALE_COPY = "the stored copy of the approved plan is missing or out of date, so the changes cannot be compared; read the whole plan";

/** Whether the text in `plan.snapshot.json` has this fingerprint. `start` stores no `planFp`, only `plan amend` does. */
export function storedFits(snapshot, fp) {
  const plan = isMap(snapshot) ? snapshotPlan(snapshot) : null;
  if (!plan || (snapshot.planFp !== undefined && snapshot.planFp !== fp)) return false;
  return hashPlanContents(snapshot.planJson, snapshot.planMd, plan.contracts, snapshot.contracts ?? {}) === fp;
}

/** The files of a plan, named as in the baseline: `{ "plans/<id>/plan.json": text, ... }`. */
export const planTexts = (planId, { planJson, planMd, contracts }, planObj) => ({
  [`plans/${planId}/plan.json`]: planJson,
  [`plans/${planId}/plan.md`]: planMd,
  ...Object.fromEntries((planObj.contracts ?? []).map((cp) => [contractName(cp), contracts[cp]]))
});

/** The changes of the entries that were there before, without the new ones. */
const lostFrom = (before, after, label) => {
  const ids = new Set((before ?? []).map((x) => x.id));
  return listChanges(before, (after ?? []).filter((x) => ids.has(x.id)), label);
};

/**
 * One line per change: `changes` need a human, or with autonomy "full" a reviewer; `forbidden` always need a human.
 * Whether another plan uses a changed contract is not checked here.
 */
export function riskyChanges(run, snapshot, planObj, newContracts, { fits } = {}) {
  const oldPlan = isMap(snapshot) ? snapshotPlan(snapshot) : null;
  const amendedBefore = Array.isArray(run.amendments) && run.amendments.length > 0;
  const fpFits = fits ?? (typeof snapshot?.planFp === "string" ? snapshot.planFp === run.planFp : !amendedBefore);
  if (!oldPlan || !fpFits) {
    return {
      changes: [STALE_COPY, ...Object.entries(packagesByTask(planObj)).map(([id, list]) => `packages.${id} ${show(list)}`)],
      forbidden: [STALE_COPY]
    };
  }

  const between = (a, b, label) => changesBetween(canonicalize(a), canonicalize(b), label);
  const oldContracts = isMap(snapshot.contracts) ? snapshot.contracts : {};
  const oldList = oldPlan.contracts ?? [];
  const newList = planObj.contracts ?? [];
  const [oldReviews, newReviews] = [oldPlan, planObj].map((p) => p.reviews ?? ["spec", "quality"]);
  const packages = between(packagesByTask(oldPlan), packagesByTask(planObj), "packages");
  const verify = between(oldPlan.verify, planObj.verify, "verify");
  const models = between(oldPlan.models, planObj.models, "models");
  const newNames = newList.map(contractName);
  return {
    changes: [
      ...listChanges(oldPlan.acs, planObj.acs, "acs"),
      ...packages,
      ...listChanges(oldPlan.invariants, planObj.invariants, "invariants"),
      ...between(oldReviews, newReviews, "reviews"),
      ...verify,
      ...models,
      ...between(oldList, newList, "contracts"),
      ...newList
        .filter((cp) => oldList.includes(cp) && (!Object.hasOwn(oldContracts, cp) || lf(oldContracts[cp]) !== lf(newContracts[cp])))
        .map((cp) => `contract ${show(cp)}: content changed`)
    ],
    forbidden: [
      ...lostFrom(oldPlan.acs, planObj.acs, "acs"),
      ...packages,
      ...lostFrom(oldPlan.invariants, planObj.invariants, "invariants"),
      ...oldReviews.filter((k) => !newReviews.includes(k)).map((k) => `reviews: ${show(k)} removed`),
      ...verify,
      ...models,
      ...oldList.filter((cp) => !newNames.includes(contractName(cp))).map((cp) => `contract ${show(cp)}: removed`)
    ]
  };
}

export function writeSnapshotAtomic(fsImpl, snapshotPath, snapshotObj) {
  const tmpPath = `${snapshotPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const content = `${JSON.stringify(snapshotObj, null, 2)}\n`;
  try {
    const fd = fsImpl.openSync(tmpPath, "wx");
    try {
      fsImpl.writeFileSync(fd, content, "utf8");
      fsImpl.fsyncSync(fd);
    } finally {
      fsImpl.closeSync(fd);
    }
    fsImpl.renameSync(tmpPath, snapshotPath);
  } catch (err) {
    try {
      fsImpl.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

/** Reads and checks the plan files, each once. With `checkTasks`, the plan must keep every task that has started. */
export function readPlan(paths, run, { bundleRoot, fs: fsImpl, checkTasks = true }) {
  const absPlanDir = planDirAbs(paths, run, fsImpl);
  const schemas = loadSchemas(bundleRoot);
  const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
  const cachedFs = makeReadCacheFs(fsImpl);

  const checkRes = checkPlan(absPlanDir, { schemas, testGlobs, fs: cachedFs });
  if (checkRes.errors.some((e) => e.kind === "schema" || e.kind === "missing")) {
    fail("E_PLAN_INVALID", { errors: checkRes.errors }, "Plan validation failed");
  }

  const planJson = cachedFs.readFileSync(path.join(absPlanDir, "plan.json"), "utf8");
  const planObj = JSON.parse(planJson);
  if (checkTasks) assertTasksKept(run, planObj);
  if (checkRes.errors.length > 0) {
    fail("E_PLAN_INVALID", { errors: checkRes.errors }, "Plan validation failed");
  }

  const planMd = cachedFs.readFileSync(path.join(absPlanDir, "plan.md"), "utf8");
  const contractPaths = Array.isArray(planObj.contracts) ? planObj.contracts : [];
  const contracts = {};
  if (contractPaths.length > 0) {
    const specReal = cachedFs.realpathSync(path.resolve(absPlanDir, "..", ".."));
    for (const cp of contractPaths) {
      const real = cachedFs.realpathSync(path.resolve(specReal, cp));
      try {
        contracts[cp] = cachedFs.readFileSync(real, "utf8");
      } catch {
        fail(
          "E_PLAN_INVALID",
          { errors: [{ kind: "contract", path: cp, message: "contract file unreadable" }] },
          "Plan validation failed"
        );
      }
    }
  }

  return { planObj, planJson, planMd, contracts, fp: hashPlanContents(planJson, planMd, contractPaths, contracts) };
}

export function assertTasksKept(run, planObj) {
  const newIdSet = new Set(planObj.tasks.map((t) => t.id));
  for (const oldTask of run.tasks) {
    if (!newIdSet.has(oldTask.id) && oldTask.state !== "pending") {
      fail("E_BAD_TASK_STATE", { task: oldTask.id, state: oldTask.state }, "Cannot remove non-pending task");
    }
  }
}

/** The tasks of the new plan with the state that they have in the run. */
export function mergeTasks(run, planObj, { resetReopens = false } = {}) {
  const oldById = new Map(run.tasks.map((t) => [t.id, t]));

  return planObj.tasks.map((pt) => {
    if (oldById.has(pt.id)) {
      const prev = oldById.get(pt.id);
      const merged = {
        id: pt.id,
        role: pt.role,
        globs: pt.globs,
        ...(pt.packages ? { packages: pt.packages } : {}),
        weight: pt.weight,
        deps: pt.deps ?? [],
        state: prev.state,
        attempts: prev.attempts,
        quotaRetries: prev.quotaRetries,
        model: prev.model,
        history: Array.isArray(prev.history) ? [...prev.history] : []
      };
      if (prev.reopens !== undefined) {
        merged.reopens = resetReopens ? 0 : prev.reopens;
      }
      if (prev.effort !== undefined) {
        merged.effort = prev.effort;
      }
      if (prev.files !== undefined) {
        merged.files = prev.files;
      }
      if (prev.leftover !== undefined) {
        merged.leftover = prev.leftover;
      }
      return merged;
    }
    return {
      id: pt.id,
      role: pt.role,
      globs: pt.globs,
      ...(pt.packages ? { packages: pt.packages } : {}),
      weight: pt.weight,
      deps: pt.deps ?? [],
      state: "pending",
      attempts: 0,
      quotaRetries: 0,
      model: null,
      history: []
    };
  });
}

const withoutCounts = (reviews) =>
  Object.fromEntries(Object.entries(reviews ?? {}).map(([kind, { interrupted, ...review }]) => [kind, { ...review, attempts: 0 }]));

/** The next `plan.snapshot.json`. */
export function storedCopy({ planJson, planMd, contracts, fp }) {
  const snapshot = { planJson, planMd, contracts, planFp: fp };
  const snapshotBytes = Buffer.byteLength(`${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  if (snapshotBytes > MAX_FILE_BYTES) {
    fail(
      "E_PLAN_INVALID",
      { errors: [{ path: "plan.snapshot.json", message: `plan.snapshot.json exceeds ${MAX_FILE_BYTES} bytes` }] },
      `Serialized plan.snapshot.json exceeds ${MAX_FILE_BYTES} bytes`
    );
  }
  return snapshot;
}

/** The run with the new plan in force. `entry` is `{ at, reason, human }` and goes to `amendments`. */
export function amendedRun(run, { planObj, fp }, tasks, config, entry) {
  return {
    ...run,
    planFp: fp,
    requiredReviews: planObj.reviews ?? ["spec", "quality"],
    verifyCmd: planObj.verify?.test ?? config?.verify?.test ?? run.verifyCmd,
    tasks,
    amendments: [...run.amendments, { at: entry.at, oldFp: run.planFp, newFp: fp, ...entry }]
  };
}

const PROPOSE_HINT =
  "with autonomy full a reviewer must approve changed plan text: run d3n-swarm plan amend --propose --reason <text> --model <model> --token <token>, or --discard to drop the change";

export async function amend(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io,
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    sleep,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { reason, resetTasks, token } = parseArgs(args);

    // Pre-checks in AC-7 order (exempt from E_PLAN_CHANGED)
    const paths = resolveRun(cwd, gitOpts);
    const { run } = readRun(paths, { bundleRoot });
    assertNotParking(run);
    if (run.status === "PAUSED") {
      fail("E_PAUSED", {}, "Run is PAUSED");
    }

    // Re-validate current plan.json, plan.md, and referenced contracts
    const plan = readPlan(paths, run, { bundleRoot, fs: fsImpl });
    const { planObj, fp: newFp } = plan;
    const { config } = readConfig(paths, { bundleRoot, fs: fsImpl });
    const full = isFull(config);
    const textChanged = newFp !== run.planFp;

    // Risk detection against plan.snapshot.json
    const snapshotPath = path.join(paths.currentDir, "plan.snapshot.json");
    const snapshot = readJsonCapped(fsImpl, snapshotPath);
    const { changes } = riskyChanges(run, snapshot, planObj, plan.contracts);
    const isRisky = changes.length > 0;
    // Agents always pass the token; without it, someone at a terminal can confirm any amendment to reset the retry counts.
    const needsReview = full && textChanged;
    const byHuman = isRisky || needsReview || (token === undefined && io?.isTTY === true);

    // Approval
    if (byHuman) {
      const ok = !(needsReview && token !== undefined) && await confirmHuman({
        expect: run.planId,
        io,
        prompt: `${
          isRisky ? `This amendment changes:\n${changes.map((c) => `  ${c}`).join("\n")}\n` : "Nothing in this amendment is risky.\n"
        }${
          textChanged ? "It also clears all reviews, which must run again," : "It keeps the reviews"
        } and resets the review and reopen counts.\n${
          resetTasks.length > 0 ? `It resets the retry counts of ${show(resetTasks)}.\n` : ""
        }Type ${run.planId} to confirm ${isRisky ? "risky " : ""}plan amend: `
      });
      if (!ok) {
        fail(
          "E_AMEND_NEEDS_HUMAN",
          { planId: run.planId, changes, ...(needsReview ? { hint: PROPOSE_HINT } : {}) },
          "This plan amendment requires human TTY confirmation"
        );
      }
    } else {
      checkToken(run, token);
    }

    const mergedTasks = mergeTasks(run, planObj, { resetReopens: byHuman });

    // --reset-task handling
    const iso = now().toISOString();
    const resetIds = [];
    for (const tid of resetTasks) {
      const task = mergedTasks.find((t) => t.id === tid);
      if (!task) {
        fail("E_USAGE", { task: tid }, `Unknown task "${tid}"`);
      }
      if (task.state !== "blocked") {
        fail(
          "E_BAD_TASK_STATE",
          { task: tid, state: task.state },
          `Cannot reset task "${tid}" in state "${task.state}"; must be blocked`
        );
      }
      // Without a human, one reset per task and run.
      if (!byHuman && task.history.some((h) => h.event === "reset" && !h.human)) {
        fail("E_ATTEMPTS_EXHAUSTED", { task: tid }, `Task "${tid}" was already reset once without a human`);
      }
      task.state = "pending";
      task.attempts = 0;
      task.quotaRetries = 0;
      if (task.reopens !== undefined) task.reopens = 0;
      task.history = [...task.history, { at: iso, event: "reset", ...(byHuman ? { human: true } : {}) }];
      resetIds.push(tid);
    }

    const nextSnapshot = storedCopy(plan);
    const amended = amendedRun(run, plan, mergedTasks, config, { at: iso, reason, human: byHuman });
    const nextRun = {
      ...amended,
      // Kept for the retry count: once the plan changed, their planFp no longer fits, so close and the next review ignore the verdict.
      // Of the same plan they still count, so the next review can cover only what changed.
      reviews: !byHuman ? run.reviews : textChanged ? {} : withoutCounts(run.reviews),
      // A result of another test command proves nothing about this one.
      verify: isRisky || canonical(amended.verifyCmd) !== canonical(run.verifyCmd) ? null : (run.verify ?? null)
    };
    if (byHuman) delete nextRun.proposal; // the human decided; its counts stay

    // With "full" the baseline comes first: after a kill here, the same command finishes.
    if (full && byHuman) {
      await approveTexts({ paths, bundleRoot, fs: fsImpl, gitOpts, now, sleep }, path.join(paths.repoRoot, specDirOf(run)), {
        planId: run.planId,
        planFp: run.planFp,
        texts: planTexts(run.planId, plan, planObj),
        entry: textChanged ? { newFp, reason } : null
      });
    }
    writeRun(paths, nextRun, run.rev, { bundleRoot });
    writeSnapshotAtomic(fsImpl, snapshotPath, nextSnapshot);

    return {
      exitCode: 0,
      result: envelope({
        planFp: newFp,
        human: byHuman,
        reset: resetIds
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
