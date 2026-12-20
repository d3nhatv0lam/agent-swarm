import crypto from "node:crypto";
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
  fail,
  parseFlags,
  planDirAbs,
  readJsonCapped
} from "./common.mjs";
import { diffGate, resolveContractPaths } from "./guards.mjs";
import { contentFp, head, planFp } from "../git.mjs";
import { matchesAny } from "../glob.mjs";
import { specDirOf } from "../perm.mjs";
import { lessonsFailure } from "../plancheck.mjs";
import { archiveRun, readRun, resolveRun } from "../run.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function parseArgs(args) {
  const { flags } = parseFlags(args, {
    value: ["--token"],
    allowEmpty: ["--token"],
    maxPositionals: 0
  });
  return { token: flags.token, json: flags.json };
}

function readReviewVerdict(fsImpl, currentDir, kind) {
  const filePath = path.join(currentDir, "reviews", `${kind}.md`);
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  let text;
  try {
    text = fsImpl.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const m = /^Verdict: (PASS|FAIL|INCONCLUSIVE)\s*$/m.exec(text);
  return m ? m[1] : null;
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
    const absPlanDir = planDirAbs(paths, runObj, fsImpl);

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

    // 3. E_TASKS_OPEN
    const openTasks = runObj.tasks.filter((t) => t.state !== "done").map((t) => t.id);
    if (openTasks.length > 0) {
      failures.push({ code: "E_TASKS_OPEN", rule: RULE_OF.E_TASKS_OPEN, open: openTasks });
    }

    // 4. E_HEAD_MOVED
    if (head(paths.repoRoot, gitOpts) !== runObj.base) {
      failures.push({ code: "E_HEAD_MOVED", rule: RULE_OF.E_HEAD_MOVED });
    }

    // 5. E_PLAN_CHANGED
    let planChanged = false;
    try {
      const snapshot = readJsonCapped(fsImpl, path.join(paths.currentDir, "plan.snapshot.json"));
      const contractPaths = resolveContractPaths(absPlanDir, snapshot, fsImpl);
      planChanged = planFp(absPlanDir, contractPaths) !== runObj.planFp;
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

    // 6. E_OUT_OF_SCOPE
    const { changed, strays } = diffGate(paths, runObj, { fs: fsImpl, gitOpts });
    if (strays.length > 0) {
      failures.push({ code: "E_OUT_OF_SCOPE", rule: RULE_OF.E_OUT_OF_SCOPE, paths: strays });
    }

    // 7. E_REVIEW_INVALID
    const config = readJsonCapped(fsImpl, paths.configFile);
    const requiredKinds = [...runObj.requiredReviews];
    if (
      Array.isArray(config?.uiGlobs) &&
      config.uiGlobs.length > 0 &&
      !requiredKinds.includes("ui") &&
      changed.some((p) => matchesAny(p, config.uiGlobs))
    ) {
      requiredKinds.push("ui");
    }

    let curContentFp = null;
    for (const kind of requiredKinds) {
      const snap = runObj.reviews?.[kind];
      const verdict = readReviewVerdict(fsImpl, paths.currentDir, kind);
      if (!snap || verdict === null) {
        failures.push({
          code: "E_REVIEW_INVALID",
          rule: RULE_OF.E_REVIEW_INVALID,
          kind,
          reason: "MISSING"
        });
      } else if (verdict !== "PASS") {
        failures.push({
          code: "E_REVIEW_INVALID",
          rule: RULE_OF.E_REVIEW_INVALID,
          kind,
          reason: "NOT_PASS"
        });
      } else {
        if (curContentFp === null) {
          curContentFp = contentFp(paths.repoRoot, {
            excludeDirs: [paths.swarmDir, specDirOf(runObj), "docs/LESSONS.md"],
            ...gitOpts,
            ...(fsOverride ? { fs: fsImpl } : {})
          });
        }
        if (snap.planFp !== runObj.planFp || snap.contentFp !== curContentFp) {
          failures.push({
            code: "E_REVIEW_INVALID",
            rule: RULE_OF.E_REVIEW_INVALID,
            kind,
            reason: "STALE"
          });
        }
      }
    }

    // 8. E_NO_LESSONS (R-009, always last)
    const handoverPath = path.join(absPlanDir, "handover.md");
    const handoverRel = path.relative(paths.repoRoot, handoverPath).split(path.sep).join("/");
    let draftHandover = null;
    let lessonsReason = null;
    {
      let st = null;
      try {
        st = fsImpl.lstatSync(handoverPath);
      } catch {
        lessonsReason = "NO_HANDOVER";
      }
      if (lessonsReason === null) {
        if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
          lessonsReason = "NO_HANDOVER";
        } else {
          try {
            draftHandover = fsImpl.readFileSync(handoverPath, "utf8");
          } catch {
            lessonsReason = "NO_HANDOVER";
          }
        }
      }
      if (lessonsReason === null) {
        lessonsReason = lessonsFailure(draftHandover, changed);
      }
      if (lessonsReason !== null) {
        failures.push({
          code: "E_NO_LESSONS",
          rule: RULE_OF.E_NO_LESSONS,
          reason: lessonsReason
        });
      }
    }

    if (failures.length > 0) {
      const details = { failures };
      if (openTasks.length > 0) {
        details.open = openTasks;
      }
      fail(
        failures[0].code,
        details,
        `close refused: ${failures.map((f) => f.code).join(", ")}`
      );
    }

    // Refuse if handover.md is already closed (first line is "Outcome: closed")
    if (fsImpl.existsSync(handoverPath) && draftHandover.split(/\r?\n/, 1)[0] === "Outcome: closed") {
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

    // Step 3: write final handover.md atomically (tmp + rename in plan dir)
    const handoverText = `Outcome: closed\nRun: ${runObj.runId}\nBase: ${runObj.base}\n\n${draftHandover}`;
    const tmpHandover = path.join(
      absPlanDir,
      `.handover.md.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
    );
    try {
      const fd = fsImpl.openSync(tmpHandover, "wx");
      try {
        fsImpl.writeFileSync(fd, handoverText, "utf8");
        fsImpl.fsyncSync(fd);
      } finally {
        fsImpl.closeSync(fd);
      }
      fsImpl.renameSync(tmpHandover, handoverPath);
    } catch {
      try {
        fsImpl.unlinkSync(tmpHandover);
      } catch {}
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
