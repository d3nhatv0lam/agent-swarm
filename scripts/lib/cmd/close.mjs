import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_FILE_BYTES,
  RULE_OF,
  SwarmError,
  checkToken,
  envelope,
  exitFor,
  fail
} from "./common.mjs";
import { head, planFp } from "../git.mjs";
import { archiveRun, readRun, resolveRun } from "../run.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function parseArgs(args) {
  let token;
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--token") {
      if (i + 1 < args.length && args[i + 1] !== "--json") {
        token = args[++i];
      } else {
        token = "";
      }
    } else if (arg.startsWith("--token=")) {
      token = arg.slice("--token=".length);
    } else {
      fail("E_USAGE", { arg }, `Unknown argument: ${arg}`);
    }
  }

  return { token, json };
}

function readJsonCapped(fsImpl, filePath) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  try {
    return JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readContractPaths(paths, planDirAbs, fsImpl) {
  const snapshot = readJsonCapped(fsImpl, path.join(paths.currentDir, "plan.snapshot.json"));
  if (snapshot && typeof snapshot.contracts === "object" && snapshot.contracts !== null) {
    return Object.keys(snapshot.contracts);
  }
  const planObj = readJsonCapped(fsImpl, path.join(planDirAbs, "plan.json"));
  if (planObj && Array.isArray(planObj.contracts)) {
    return planObj.contracts;
  }
  return [];
}

export async function run(args = [], ctx = {}) {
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
    const { token } = parseArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run: runObj } = readRun(paths, { bundleRoot });

    const failures = [];

    // 1. E_NOT_OWNER
    try {
      checkToken(runObj, token);
    } catch (err) {
      if (err instanceof SwarmError && err.code === "E_NOT_OWNER") {
        failures.push({ code: "E_NOT_OWNER", rule: RULE_OF.E_NOT_OWNER });
      } else {
        throw err;
      }
    }

    // 2. E_PAUSED
    if (runObj.status === "PAUSED") {
      failures.push({ code: "E_PAUSED", rule: RULE_OF.E_PAUSED });
    }

    // 3. E_HEAD_MOVED
    if (head(paths.repoRoot, gitOpts) !== runObj.base) {
      failures.push({ code: "E_HEAD_MOVED", rule: RULE_OF.E_HEAD_MOVED });
    }

    // 4. E_PLAN_CHANGED
    const planDirAbs = path.join(paths.repoRoot, runObj.planDir);
    let planChanged = false;
    try {
      const contractPaths = readContractPaths(paths, planDirAbs, fsImpl);
      planChanged = planFp(planDirAbs, contractPaths) !== runObj.planFp;
    } catch (err) {
      if (err instanceof SwarmError && err.code === "E_PLAN_INVALID") {
        planChanged = true;
      } else {
        throw err;
      }
    }
    if (planChanged) {
      failures.push({ code: "E_PLAN_CHANGED", rule: RULE_OF.E_PLAN_CHANGED });
    }

    if (failures.length > 0) {
      fail(
        failures[0].code,
        { failures },
        `close refused: ${failures.map((f) => f.code).join(", ")}`
      );
    }

    // Check pre-existing handover.md before any write (including dangling symlinks)
    const handoverPath = path.join(planDirAbs, "handover.md");
    const handoverRel = path.relative(paths.repoRoot, handoverPath).split(path.sep).join("/");
    let handoverExists = fsImpl.existsSync(handoverPath);
    if (!handoverExists) {
      try {
        fsImpl.lstatSync(handoverPath);
        handoverExists = true;
      } catch {
        // Does not exist
      }
    }
    if (handoverExists) {
      fail(
        "E_ARCHIVE_FAILED",
        { reason: "handover exists", handover: handoverRel },
        "handover.md already exists"
      );
    }

    // Step 1+2: set outcome and archive
    const archived = archiveRun(paths, {
      outcome: "closed",
      specId: runObj.specId,
      runId: runObj.runId,
      expectedRev: runObj.rev,
      check: (cur) => {
        checkToken(cur, token);
        if (cur.status === "PAUSED") fail("E_PAUSED", {}, "Run is PAUSED");
      },
      renameSync: fsImpl.renameSync,
      now,
      bundleRoot
    });

    // Step 3: write handover.md
    const handoverText = `Outcome: closed\nRun: ${runObj.runId}\nBase: ${runObj.base}\n`;
    try {
      fsImpl.writeFileSync(handoverPath, handoverText, { encoding: "utf8", flag: "wx" });
    } catch {
      fail(
        "E_ARCHIVE_FAILED",
        { reason: "handover write failed", archived },
        "run archived but handover.md write failed"
      );
    }

    // Step 4: return result
    return {
      exitCode: 0,
      result: envelope({ archived, handover: handoverRel })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
