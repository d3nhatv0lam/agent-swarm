import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES, SwarmError, fail } from "./errors.mjs";
import { git } from "./git.mjs";
import { isPidAlive, withRunLock } from "./lock.mjs";
import { loadSchemas, validate } from "./schema.mjs";

export function formatUtcStamp(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return (
    `${pad(date.getUTCFullYear(), 4)}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

export const PROTECTED_STATE_FILES = Object.freeze([
  "run.json",
  "sessions.json",
  "plan.snapshot.json",
  "run.lock"
]);

const schemaCache = new Map();

function getRunSchema(bundleRoot) {
  const key = bundleRoot ?? "";
  let cached = schemaCache.get(key);
  if (!cached) {
    const schemas = loadSchemas(bundleRoot);
    cached = { schemas, runSchema: schemas["run.schema.json"] };
    schemaCache.set(key, cached);
  }
  return cached;
}

function validateRunObject(run, bundleRoot) {
  const { schemas, runSchema } = getRunSchema(bundleRoot);
  const res = validate(runSchema, run, { schemas });
  if (!res.ok) {
    fail("E_STATE_CORRUPT", { errors: res.errors }, "run.json failed schema validation");
  }
}

function readAndValidateRun(paths, { bundleRoot } = {}) {
  let st;
  try {
    st = fs.lstatSync(paths.runFile);
  } catch (err) {
    fail("E_STATE_CORRUPT", { reason: err?.code ?? "stat failed" }, "run.json is missing or unreadable");
  }
  if (st.isSymbolicLink()) {
    fail("E_STATE_CORRUPT", { reason: "run.json is a symlink" }, "run.json must not be a symlink");
  }
  if (!st.isFile()) {
    fail("E_STATE_CORRUPT", { reason: "run.json is not a regular file" }, "run.json must be a regular file");
  }
  if (st.size > MAX_FILE_BYTES) {
    fail("E_STATE_CORRUPT", { reason: `run.json exceeds ${MAX_FILE_BYTES} bytes` }, "run.json exceeds size limit");
  }
  let raw;
  try {
    raw = fs.readFileSync(paths.runFile, "utf8");
  } catch (err) {
    fail("E_STATE_CORRUPT", { reason: err?.code ?? "read failed" }, "Failed to read run.json");
  }
  let run;
  try {
    run = JSON.parse(raw);
  } catch {
    fail("E_STATE_CORRUPT", { reason: "invalid JSON" }, "run.json is not valid JSON");
  }
  validateRunObject(run, bundleRoot);
  return { run };
}

function writeFileFsynced(filePath, content) {
  const fd = fs.openSync(filePath, "wx");
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function writeFileAtomicSync(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    writeFileFsynced(tmp, content);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function cleanStaleTmpDirs(swarmDir) {
  let entries;
  try {
    entries = fs.readdirSync(swarmDir);
  } catch {
    return;
  }
  for (const name of entries) {
    const m = /^\.current-tmp-(\d+)-[0-9a-f]+$/.exec(name);
    if (!m) continue;
    const pid = Number(m[1]);
    if (Number.isInteger(pid) && !isPidAlive(pid)) {
      try {
        fs.rmSync(path.join(swarmDir, name), { recursive: true, force: true });
      } catch {}
    }
  }
}

/** The folder that exists while `root` has a run. */
export const runDirOf = (root) => path.join(root, ".swarm", "current");

export function resolveRun(cwd = process.cwd(), opts = {}) {
  const res = git(cwd, ["rev-parse", "--show-toplevel"], opts);
  if (res.error || res.status !== 0 || !String(res.stdout ?? "").trim()) {
    fail("E_NO_REPO", { cwd }, "Not inside a git repository");
  }
  const repoRoot = path.resolve(String(res.stdout).trim());
  const swarmDir = path.join(repoRoot, ".swarm");
  const currentDir = runDirOf(repoRoot);
  const archiveDir = path.join(swarmDir, "archive");
  return {
    repoRoot,
    swarmDir,
    currentDir,
    archiveDir,
    runFile: path.join(currentDir, "run.json"),
    sessionsFile: path.join(currentDir, "sessions.json"),
    lockFile: path.join(currentDir, "run.lock"),
    configFile: path.join(swarmDir, "config.json")
  };
}

export function readRun(paths, opts = {}) {
  let st;
  try {
    st = fs.lstatSync(paths.currentDir);
  } catch (err) {
    if (err?.code === "ENOENT") {
      fail("E_NO_RUN", { currentDir: paths.currentDir }, "No active run");
    }
    fail("E_STATE_CORRUPT", { reason: err?.code ?? "stat failed" }, "Cannot stat current run directory");
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fail("E_STATE_CORRUPT", { reason: "currentDir is not a real directory" }, "current run directory is invalid");
  }
  return readAndValidateRun(paths, opts);
}

/** Free space that writes of file lists must leave, so the small writes after them (verify, reviews, reopen) still fit. */
export const RUN_FILE_RESERVE = 64 * 1024;

export function writeRun(paths, next, expectedRev, opts = {}) {
  return withRunLock(paths, () => {
    const { run: current } = readAndValidateRun(paths, opts);
    if (current.rev !== expectedRev) {
      fail(
        "E_STALE_REV",
        { expectedRev, actualRev: current.rev },
        `Stale run revision (expected ${expectedRev}, actual ${current.rev})`
      );
    }
    const updated = { ...next, rev: expectedRev + 1 };
    validateRunObject(updated, opts.bundleRoot);
    const text = `${JSON.stringify(updated, null, 2)}\n`;
    if (Buffer.byteLength(text) > MAX_FILE_BYTES - (opts.reserve ?? 0)) {
      // readRun refuses a larger file, so writing it would make the run unusable.
      fail(
        "E_OUT_OF_SCOPE",
        { reason: "too many changed files" },
        "This run has too many changed files to record in run.json; delete or gitignore generated files and retry (reopen a done task first if they are its files)"
      );
    }
    writeFileAtomicSync(paths.runFile, text);
    return { run: updated };
  });
}

export function createRun(paths, run, snapshot, opts = {}) {
  validateRunObject(run, opts.bundleRoot);
  fs.mkdirSync(paths.swarmDir, { recursive: true });
  cleanStaleTmpDirs(paths.swarmDir);

  const tmpDir = path.join(
    paths.swarmDir,
    `.current-tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  );
  try {
    fs.mkdirSync(tmpDir);
    for (const sub of ["orchestrator", "tasks", "reviews", "scratch"]) {
      fs.mkdirSync(path.join(tmpDir, sub));
    }
    writeFileFsynced(path.join(tmpDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
    writeFileFsynced(path.join(tmpDir, "plan.snapshot.json"), `${JSON.stringify(snapshot ?? {}, null, 2)}\n`);
    fs.renameSync(tmpDir, paths.currentDir);
  } catch (err) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
    // Windows answers EPERM when the folder exists
    if (err?.code === "EEXIST" || err?.code === "ENOTEMPTY" || (err?.code === "EPERM" && fs.existsSync(paths.currentDir))) {
      fail("E_RUN_EXISTS", { currentDir: paths.currentDir }, "A run already exists in this worktree");
    }
    throw err;
  }
  return { run };
}

function ensureDirTracked(archiveDir, parentDir, relTarget) {
  const archiveExisted = fs.existsSync(archiveDir);
  const parentExisted = fs.existsSync(parentDir);
  const cleanup = () => {
    if (!parentExisted) {
      try {
        fs.rmdirSync(parentDir);
      } catch {}
    }
    if (!archiveExisted && path.resolve(parentDir) !== path.resolve(archiveDir)) {
      try {
        fs.rmdirSync(archiveDir);
      } catch {}
    }
  };
  try {
    fs.mkdirSync(parentDir, { recursive: true });
  } catch (err) {
    cleanup();
    const reason = err?.code ?? err?.message ?? "mkdir failed";
    fail(
      "E_ARCHIVE_FAILED",
      { reason, target: relTarget },
      `Failed to prepare archive directory: ${reason}`
    );
  }
  return cleanup;
}

export function archiveRun(
  paths,
  {
    outcome,
    specId,
    runId,
    expectedRev,
    check,
    corrupt = false,
    renameSync = fs.renameSync,
    now = () => new Date(),
    bundleRoot
  } = {}
) {
  const targetDir = corrupt
    ? path.join(paths.archiveDir, "_corrupt", formatUtcStamp(now()))
    : path.join(paths.archiveDir, specId, runId);
  const relTarget = path.relative(paths.repoRoot, targetDir).split(path.sep).join("/");

  if (corrupt) {
    let st;
    try {
      st = fs.lstatSync(paths.currentDir);
    } catch (err) {
      if (err?.code === "ENOENT") {
        fail("E_NO_RUN", { currentDir: paths.currentDir }, "No active run");
      }
      const reason = err?.code ?? err?.message ?? "lstat failed";
      fail(
        "E_ARCHIVE_FAILED",
        { reason, target: relTarget },
        `Failed to inspect corrupt run: ${reason}`
      );
    }

    if (st.isSymbolicLink() || !st.isDirectory()) {
      const cleanup = ensureDirTracked(paths.archiveDir, path.dirname(targetDir), relTarget);
      try {
        renameSync(paths.currentDir, targetDir);
      } catch (err) {
        cleanup();
        const reason = err?.code ?? err?.message ?? "rename failed";
        fail(
          "E_ARCHIVE_FAILED",
          { reason, target: relTarget },
          `Failed to archive corrupt run: ${reason}`
        );
      }
      return relTarget;
    }

    withRunLock(paths, () => {
      let stillCorrupt = false;
      try {
        readRun(paths, { bundleRoot });
      } catch (err) {
        if (err instanceof SwarmError && err.code === "E_STATE_CORRUPT") {
          stillCorrupt = true;
        } else {
          throw err;
        }
      }
      if (!stillCorrupt) {
        fail(
          "E_STALE_REV",
          { reason: "run is no longer corrupt" },
          "Run was replaced with a valid run; refusing corrupt abort"
        );
      }
      const cleanup = ensureDirTracked(paths.archiveDir, path.dirname(targetDir), relTarget);
      try {
        renameSync(paths.currentDir, targetDir);
      } catch (err) {
        cleanup();
        const reason = err?.code ?? err?.message ?? "rename failed";
        fail(
          "E_ARCHIVE_FAILED",
          { reason, target: relTarget },
          `Failed to archive corrupt run: ${reason}`
        );
      }
    });
    return relTarget;
  }

  let rollbackNeeded = null;
  let archiveErr = null;

  withRunLock(paths, () => {
    const { run: current } = readAndValidateRun(paths, { bundleRoot });
    if (expectedRev !== undefined && current.rev !== expectedRev) {
      fail(
        "E_STALE_REV",
        { expectedRev, actualRev: current.rev },
        `Stale run revision before archive (expected ${expectedRev}, actual ${current.rev})`
      );
    }
    if (runId !== undefined && current.runId !== runId) {
      fail(
        "E_STALE_REV",
        { expectedRunId: runId, actualRunId: current.runId },
        "Run replaced before archive"
      );
    }
    if (typeof check === "function") {
      check(current);
    }
    const updated = { ...current, outcome, rev: current.rev + 1 };
    validateRunObject(updated, bundleRoot);
    const cleanup = ensureDirTracked(paths.archiveDir, path.dirname(targetDir), relTarget);
    try {
      writeFileAtomicSync(paths.runFile, `${JSON.stringify(updated, null, 2)}\n`);
    } catch (err) {
      cleanup();
      throw err;
    }
    try {
      renameSync(paths.currentDir, targetDir);
    } catch (err) {
      cleanup();
      const withoutOutcome = { ...updated };
      delete withoutOutcome.outcome;
      rollbackNeeded = { withoutOutcome, expectedRev: updated.rev };
      const reason = err?.code ?? err?.message ?? "rename failed";
      archiveErr = new SwarmError(
        "E_ARCHIVE_FAILED",
        { reason, target: relTarget },
        `Failed to archive run: ${reason}`
      );
    }
  });

  if (archiveErr) {
    try {
      writeRun(paths, rollbackNeeded.withoutOutcome, rollbackNeeded.expectedRev, { bundleRoot });
    } catch (rbErr) {
      if (!(rbErr instanceof SwarmError && rbErr.code === "E_STALE_REV")) {
        // Do not mask archiveErr if rollback fails for another reason
      }
    }
    throw archiveErr;
  }

  return relTarget;
}
