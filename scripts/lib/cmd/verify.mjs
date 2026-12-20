import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  planAcIds,
  readCapped,
  recordEntry,
  redChecked,
  splitTestFiles,
  unreferencedAcs
} from "../evidence.mjs";
import { changedPaths, contentFp, git } from "../git.mjs";
import { relativeTo, toPosix } from "../glob.mjs";
import { withRunLockAsync } from "../lock.mjs";
import { specDirOf } from "../perm.mjs";
import { DEFAULT_TEST_GLOBS } from "../plancheck.mjs";
import { runArgv } from "../proc.mjs";
import { resolveRun, writeRun } from "../run.mjs";
import { loadSchemas, validate } from "../schema.mjs";
import {
  MAX_FILE_BYTES,
  SwarmError,
  envelope,
  exitFor,
  fail,
  parseFlags
} from "./common.mjs";
import { assertPlanUnchanged, loadActive, snapshotPlan } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const MAX_STALE_RETRIES = 3;
const MAX_LOCK_BUSY_RETRIES = 20;
const LOCK_BUSY_DELAY_MS = 50;

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseArgs(args = []) {
  const { flags } = parseFlags(args, {
    value: ["--token"],
    bool: ["--red", "--json"],
    allowEmpty: ["--token"],
    maxPositionals: 0
  });
  return { red: flags.red, token: flags.token, json: flags.json };
}

function loadAndValidateConfig(paths, schemas, fsImpl) {
  let st;
  try {
    st = fsImpl.lstatSync(paths.configFile);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    fail(
      "E_PLAN_INVALID",
      {
        errors: [
          { path: "config.json", message: `config.json unreadable (${err?.code ?? "stat failed"})` }
        ]
      },
      "config.json is unreadable"
    );
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    fail(
      "E_PLAN_INVALID",
      { errors: [{ path: "config.json", message: "config.json is not a regular file" }] },
      "config.json is not a regular file"
    );
  }
  if (st.size > MAX_FILE_BYTES) {
    fail(
      "E_PLAN_INVALID",
      { errors: [{ path: "config.json", message: `config.json exceeds ${MAX_FILE_BYTES} bytes` }] },
      "config.json exceeds size limit"
    );
  }

  let raw;
  try {
    raw = fsImpl.readFileSync(paths.configFile, "utf8");
  } catch (err) {
    fail(
      "E_PLAN_INVALID",
      {
        errors: [
          { path: "config.json", message: `config.json unreadable (${err?.code ?? "read failed"})` }
        ]
      },
      "config.json is unreadable"
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(
      "E_PLAN_INVALID",
      { errors: [{ path: "config.json", message: "config.json is not valid JSON" }] },
      "config.json is not valid JSON"
    );
  }

  const res = validate(schemas["config.schema.json"], parsed, { schemas });
  if (!res.ok) {
    const errors = res.errors.map((e) => ({
      path: e.path === "$" ? "config.json" : `config.json:${e.path}`,
      message: e.message
    }));
    fail("E_PLAN_INVALID", { errors }, "config.json failed schema validation");
  }
  return parsed;
}

function requireTestFileTemplate(config) {
  const tpl = config?.verify?.testFile;
  if (!Array.isArray(tpl) || tpl.length === 0) {
    fail("E_USAGE", { flag: "--red" }, "verify --red requires config.verify.testFile");
  }
  if (tpl.filter((arg) => arg === "{file}").length !== 1) {
    fail(
      "E_USAGE",
      { flag: "--red", testFile: tpl },
      'config.verify.testFile must contain exactly one "{file}" argument'
    );
  }
  return tpl;
}

function isUnderDir(posixPath, dir) {
  return Boolean(dir && dir !== "." && (posixPath === dir || posixPath.startsWith(`${dir}/`)));
}

function splitSafeSegments(rel) {
  const posix = toPosix(rel);
  if (!posix || posix.startsWith("/")) return null;
  const segments = posix.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) return null;
  return segments;
}

function resolveParentInsideWt(wtReal, parentSegments, fsImpl, { create }) {
  let cur = wtReal;
  for (const seg of parentSegments) {
    const next = path.join(cur, seg);
    let st;
    try {
      st = fsImpl.lstatSync(next);
    } catch (err) {
      if (err?.code === "ENOENT") {
        if (!create) return { status: "missing" };
        try {
          fsImpl.mkdirSync(next);
        } catch {
          return { status: "blocked" };
        }
        cur = next;
        continue;
      }
      if (err?.code === "ENOTDIR" && !create) {
        return { status: "missing" };
      }
      return { status: "blocked" };
    }

    if (st.isSymbolicLink()) {
      let real;
      try {
        real = fsImpl.realpathSync(next);
      } catch (err) {
        if (!create && err?.code === "ENOENT") return { status: "missing" };
        return { status: "blocked" };
      }
      if (relativeTo(real, wtReal) === null) {
        return { status: "blocked" };
      }
      let targetStat;
      try {
        targetStat = fsImpl.statSync(real);
      } catch {
        return { status: "blocked" };
      }
      if (!targetStat.isDirectory()) {
        return create ? { status: "blocked" } : { status: "missing" };
      }
      cur = real;
    } else if (st.isDirectory()) {
      cur = next;
    } else {
      return create ? { status: "blocked" } : { status: "missing" };
    }
  }

  let dirReal;
  try {
    dirReal = fsImpl.realpathSync(cur);
  } catch {
    return { status: "blocked" };
  }
  if (relativeTo(dirReal, wtReal) === null) {
    return { status: "blocked" };
  }
  return { status: "ok", dirReal };
}

function safeDeleteInWorktree(wtReal, rel, fsImpl) {
  const segments = splitSafeSegments(rel);
  if (!segments) return false;

  const parent = resolveParentInsideWt(wtReal, segments.slice(0, -1), fsImpl, { create: false });
  if (parent.status === "missing") return true;
  if (parent.status !== "ok") return false;

  const targetAbs = path.join(parent.dirReal, segments[segments.length - 1]);
  let st;
  try {
    st = fsImpl.lstatSync(targetAbs);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return true;
    return false;
  }

  if (st.isDirectory() && !st.isSymbolicLink()) {
    return true;
  }
  try {
    fsImpl.unlinkSync(targetAbs);
  } catch (err) {
    if (err?.code !== "ENOENT") return false;
  }
  return true;
}

function safeCopyIntoWorktree(repoRoot, repoReal, wtReal, rel, fsImpl) {
  const segments = splitSafeSegments(rel);
  if (!segments) return false;

  const srcAbs = path.join(repoRoot, ...segments);
  let srcStat;
  try {
    srcStat = fsImpl.lstatSync(srcAbs);
  } catch {
    return false;
  }
  if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
    return false;
  }
  try {
    const srcReal = fsImpl.realpathSync(srcAbs);
    if (relativeTo(srcReal, repoReal) === null) {
      return false;
    }
  } catch {
    return false;
  }

  const parent = resolveParentInsideWt(wtReal, segments.slice(0, -1), fsImpl, { create: true });
  if (parent.status !== "ok") return false;

  const dstAbs = path.join(parent.dirReal, segments[segments.length - 1]);
  try {
    const dstStat = fsImpl.lstatSync(dstAbs);
    if (dstStat.isSymbolicLink()) {
      // Never follow a symlink committed at the destination path.
      fsImpl.unlinkSync(dstAbs);
    } else if (dstStat.isDirectory()) {
      return false;
    }
  } catch (err) {
    if (err?.code !== "ENOENT") return false;
  }

  try {
    fsImpl.copyFileSync(srcAbs, dstAbs);
  } catch {
    return false;
  }
  return true;
}

function truncateLogNoFollow(fsImpl, logFile) {
  const openFlags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fsImpl.openSync(logFile, openFlags, 0o644);
  fsImpl.closeSync(fd);
}

async function persistVerify(paths, token, verifiedRun, entry, { bundleRoot, fsImpl }) {
  let staleRetries = 0;
  let busyRetries = 0;
  while (true) {
    const { run: fresh } = loadActive(paths, token, { bundleRoot, fs: fsImpl });
    if (fresh.runId !== verifiedRun.runId) {
      fail(
        "E_NO_RUN",
        { expectedRunId: verifiedRun.runId, actualRunId: fresh.runId },
        "Active run changed while verify was running"
      );
    }
    if (
      fresh.planFp !== verifiedRun.planFp ||
      JSON.stringify(fresh.verifyCmd) !== JSON.stringify(verifiedRun.verifyCmd)
    ) {
      fail(
        "E_PLAN_CHANGED",
        { expected: verifiedRun.planFp, actual: fresh.planFp },
        "Plan or verify command changed while verify was running"
      );
    }
    if (fresh.base !== verifiedRun.base) {
      fail(
        "E_HEAD_MOVED",
        { base: verifiedRun.base, head: fresh.base },
        "Run base changed while verify was running"
      );
    }
    try {
      const next = { ...fresh, verify: recordEntry(fresh, entry) };
      return writeRun(paths, next, fresh.rev, { bundleRoot });
    } catch (err) {
      if (
        err instanceof SwarmError &&
        err.code === "E_STALE_REV" &&
        staleRetries < MAX_STALE_RETRIES
      ) {
        staleRetries++;
        continue;
      }
      if (
        err instanceof SwarmError &&
        err.code === "E_LOCK_BUSY" &&
        busyRetries < MAX_LOCK_BUSY_RETRIES
      ) {
        busyRetries++;
        await new Promise((r) => setTimeout(r, LOCK_BUSY_DELAY_MS));
        continue;
      }
      throw err;
    }
  }
}

export async function run(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { red, token } = parseArgs(args);
    const paths = resolveRun(cwd, gitOpts);

    // 1-3: E_NO_RUN, E_NOT_OWNER, E_PAUSED
    const { run: activeRun, snapshot } = loadActive(paths, token, { bundleRoot, fs: fsImpl });

    // 4: E_PLAN_CHANGED
    assertPlanUnchanged(paths, activeRun, snapshot, { fs: fsImpl });

    // 5: config.json schema validation (E_PLAN_INVALID)
    const schemas = loadSchemas(bundleRoot);
    const config = loadAndValidateConfig(paths, schemas, fsImpl);
    const defaultTimeoutSec =
      schemas["config.schema.json"]?.properties?.verify?.properties?.timeoutSec?.default;
    const timeoutSec = config?.verify?.timeoutSec ?? defaultTimeoutSec;
    // setTimeout overflows signed 32-bit int to 1 ms above 2^31 - 1.
    const timeoutMs = Math.min(timeoutSec * 1000, 2 ** 31 - 1);

    // 5b: --red testFile check (E_USAGE)
    const testFileTemplate = red ? requireTestFileTemplate(config) : null;

    const acIds = planAcIds(snapshotPlan(snapshot));

    // 6: single-flight verify.lock (E_LOCK_BUSY)
    const verifyLockPaths = { ...paths, lockFile: path.join(paths.currentDir, "verify.lock") };
    return await withRunLockAsync(
      verifyLockPaths,
      async () => {
        const specRel = toPosix(specDirOf(activeRun)).replace(/^\.\//, "").replace(/\/+$/, "");
        const excludeDirs = [paths.swarmDir, specDirOf(activeRun), "docs/LESSONS.md"];
        const fpOpts = {
          excludeDirs,
          ...gitOpts,
          ...(fsOverride ? { fs: fsImpl } : {})
        };
        const fpBefore = contentFp(paths.repoRoot, fpOpts);
        const orchDir = path.join(paths.currentDir, "orchestrator");
        fsImpl.mkdirSync(orchDir, { recursive: true });

        if (!red) {
          const logAbs = path.join(orchDir, "verify-green.log");
          const logRel = toPosix(path.relative(paths.repoRoot, logAbs));
          const { exit, timedOut } = await runArgv(activeRun.verifyCmd, {
            cwd: paths.repoRoot,
            env,
            timeoutMs,
            logFile: logAbs,
            append: false
          });
          const fpAfter = contentFp(paths.repoRoot, fpOpts);
          const treeChanged = fpBefore !== fpAfter;
          const ok = exit === 0 && !timedOut && !treeChanged;

          const entry = {
            at: now().toISOString(),
            mode: "green",
            exit,
            ok,
            timedOut,
            contentFp: fpBefore
          };
          await persistVerify(paths, token, activeRun, entry, { bundleRoot, fsImpl });

          return {
            exitCode: 0,
            result: envelope({
              mode: "green",
              pass: ok,
              exit,
              timedOut,
              treeChanged,
              contentFp: fpBefore,
              log: logRel
            })
          };
        }

        // --red mode
        const logAbs = path.join(orchDir, "verify-red.log");
        const logRel = toPosix(path.relative(paths.repoRoot, logAbs));
        const swarmRel = toPosix(path.relative(paths.repoRoot, paths.swarmDir)).replace(/\/+$/, "");
        const changed = changedPaths(paths.repoRoot, activeRun.base, gitOpts).filter(
          (p) => !isUnderDir(p, swarmRel) && !isUnderDir(p, specRel)
        );
        const testGlobs = Array.isArray(config?.testGlobs)
          ? [...config.testGlobs]
          : [...DEFAULT_TEST_GLOBS];
        const exists = (rel) => {
          try {
            fsImpl.lstatSync(path.join(paths.repoRoot, rel));
            return true;
          } catch (err) {
            if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return false;
            return true;
          }
        };
        const { runnable, support, deleted } = splitTestFiles(changed, testGlobs, exists);

        const textCache = new Map();
        const readCached = (rel) => {
          if (!textCache.has(rel)) {
            textCache.set(rel, readCapped(paths.repoRoot, rel));
          }
          return textCache.get(rel);
        };
        const redFiles = redChecked(runnable, acIds, readCached).sort(compareCodePoint);
        const missing = unreferencedAcs(acIds, runnable, readCached);

        const skippedSet = new Set();
        const vacuous = [];
        let anyTimedOut = false;

        if (runnable.length === 0 && support.length === 0 && deleted.length === 0) {
          truncateLogNoFollow(fsImpl, logAbs);
        } else {
          let tmpDir = null;
          let wt = null;
          let wtCreated = false;
          try {
            tmpDir = fsImpl.mkdtempSync(path.join(os.tmpdir(), "d3n-swarm-red-"));
            wt = path.join(tmpDir, "wt");
            const addRes = git(
              paths.repoRoot,
              ["worktree", "add", "--detach", wt, activeRun.base],
              gitOpts
            );
            wtCreated = true;
            if (addRes.error || addRes.status !== 0) {
              throw new Error(
                `git worktree add failed: ${addRes.error?.message ?? addRes.stderr ?? addRes.status}`
              );
            }

            const wtReal = fsImpl.realpathSync(wt);
            const repoReal = fsImpl.realpathSync(paths.repoRoot);

            for (const rel of deleted) {
              if (!safeDeleteInWorktree(wtReal, rel, fsImpl)) {
                skippedSet.add(rel);
              }
            }
            for (const rel of [...runnable, ...support]) {
              if (!safeCopyIntoWorktree(paths.repoRoot, repoReal, wtReal, rel, fsImpl)) {
                skippedSet.add(rel);
              }
            }

            const toRun = redFiles.filter((rel) => !skippedSet.has(rel));
            if (toRun.length === 0) {
              truncateLogNoFollow(fsImpl, logAbs);
            } else {
              for (let i = 0; i < toRun.length; i++) {
                const rel = toRun[i];
                const argPath = `./${toPosix(rel)}`;
                const argv = testFileTemplate.map((arg) => (arg === "{file}" ? argPath : arg));
                const res = await runArgv(argv, {
                  cwd: wt,
                  env,
                  timeoutMs,
                  logFile: logAbs,
                  append: i > 0
                });
                if (res.timedOut) {
                  anyTimedOut = true;
                } else if (res.exit === 0) {
                  vacuous.push(rel);
                }
              }
            }
          } finally {
            let needsPrune = false;
            if (wtCreated && wt) {
              try {
                const rmWt = git(paths.repoRoot, ["worktree", "remove", "--force", wt], gitOpts);
                if (rmWt.error || rmWt.status !== 0) {
                  needsPrune = true;
                }
              } catch {
                needsPrune = true;
              }
            }
            if (tmpDir) {
              try {
                fsImpl.rmSync(tmpDir, { recursive: true, force: true });
              } catch {
                needsPrune = true;
              }
            }
            if (needsPrune) {
              try {
                git(paths.repoRoot, ["worktree", "prune"], gitOpts);
              } catch {}
            }
          }
        }

        const skipped = Array.from(skippedSet).sort(compareCodePoint);
        const ok = vacuous.length === 0 && missing.length === 0 && skipped.length === 0;
        const entry = {
          at: now().toISOString(),
          mode: "red",
          exit: vacuous.length,
          ok,
          timedOut: anyTimedOut,
          contentFp: fpBefore,
          files: redFiles
        };
        await persistVerify(paths, token, activeRun, entry, { bundleRoot, fsImpl });

        if (vacuous.length > 0) {
          fail(
            "E_VACUOUS_TEST",
            { files: vacuous, missing, skipped, log: logRel },
            `Vacuous test(s) passed at base: ${vacuous.join(", ")}`
          );
        }
        if (missing.length > 0) {
          fail(
            "E_AC_UNTESTED",
            { missing, skipped, log: logRel },
            `Unreferenced AC(s): ${missing.join(", ")}`
          );
        }
        if (skipped.length > 0) {
          return {
            exitCode: 0,
            result: envelope({
              mode: "red",
              pass: false,
              files: redFiles,
              skipped,
              log: logRel
            })
          };
        }
        return {
          exitCode: 0,
          result: envelope({
            mode: "red",
            pass: true,
            files: redFiles,
            log: logRel
          })
        };
      },
      fsOverride ? { fs: fsImpl } : {}
    );
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
