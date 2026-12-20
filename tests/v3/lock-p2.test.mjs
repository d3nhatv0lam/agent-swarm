import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SwarmError } from "../../scripts/lib/cmd/common.mjs";
import { withRunLock } from "../../scripts/lib/lock.mjs";
import { getDeadPid, makeTempDir } from "./helpers.mjs";

function makeLockPaths(t) {
  const dir = makeTempDir(t, "swarm-lock-p2-");
  const currentDir = path.join(dir, ".swarm", "current");
  fs.mkdirSync(currentDir, { recursive: true });
  return {
    currentDir,
    lockFile: path.join(currentDir, "run.lock")
  };
}

function listStaleFiles(currentDir) {
  return fs.readdirSync(currentDir).filter((name) => name.startsWith("run.lock.stale."));
}

describe("TC-06 / Contracts §8 D3: withRunLock reclaim race and no-hardlink fallbacks", () => {
  test("live holder moved away during reclaim race is restored via linkSync", (t) => {
    const paths = makeLockPaths(t);
    const deadPid = getDeadPid();
    const host = os.hostname();
    const deadPayload = JSON.stringify({ pid: deadPid, host, token: "dead-holder", at: "2026-12-20T12:00:00Z" });
    const livePayload = JSON.stringify({ pid: process.pid, host, token: "racer-live", at: "2026-12-20T12:00:01Z" });
    fs.writeFileSync(paths.lockFile, deadPayload, "utf8");

    let injectedRace = false;
    let linkCalls = 0;
    const raceFs = {
      renameSync(src, dst) {
        if (!injectedRace && src === paths.lockFile) {
          injectedRace = true;
          fs.writeFileSync(paths.lockFile, livePayload, "utf8");
        }
        return fs.renameSync(src, dst);
      },
      linkSync(src, dst) {
        linkCalls += 1;
        return fs.linkSync(src, dst);
      }
    };

    let caught = null;
    try {
      withRunLock(paths, () => "never", { fs: raceFs });
    } catch (err) {
      caught = err;
    }

    assert.equal(injectedRace, true);
    assert.ok(linkCalls >= 1);
    assert.ok(caught instanceof SwarmError);
    assert.equal(caught.code, "E_LOCK_BUSY");
    assert.equal(caught.details.pid, process.pid);
    assert.equal(caught.details.stale, undefined);

    const restored = JSON.parse(fs.readFileSync(paths.lockFile, "utf8"));
    assert.equal(restored.token, "racer-live");
    assert.deepEqual(listStaleFiles(paths.currentDir), []);
  });

  for (const errCode of ["EPERM", "ENOTSUP", "EXDEV"]) {
    test(`no-hardlink fallback (${errCode}) works on both acquire and restore`, (t) => {
      const paths = makeLockPaths(t);
      const host = os.hostname();
      const deadPid = getDeadPid();

      // 1. Acquire fallback
      let acquireLinkAttempts = 0;
      const acquireFs = {
        linkSync() {
          acquireLinkAttempts += 1;
          const err = new Error(`${errCode}: link not supported`);
          err.code = errCode;
          throw err;
        }
      };
      const out = withRunLock(paths, () => "acquired-via-wx", { fs: acquireFs });
      assert.equal(out, "acquired-via-wx");
      assert.equal(acquireLinkAttempts, 1);
      assert.equal(fs.existsSync(paths.lockFile), false);

      // 2. Restore fallback during reclaim race
      fs.writeFileSync(
        paths.lockFile,
        JSON.stringify({ pid: deadPid, host, token: "dead-2", at: "2026-12-20T12:00:00Z" }),
        "utf8"
      );
      const livePayload = JSON.stringify({
        pid: process.pid,
        host,
        token: `racer-${errCode}`,
        at: "2026-12-20T12:00:01Z"
      });

      let injectedRace = false;
      const restoreFs = {
        renameSync(src, dst) {
          if (!injectedRace && src === paths.lockFile) {
            injectedRace = true;
            fs.writeFileSync(paths.lockFile, livePayload, "utf8");
          }
          return fs.renameSync(src, dst);
        },
        linkSync() {
          const err = new Error(`${errCode}: link not supported`);
          err.code = errCode;
          throw err;
        }
      };

      let caught = null;
      try {
        withRunLock(paths, () => "never", { fs: restoreFs });
      } catch (err) {
        caught = err;
      }

      assert.equal(injectedRace, true);
      assert.ok(caught instanceof SwarmError);
      assert.equal(caught.code, "E_LOCK_BUSY");
      assert.equal(caught.details.stale, undefined);

      const restored = JSON.parse(fs.readFileSync(paths.lockFile, "utf8"));
      assert.equal(restored.token, `racer-${errCode}`);
      assert.deepEqual(listStaleFiles(paths.currentDir), []);
    });
  }

  test("non-EEXIST restore failure (EACCES) keeps .stale.* on disk and carries details.stale", (t) => {
    const paths = makeLockPaths(t);
    const deadPid = getDeadPid();
    const host = os.hostname();
    fs.writeFileSync(
      paths.lockFile,
      JSON.stringify({ pid: deadPid, host, token: "dead-eacces", at: "2026-12-20T12:00:00Z" }),
      "utf8"
    );
    const livePayload = JSON.stringify({
      pid: process.pid,
      host,
      token: "live-stranded",
      at: "2026-12-20T12:00:01Z"
    });

    let injectedRace = false;
    const failRestoreFs = {
      renameSync(src, dst) {
        if (!injectedRace && src === paths.lockFile) {
          injectedRace = true;
          fs.writeFileSync(paths.lockFile, livePayload, "utf8");
        }
        return fs.renameSync(src, dst);
      },
      linkSync(src, dst) {
        if (src.includes(".stale.") && dst === paths.lockFile) {
          const err = new Error("EACCES: permission denied");
          err.code = "EACCES";
          throw err;
        }
        return fs.linkSync(src, dst);
      }
    };

    let caught = null;
    try {
      withRunLock(paths, () => "never", { fs: failRestoreFs });
    } catch (err) {
      caught = err;
    }

    assert.equal(injectedRace, true);
    assert.ok(caught instanceof SwarmError);
    assert.equal(caught.code, "E_LOCK_BUSY");
    assert.equal(typeof caught.details.stale, "string");
    assert.equal(fs.existsSync(caught.details.stale), true);
    const saved = JSON.parse(fs.readFileSync(caught.details.stale, "utf8"));
    assert.equal(saved.token, "live-stranded");
    assert.equal(listStaleFiles(paths.currentDir).length, 1);
  });

  test("EEXIST on restore (third racer grabbed lock) unlinks .stale.* and throws E_LOCK_BUSY", (t) => {
    for (const viaFallback of [false, true]) {
      const paths = makeLockPaths(t);
      const deadPid = getDeadPid();
      const host = os.hostname();
      fs.writeFileSync(
        paths.lockFile,
        JSON.stringify({ pid: deadPid, host, token: "dead-eexist", at: "2026-12-20T12:00:00Z" }),
        "utf8"
      );
      const movedLive = JSON.stringify({
        pid: process.pid,
        host,
        token: "racer-A",
        at: "2026-12-20T12:00:01Z"
      });
      const thirdRacer = JSON.stringify({
        pid: process.pid,
        host,
        token: "racer-B",
        at: "2026-12-20T12:00:02Z"
      });

      let injected = false;
      const eexistFs = {
        renameSync(src, dst) {
          if (!injected && src === paths.lockFile) {
            injected = true;
            fs.writeFileSync(paths.lockFile, movedLive, "utf8");
            fs.renameSync(src, dst);
            fs.writeFileSync(paths.lockFile, thirdRacer, "utf8");
            return;
          }
          return fs.renameSync(src, dst);
        },
        ...(viaFallback
          ? {
              linkSync() {
                const err = new Error("EPERM: no hardlinks");
                err.code = "EPERM";
                throw err;
              }
            }
          : {})
      };

      let caught = null;
      try {
        withRunLock(paths, () => "never", { fs: eexistFs });
      } catch (err) {
        caught = err;
      }

      assert.equal(injected, true);
      assert.ok(caught instanceof SwarmError);
      assert.equal(caught.code, "E_LOCK_BUSY");
      assert.equal(caught.details.stale, undefined);
      assert.deepEqual(listStaleFiles(paths.currentDir), []);
      const cur = JSON.parse(fs.readFileSync(paths.lockFile, "utf8"));
      assert.equal(cur.token, "racer-B");
    }
  });
});
