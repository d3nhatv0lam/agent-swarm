import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SwarmError } from "../../../scripts/lib/cmd/common.mjs";
import { isPidAlive } from "../../../scripts/run-locked.mjs";
import { REPO_ROOT, listFilesRecursive, makeTempDir } from "../helpers.mjs";

const PROC_MOD = "../../../scripts/lib/proc.mjs";
const LOCK_MOD = "../../../scripts/lib/lock.mjs";

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => {
      if (/^\s*\/\//.test(line)) return "";
      return line.replace(/\s+\/\/(?![^\n]*["'`]).*$/, "");
    })
    .join("\n");
}

async function waitUntil(predicate, timeoutMs = 2000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

describe("AC-1, AC-2 / TC-03, TC-05, TC-06: proc.mjs, withRunLockAsync, and child_process source scan", () => {
  test("AC-1: runArgv returns exit codes (0 and non-zero) and writes stdout/stderr to logFile", async (t) => {
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-");
    const logFile = path.join(dir, "out.log");

    const okRes = await runArgv(
      [process.execPath, "-e", "console.log('stdout-ok'); console.error('stderr-ok');"],
      { cwd: dir, timeoutMs: 5000, logFile }
    );
    assert.deepEqual(okRes, { exit: 0, timedOut: false });
    const logText = fs.readFileSync(logFile, "utf8");
    assert.match(logText, /stdout-ok/);
    assert.match(logText, /stderr-ok/);

    const failRes = await runArgv([process.execPath, "-e", "process.exit(42)"], {
      cwd: dir,
      timeoutMs: 5000,
      logFile
    });
    assert.deepEqual(failRes, { exit: 42, timedOut: false });
  });

  test("AC-1: runArgv maps signal termination to 128 + signal number", async (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX signals only");
      return;
    }
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-sig-");
    const logFile = path.join(dir, "sig.log");

    const termRes = await runArgv(
      [process.execPath, "-e", "process.kill(process.pid, 'SIGTERM')"],
      { cwd: dir, timeoutMs: 5000, logFile }
    );
    assert.equal(termRes.timedOut, false);
    assert.equal(termRes.exit, 128 + os.constants.signals.SIGTERM);

    const killRes = await runArgv(
      [process.execPath, "-e", "process.kill(process.pid, 'SIGKILL')"],
      { cwd: dir, timeoutMs: 5000, logFile }
    );
    assert.equal(killRes.timedOut, false);
    assert.equal(killRes.exit, 128 + os.constants.signals.SIGKILL);
  });

  test("AC-1: runArgv maps missing executable (ENOENT) to exit 127", async (t) => {
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-enoent-");
    const logFile = path.join(dir, "enoent.log");

    const res = await runArgv([path.join(dir, "no-such-binary-xyz")], {
      cwd: dir,
      timeoutMs: 5000,
      logFile
    });
    assert.deepEqual(res, { exit: 127, timedOut: false });
  });

  test("AC-1 / TC-06: runArgv returns exit 124 and kills the grandchild process group on timeout", async (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX process-group kill only");
      return;
    }
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-to-");
    const logFile = path.join(dir, "timeout.log");
    const pidFile = path.join(dir, "grandchild.pid");
    const parentScript = path.join(dir, "spawn-grandchild.mjs");

    fs.writeFileSync(
      parentScript,
      [
        "import { spawn } from 'node:child_process';",
        "import fs from 'node:fs';",
        `const pidFile = ${JSON.stringify(pidFile)};`,
        "const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });",
        "fs.writeFileSync(pidFile + '.tmp', String(gc.pid), 'utf8');",
        "fs.renameSync(pidFile + '.tmp', pidFile);",
        "setInterval(() => {}, 10000);"
      ].join("\n"),
      "utf8"
    );

    let grandchildPid = null;
    t.after(() => {
      if (Number.isInteger(grandchildPid) && grandchildPid > 0) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {}
      }
    });

    const res = await runArgv([process.execPath, parentScript], {
      cwd: dir,
      timeoutMs: 1200,
      logFile
    });
    assert.deepEqual(res, { exit: 124, timedOut: true });
    assert.equal(fs.existsSync(pidFile), true, "parent script should have recorded grandchild pid before timeout");

    grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);

    const dead = await waitUntil(() => !isPidAlive(grandchildPid), 2000, 25);
    assert.equal(dead, true, `grandchild pid ${grandchildPid} should have been killed with the process group`);
  });

  test("AC-1, AC-2: runArgv supports truncate (default) and append modes on logFile", async (t) => {
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-log-");
    const logFile = path.join(dir, "run.log");

    await runArgv([process.execPath, "-e", "console.log('line-1')"], {
      cwd: dir,
      timeoutMs: 5000,
      logFile
    });
    assert.match(fs.readFileSync(logFile, "utf8"), /line-1/);

    await runArgv([process.execPath, "-e", "console.log('line-2')"], {
      cwd: dir,
      timeoutMs: 5000,
      logFile,
      append: true
    });
    const appended = fs.readFileSync(logFile, "utf8");
    assert.match(appended, /line-1/);
    assert.match(appended, /line-2/);

    await runArgv([process.execPath, "-e", "console.log('line-3')"], {
      cwd: dir,
      timeoutMs: 5000,
      logFile,
      append: false
    });
    const truncated = fs.readFileSync(logFile, "utf8");
    assert.doesNotMatch(truncated, /line-1/);
    assert.doesNotMatch(truncated, /line-2/);
    assert.match(truncated, /line-3/);
  });

  test("AC-1 / TC-05: runArgv refuses a symlinked logFile (O_NOFOLLOW)", async (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX O_NOFOLLOW symlink check");
      return;
    }
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-sym-");
    const target = path.join(dir, "target.txt");
    const linkLog = path.join(dir, "verify.log");
    fs.writeFileSync(target, "untouched\n", "utf8");
    fs.symlinkSync(target, linkLog);

    await assert.rejects(() =>
      runArgv([process.execPath, "-e", "console.log('overwrite')"], {
        cwd: dir,
        timeoutMs: 5000,
        logFile: linkLog
      })
    );
    assert.equal(fs.readFileSync(target, "utf8"), "untouched\n");
  });

  test("INV-03 / TC-05: runArgv refuses git and git.exe executables", async (t) => {
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-git-");
    const logFile = path.join(dir, "git.log");

    for (const cmd of ["git", "/usr/bin/git", "git.exe", "/tmp/git.exe"]) {
      await assert.rejects(
        () => runArgv([cmd, "status"], { cwd: dir, timeoutMs: 5000, logFile }),
        `expected runArgv to refuse ${cmd}`
      );
    }
  });

  test("AC-1 / TC-05: runArgv spawns without a shell and performs no shell expansion of arguments", async (t) => {
    const { runArgv } = await import(PROC_MOD);
    const dir = makeTempDir(t, "swarm-proc-noshell-");
    const logFile = path.join(dir, "args.log");
    const rawArgs = ["$HOME", "$(echo pwned)", "`id`", "a; echo injected", "*.mjs"];

    const res = await runArgv(
      [process.execPath, "-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", ...rawArgs],
      { cwd: dir, timeoutMs: 5000, logFile }
    );
    assert.deepEqual(res, { exit: 0, timedOut: false });
    assert.deepEqual(JSON.parse(fs.readFileSync(logFile, "utf8")), rawArgs);
  });

  test("AC-1 / TC-03: withRunLockAsync holds lock until promise settles, rejects concurrent holder with E_LOCK_BUSY, and releases on completion", async (t) => {
    const { withRunLockAsync } = await import(LOCK_MOD);
    assert.equal(typeof withRunLockAsync, "function");

    const dir = makeTempDir(t, "swarm-asynclock-");
    const paths = { lockFile: path.join(dir, "verify.lock") };

    let releaseFirst;
    let enteredFirst;
    const firstEntered = new Promise((r) => {
      enteredFirst = r;
    });
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });

    const firstPromise = withRunLockAsync(paths, async () => {
      enteredFirst();
      await firstGate;
      return "done-value";
    });

    await firstEntered;
    assert.equal(fs.existsSync(paths.lockFile), true, "lockFile must exist while async callback is pending");

    await assert.rejects(
      () => withRunLockAsync(paths, async () => "second"),
      (err) => err instanceof SwarmError && err.code === "E_LOCK_BUSY"
    );

    releaseFirst();
    const value = await firstPromise;
    assert.equal(value, "done-value");
    assert.equal(fs.existsSync(paths.lockFile), false, "lockFile must be removed after promise resolves");

    const after = await withRunLockAsync(paths, async () => "reacquired");
    assert.equal(after, "reacquired");
    assert.equal(fs.existsSync(paths.lockFile), false);
  });

  test("AC-1 / TC-03: withRunLockAsync releases lock when async callback rejects", async (t) => {
    const { withRunLockAsync } = await import(LOCK_MOD);
    assert.equal(typeof withRunLockAsync, "function");

    const dir = makeTempDir(t, "swarm-asynclock-rej-");
    const paths = { lockFile: path.join(dir, "verify.lock") };

    await assert.rejects(
      () =>
        withRunLockAsync(paths, async () => {
          await Promise.resolve();
          throw new Error("async-boom");
        }),
      /async-boom/
    );
    assert.equal(fs.existsSync(paths.lockFile), false, "lockFile must be released on rejection");

    const next = await withRunLockAsync(paths, async () => "ok-after-reject");
    assert.equal(next, "ok-after-reject");
  });

  test("AC-1 / TC-01: withRunLockAsync throws E_NO_RUN when lock directory is missing and E_LOCK_BUSY on pre-existing live lock", async (t) => {
    const { withRunLockAsync } = await import(LOCK_MOD);
    assert.equal(typeof withRunLockAsync, "function");

    const dir = makeTempDir(t, "swarm-asynclock-err-");
    const missingDir = path.join(dir, "missing-dir");
    await assert.rejects(
      () => withRunLockAsync({ lockFile: path.join(missingDir, "verify.lock") }, async () => "nope"),
      (err) => err instanceof SwarmError && err.code === "E_NO_RUN"
    );
    assert.equal(fs.existsSync(missingDir), false);

    const busyLock = path.join(dir, "busy.lock");
    fs.writeFileSync(
      busyLock,
      JSON.stringify({ pid: process.pid, host: os.hostname(), token: "other-holder", at: new Date().toISOString() }),
      "utf8"
    );
    await assert.rejects(
      () => withRunLockAsync({ lockFile: busyLock }, async () => "nope"),
      (err) => err instanceof SwarmError && err.code === "E_LOCK_BUSY"
    );
  });

  test("INV-03: nothing under scripts/lib/cmd/ or scripts/lib/evidence.mjs imports child_process, and scripts/lib/proc.mjs does", () => {
    const cmdDir = path.join(REPO_ROOT, "scripts", "lib", "cmd");
    const cmdFiles = listFilesRecursive(cmdDir).filter((f) => f.endsWith(".mjs"));
    const evidenceFile = path.join(REPO_ROOT, "scripts", "lib", "evidence.mjs");
    const procFile = path.join(REPO_ROOT, "scripts", "lib", "proc.mjs");

    assert.ok(cmdFiles.length > 0, "expected command files under scripts/lib/cmd/");
    assert.equal(fs.existsSync(evidenceFile), true, "expected scripts/lib/evidence.mjs to exist");
    assert.equal(fs.existsSync(procFile), true, "expected scripts/lib/proc.mjs to exist");

    for (const file of [...cmdFiles, evidenceFile]) {
      const code = stripJsComments(fs.readFileSync(file, "utf8"));
      assert.equal(
        /child_process/.test(code),
        false,
        `INV-03 violation: child_process found in ${path.relative(REPO_ROOT, file)}`
      );
    }

    const procCode = stripJsComments(fs.readFileSync(procFile, "utf8"));
    assert.equal(
      /child_process/.test(procCode),
      true,
      "expected scripts/lib/proc.mjs to import child_process"
    );
  });
});
