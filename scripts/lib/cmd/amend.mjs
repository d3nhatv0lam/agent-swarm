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
import { planFp } from "../git.mjs";
import { confirmHuman } from "../human.mjs";
import { readRun, resolveRun, writeRun } from "../run.mjs";
import { loadSchemas, validate } from "../schema.mjs";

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

function readRegularCappedFile(fsImpl, filePath, label, errors) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    errors.push({ path: label, message: "file missing or unreadable" });
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    errors.push({ path: label, message: "not a regular file" });
    return null;
  }
  if (st.size > MAX_FILE_BYTES) {
    errors.push({ path: label, message: `file exceeds ${MAX_FILE_BYTES} bytes` });
    return null;
  }
  try {
    return fsImpl.readFileSync(filePath, "utf8");
  } catch {
    errors.push({ path: label, message: "file unreadable" });
    return null;
  }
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

    // Re-validate current plan.json, plan.md, and referenced contracts
    const absPlanDir = planDirAbs(paths, run, fsImpl);
    const errors = [];
    const schemas = loadSchemas(bundleRoot);

    const rawPlanJson = readRegularCappedFile(fsImpl, path.join(absPlanDir, "plan.json"), "plan.json", errors);
    let planObj = null;
    if (rawPlanJson !== null) {
      try {
        planObj = JSON.parse(rawPlanJson);
      } catch {
        errors.push({ path: "plan.json", message: "plan.json is not valid JSON" });
      }
    }

    if (planObj !== null) {
      const planRes = validate(schemas["plan.schema.json"], planObj, { schemas });
      if (!planRes.ok) {
        for (const e of planRes.errors) {
          errors.push({
            path: e.path === "$" ? "plan.json" : `plan.json:${e.path}`,
            message: e.message
          });
        }
      }
      const dirBase = path.basename(absPlanDir);
      if (typeof planObj.id === "string" && planObj.id !== dirBase) {
        errors.push({
          path: "plan.json.id",
          message: `plan.json id "${planObj.id}" must match directory name "${dirBase}"`
        });
      }
    }

    const rawPlanMd = readRegularCappedFile(fsImpl, path.join(absPlanDir, "plan.md"), "plan.md", errors);

    const contractPaths = Array.isArray(planObj?.contracts) ? planObj.contracts : [];
    const newContracts = {};
    const specDir = path.resolve(absPlanDir, "..", "..");
    let specReal = null;
    try {
      specReal = fsImpl.realpathSync(specDir);
    } catch {
      if (contractPaths.length > 0) {
        errors.push({ path: "planDir", message: "spec directory unreadable" });
      }
    }

    if (specReal && contractPaths.length > 0) {
      for (const cp of contractPaths) {
        if (typeof cp !== "string" || !cp || path.isAbsolute(cp)) {
          errors.push({ path: String(cp), message: "invalid contract path" });
          continue;
        }
        let real;
        try {
          real = fsImpl.realpathSync(path.resolve(specReal, cp));
        } catch {
          errors.push({ path: cp, message: "contract file missing or unreadable" });
          continue;
        }
        if (real !== specReal && !real.startsWith(specReal + path.sep)) {
          errors.push({ path: cp, message: "contract escapes spec directory" });
          continue;
        }
        let st;
        try {
          st = fsImpl.statSync(real);
        } catch {
          errors.push({ path: cp, message: "contract file unreadable" });
          continue;
        }
        if (!st.isFile() || st.size > MAX_FILE_BYTES) {
          errors.push({ path: cp, message: `contract file invalid or exceeds ${MAX_FILE_BYTES} bytes` });
          continue;
        }
        try {
          newContracts[cp] = fsImpl.readFileSync(real, "utf8");
        } catch {
          errors.push({ path: cp, message: "contract file unreadable" });
        }
      }
    }

    let newFp = null;
    if (errors.length === 0) {
      try {
        newFp = planFp(absPlanDir, contractPaths);
      } catch (err) {
        if (err instanceof SwarmError && err.code === "E_PLAN_INVALID") {
          const sub = Array.isArray(err.details?.errors)
            ? err.details.errors
            : [{ path: "planDir", message: err.message }];
          errors.push(...sub);
        } else {
          throw err;
        }
      }
    }

    if (errors.length > 0) {
      fail("E_PLAN_INVALID", { errors }, "Plan validation failed");
    }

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

    const mergedTasks = planObj.tasks.map((pt) => {
      if (oldById.has(pt.id)) {
        const prev = oldById.get(pt.id);
        const merged = {
          id: pt.id,
          role: pt.role,
          globs: pt.globs,
          weight: pt.weight,
          deps: pt.deps ?? [],
          state: prev.state,
          attempts: prev.attempts,
          quotaRetries: prev.quotaRetries,
          model: prev.model,
          history: Array.isArray(prev.history) ? [...prev.history] : []
        };
        if (prev.effort !== undefined) {
          merged.effort = prev.effort;
        }
        if (prev.files !== undefined) {
          merged.files = prev.files;
        }
        return merged;
      }
      return {
        id: pt.id,
        role: pt.role,
        globs: pt.globs,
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
      task.history = [...task.history, { at: iso, event: "reset" }];
      resetIds.push(tid);
    }

    const requiredReviews = planObj.reviews ?? ["spec", "quality"];
    const configObj = readJsonCapped(fsImpl, paths.configFile);
    const verifyCmd = planObj.verify?.test ?? configObj?.verify?.test ?? run.verifyCmd;

    // Writes in exact AC-7 order:
    // 1. writeRun
    const nextRun = {
      ...run,
      planFp: newFp,
      requiredReviews,
      verifyCmd,
      tasks: mergedTasks,
      reviews: {},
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
    writeSnapshotAtomic(fsImpl, snapshotPath, {
      planJson: rawPlanJson,
      planMd: rawPlanMd,
      contracts: newContracts,
      planFp: newFp
    });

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
