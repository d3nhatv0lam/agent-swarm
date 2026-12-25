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
import { snapshotPlan } from "./guards.mjs";
import { confirmHuman } from "../human.mjs";
import { checkPlan, loadTestGlobs } from "../plancheck.mjs";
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

function lf(s) {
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

// Keyed by task id, so moving a list to another task is a change too.
function packagesByTask(plan) {
  return canonical(Object.fromEntries((plan.tasks ?? []).filter((t) => t.packages).map((t) => [t.id, t.packages])));
}

function detectRisk(run, snapshot, planObj, newContracts) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return true;
  }
  if (typeof snapshot.planFp === "string") {
    if (snapshot.planFp !== run.planFp) return true;
  } else if (Array.isArray(run.amendments) && run.amendments.length > 0) {
    return true;
  }

  const oldPlan = snapshotPlan(snapshot);
  if (!oldPlan) {
    return true;
  }

  if (canonical(oldPlan.acs) !== canonical(planObj.acs)) return true;
  if (packagesByTask(oldPlan) !== packagesByTask(planObj)) return true;
  if (canonical(oldPlan.invariants ?? null) !== canonical(planObj.invariants ?? null)) return true;
  if (canonical(oldPlan.reviews ?? ["spec", "quality"]) !== canonical(planObj.reviews ?? ["spec", "quality"])) {
    return true;
  }
  if (canonical(oldPlan.verify ?? null) !== canonical(planObj.verify ?? null)) return true;
  if (canonical(oldPlan.models ?? null) !== canonical(planObj.models ?? null)) return true;
  if (canonical(oldPlan.contracts ?? []) !== canonical(planObj.contracts ?? [])) return true;

  const oldContracts =
    snapshot.contracts && typeof snapshot.contracts === "object" && !Array.isArray(snapshot.contracts)
      ? snapshot.contracts
      : null;
  for (const cp of planObj.contracts ?? []) {
    if (!oldContracts || !Object.hasOwn(oldContracts, cp)) return true;
    if (lf(oldContracts[cp]) !== lf(newContracts[cp])) return true;
  }

  return false;
}

function writeSnapshotAtomic(fsImpl, snapshotPath, snapshotObj) {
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

export async function amend(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io,
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { reason, resetTasks, token } = parseArgs(args);

    // Pre-checks in AC-7 order (exempt from E_PLAN_CHANGED)
    const paths = resolveRun(cwd, gitOpts);
    const { run } = readRun(paths, { bundleRoot });
    if (run.status === "PAUSED") {
      fail("E_PAUSED", {}, "Run is PAUSED");
    }

    // Re-validate current plan.json, plan.md, and referenced contracts (single-read via cache)
    const absPlanDir = planDirAbs(paths, run, fsImpl);
    const schemas = loadSchemas(bundleRoot);
    const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
    const cachedFs = makeReadCacheFs(fsImpl);

    const checkRes = checkPlan(absPlanDir, { schemas, testGlobs, fs: cachedFs });
    if (checkRes.errors.some((e) => e.kind === "schema" || e.kind === "missing")) {
      fail("E_PLAN_INVALID", { errors: checkRes.errors }, "Plan validation failed");
    }

    const rawPlanJson = cachedFs.readFileSync(path.join(absPlanDir, "plan.json"), "utf8");
    const planObj = JSON.parse(rawPlanJson);

    const newIdSet = new Set(planObj.tasks.map((t) => t.id));
    for (const oldTask of run.tasks) {
      if (!newIdSet.has(oldTask.id) && oldTask.state !== "pending") {
        fail(
          "E_BAD_TASK_STATE",
          { task: oldTask.id, state: oldTask.state },
          "Cannot remove non-pending task"
        );
      }
    }

    if (checkRes.errors.length > 0) {
      fail("E_PLAN_INVALID", { errors: checkRes.errors }, "Plan validation failed");
    }

    const rawPlanMd = cachedFs.readFileSync(path.join(absPlanDir, "plan.md"), "utf8");

    const contractPaths = Array.isArray(planObj.contracts) ? planObj.contracts : [];
    const newContracts = {};
    if (contractPaths.length > 0) {
      const specReal = cachedFs.realpathSync(path.resolve(absPlanDir, "..", ".."));
      for (const cp of contractPaths) {
        const real = cachedFs.realpathSync(path.resolve(specReal, cp));
        try {
          newContracts[cp] = cachedFs.readFileSync(real, "utf8");
        } catch {
          fail(
            "E_PLAN_INVALID",
            { errors: [{ kind: "contract", path: cp, message: "contract file unreadable" }] },
            "Plan validation failed"
          );
        }
      }
    }

    const newFp = hashPlanContents(rawPlanJson, rawPlanMd, contractPaths, newContracts);

    // Risk detection against plan.snapshot.json
    const snapshotPath = path.join(paths.currentDir, "plan.snapshot.json");
    const snapshot = readJsonCapped(fsImpl, snapshotPath);
    const isRisky = detectRisk(run, snapshot, planObj, newContracts);

    // Approval
    if (isRisky) {
      const ok = await confirmHuman({
        expect: run.planId,
        io,
        prompt: `Type ${run.planId} to confirm risky plan amend: `
      });
      if (!ok) {
        fail(
          "E_AMEND_NEEDS_HUMAN",
          { planId: run.planId },
          "Risky plan amendment requires human TTY confirmation"
        );
      }
    } else {
      checkToken(run, token);
    }

    // Task merge by id
    const oldById = new Map(run.tasks.map((t) => [t.id, t]));

    const mergedTasks = planObj.tasks.map((pt) => {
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
          merged.reopens = isRisky ? 0 : prev.reopens;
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
      task.state = "pending";
      task.attempts = 0;
      task.quotaRetries = 0;
      if (task.reopens !== undefined) task.reopens = 0;
      task.history = [...task.history, { at: iso, event: "reset" }];
      resetIds.push(tid);
    }

    const requiredReviews = planObj.reviews ?? ["spec", "quality"];
    const cfgRes = readConfig(paths, { schemas, fs: fsImpl });
    const configObj = cfgRes.status === "ok" ? cfgRes.config : null;
    const verifyCmd = planObj.verify?.test ?? configObj?.verify?.test ?? run.verifyCmd;

    const nextSnapshot = {
      planJson: rawPlanJson,
      planMd: rawPlanMd,
      contracts: newContracts,
      planFp: newFp
    };
    const snapshotBytes = Buffer.byteLength(`${JSON.stringify(nextSnapshot, null, 2)}\n`, "utf8");
    if (snapshotBytes > MAX_FILE_BYTES) {
      fail(
        "E_PLAN_INVALID",
        { errors: [{ path: "plan.snapshot.json", message: `plan.snapshot.json exceeds ${MAX_FILE_BYTES} bytes` }] },
        `Serialized plan.snapshot.json exceeds ${MAX_FILE_BYTES} bytes`
      );
    }

    // Writes in exact AC-7 order:
    // 1. writeRun
    const nextRun = {
      ...run,
      planFp: newFp,
      requiredReviews,
      verifyCmd,
      tasks: mergedTasks,
      reviews: {},
      // A result of another test command proves nothing about this one.
      verify: isRisky || canonical(verifyCmd) !== canonical(run.verifyCmd) ? null : (run.verify ?? null),
      amendments: [
        ...run.amendments,
        {
          at: iso,
          oldFp: run.planFp,
          newFp,
          reason,
          human: isRisky
        }
      ]
    };
    writeRun(paths, nextRun, run.rev, { bundleRoot });

    // 2. Atomically write plan.snapshot.json
    writeSnapshotAtomic(fsImpl, snapshotPath, nextSnapshot);

    return {
      exitCode: 0,
      result: envelope({
        planFp: newFp,
        human: isRisky,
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
