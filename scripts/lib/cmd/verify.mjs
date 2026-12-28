import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fpOfFiles, hashFiles } from "../git.mjs";
import { toPosix } from "../glob.mjs";
import { withRunLockAsync } from "../lock.mjs";
import { specDirOf } from "../perm.mjs";
import { runArgv } from "../proc.mjs";
import { resolveRun, writeRun } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";
import {
  SwarmError,
  envelope,
  exitFor,
  fail,
  parseFlags
} from "./common.mjs";
import { assertPlanUnchanged, loadActive } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const MAX_STALE_RETRIES = 3;
const MAX_LOCK_BUSY_RETRIES = 20;
const LOCK_BUSY_DELAY_MS = 50;

function parseArgs(args = []) {
  const { flags } = parseFlags(args, {
    value: ["--token"],
    bool: ["--json"],
    allowEmpty: ["--token"],
    maxPositionals: 0
  });
  return { token: flags.token, json: flags.json };
}

/** What differs between two `hashFiles` lists, by path. */
function diffFiles(before, after) {
  const old = new Map(before);
  const changes = [];
  for (const [file, hex] of after) {
    if (!old.has(file)) changes.push({ path: file, change: "added" });
    else if (old.get(file) !== hex) changes.push({ path: file, change: "modified" });
    old.delete(file);
  }
  for (const file of old.keys()) changes.push({ path: file, change: "deleted" });
  return changes.sort((a, b) => (a.path < b.path ? -1 : 1));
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
      const next = { ...fresh, verify: entry };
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
    const { token } = parseArgs(args);
    const paths = resolveRun(cwd, gitOpts);

    // 1-3: E_NO_RUN, E_NOT_OWNER, E_PAUSED
    const { run: activeRun, snapshot } = loadActive(paths, token, { bundleRoot, fs: fsImpl });

    // 4: E_PLAN_CHANGED
    assertPlanUnchanged(paths, activeRun, snapshot, { fs: fsImpl });

    // 5: config.json schema validation (E_PLAN_INVALID)
    const schemas = loadSchemas(bundleRoot);
    const cfgRes = readConfig(paths, { schemas, fs: fsImpl });
    if (cfgRes.status === "invalid") {
      const errors = cfgRes.errors.map((e) => ({
        path: e.path === "$" ? "config.json" : `config.json:${e.path}`,
        message: e.message
      }));
      fail("E_PLAN_INVALID", { errors }, "config.json failed schema validation");
    }
    const config = cfgRes.config;
    const defaultTimeoutSec =
      schemas["config.schema.json"]?.properties?.verify?.properties?.timeoutSec?.default ?? 900;
    const timeoutSec = config?.verify?.timeoutSec ?? defaultTimeoutSec;
    // setTimeout overflows signed 32-bit int to 1 ms above 2^31 - 1.
    const timeoutMs = Math.min(timeoutSec * 1000, 2 ** 31 - 1);

    // 6: single-flight verify.lock (E_LOCK_BUSY)
    const verifyLockPaths = { ...paths, lockFile: path.join(paths.currentDir, "verify.lock") };
    return await withRunLockAsync(
      verifyLockPaths,
      async () => {
        const excludeDirs = [paths.swarmDir, specDirOf(activeRun), "docs/LESSONS.md"];
        const fpOpts = {
          excludeDirs,
          ...gitOpts,
          ...(fsOverride ? { fs: fsImpl } : {})
        };
        const before = hashFiles(paths.repoRoot, fpOpts);
        const fpBefore = fpOfFiles(before);
        const orchDir = path.join(paths.currentDir, "orchestrator");
        fsImpl.mkdirSync(orchDir, { recursive: true });

        const logAbs = path.join(orchDir, "verify-green.log");
        const logRel = toPosix(path.relative(paths.repoRoot, logAbs));
        const [program] = activeRun.verifyCmd;
        let exit;
        let timedOut = false;
        let startError;
        try {
          ({ exit, timedOut } = await runArgv(activeRun.verifyCmd, {
            cwd: paths.repoRoot,
            env,
            timeoutMs,
            logFile: logAbs,
            append: false
          }));
          if (exit === 127 && fsImpl.statSync(logAbs, { throwIfNoEntry: false })?.size === 0) {
            startError = `program not found: ${program}`;
          }
        } catch (err) {
          if (!err?.syscall?.startsWith("spawn")) throw err;
          exit = 126;
          startError = `cannot start ${program}: ${err.code}`;
        }
        const after = hashFiles(paths.repoRoot, fpOpts);
        const treeChanged = fpBefore !== fpOfFiles(after);
        const changes = diffFiles(before, after);
        const ok = exit === 0 && !timedOut && !treeChanged;

        const entry = {
          at: now().toISOString(),
          exit,
          ok,
          timedOut,
          contentFp: fpBefore
        };
        await persistVerify(paths, token, activeRun, entry, { bundleRoot, fsImpl });

        return {
          exitCode: ok ? 0 : 1, // so that `verify && review start` stops
          changedPaths: changes.map((c) => c.path), // all of them, for the hint of the plain output
          result: envelope({
            mode: "green",
            pass: ok,
            exit,
            timedOut,
            treeChanged,
            contentFp: fpBefore,
            log: logRel,
            ...(treeChanged ? { changedFiles: changes.slice(0, 20), changedCount: changes.length } : {}),
            startError // --json drops it when undefined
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
