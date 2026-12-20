import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_FILE_BYTES, fail } from "./cmd/common.mjs";

export const LOCK_BUSY_EXIT = 73;

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

const STALE_CORRUPT_MS = 5000;

function readLockJson(filePath, fsImpl = fs) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  try {
    const raw = fsImpl.readFileSync(filePath, "utf8");
    if (!raw.trim()) {
      return { holder: null, raw: null, mtimeMs: st.mtimeMs, corrupt: true };
    }
    const parsed = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      return { holder: parsed, raw, mtimeMs: st.mtimeMs, corrupt: false };
    }
    return { holder: null, raw: null, mtimeMs: st.mtimeMs, corrupt: true };
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    return { holder: null, raw: null, mtimeMs: st.mtimeMs, corrupt: true };
  }
}

function isReclaimable(read, currentHost, checkAlive = isPidAlive, nowMs = Date.now(), staleMs = STALE_CORRUPT_MS) {
  if (!read) return false;
  if (read.corrupt) {
    return typeof read.mtimeMs === "number" && nowMs - read.mtimeMs >= staleMs;
  }
  const holder = read.holder;
  return (
    holder !== null &&
    holder !== undefined &&
    holder.host === currentHost &&
    Number.isInteger(holder.pid) &&
    !checkAlive(holder.pid)
  );
}

function writeLockDirect(lockFile, payload, fsImpl = fs) {
  const fd = fsImpl.openSync(lockFile, "wx");
  try {
    fsImpl.writeFileSync(fd, payload, "utf8");
    fsImpl.fsyncSync(fd);
  } finally {
    fsImpl.closeSync(fd);
  }
}

function acquireLock(paths, opts = {}) {
  const fsImpl = opts.fs ? { ...fs, ...opts.fs } : fs;
  const checkAlive = opts.isPidAlive ?? isPidAlive;
  const nowFn = typeof opts.now === "function" ? opts.now : Date.now;
  const staleMs = typeof opts.staleCorruptMs === "number" ? opts.staleCorruptMs : STALE_CORRUPT_MS;
  const lockFile = paths.lockFile;

  const ownToken = crypto.randomBytes(16).toString("hex");
  const currentHost = os.hostname();
  const payload = JSON.stringify({
    pid: process.pid,
    host: currentHost,
    token: ownToken,
    at: new Date().toISOString()
  });

  let acquired = false;
  let lastHolder = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const tmpLock = `${lockFile}.tmp-${process.pid}-${ownToken.slice(0, 8)}`;
      const fd = fsImpl.openSync(tmpLock, "wx");
      try {
        try {
          fsImpl.writeFileSync(fd, payload, "utf8");
          fsImpl.fsyncSync(fd);
        } finally {
          fsImpl.closeSync(fd);
        }
        try {
          fsImpl.linkSync(tmpLock, lockFile);
        } catch (linkErr) {
          if (linkErr?.code === "EPERM" || linkErr?.code === "ENOTSUP" || linkErr?.code === "EXDEV") {
            writeLockDirect(lockFile, payload, fsImpl);
          } else {
            throw linkErr;
          }
        }
      } finally {
        try {
          fsImpl.unlinkSync(tmpLock);
        } catch {}
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
        fail("E_NO_RUN", { currentDir: path.dirname(lockFile) }, "No active run");
      }
      if (err?.code !== "EEXIST") throw err;
      const read = readLockJson(lockFile, fsImpl);
      if (read === undefined) continue;
      const holder = read ? read.holder : null;
      lastHolder = holder;
      if (isReclaimable(read, currentHost, checkAlive, nowFn(), staleMs)) {
        const stalePath = `${lockFile}.stale.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`;
        try {
          fsImpl.renameSync(lockFile, stalePath);
        } catch {
          continue;
        }
        const movedRead = readLockJson(stalePath, fsImpl);
        const moved = movedRead ? movedRead.holder : null;
        if (moved && !isReclaimable(movedRead, currentHost, checkAlive, nowFn(), staleMs)) {
          let restored = false;
          try {
            fsImpl.linkSync(stalePath, lockFile);
            restored = true;
          } catch (linkErr) {
            if (linkErr?.code === "EEXIST") {
              restored = true;
            } else if (
              linkErr?.code === "EPERM" ||
              linkErr?.code === "ENOTSUP" ||
              linkErr?.code === "EXDEV"
            ) {
              try {
                writeLockDirect(lockFile, movedRead.raw, fsImpl);
                restored = true;
              } catch (wErr) {
                if (wErr?.code === "EEXIST") {
                  restored = true;
                }
              }
            }
          }
          if (restored) {
            try {
              fsImpl.unlinkSync(stalePath);
            } catch {}
            fail("E_LOCK_BUSY", { pid: moved.pid ?? null, host: moved.host ?? null }, "Run lock is busy");
          }
          fail(
            "E_LOCK_BUSY",
            { pid: moved.pid ?? null, host: moved.host ?? null, stale: stalePath },
            "Run lock is busy"
          );
        }
        try {
          fsImpl.unlinkSync(stalePath);
        } catch {}
        continue;
      }
      fail("E_LOCK_BUSY", { pid: holder?.pid ?? null, host: holder?.host ?? null }, "Run lock is busy");
    }
  }

  if (!acquired) {
    fail("E_LOCK_BUSY", { pid: lastHolder?.pid ?? null, host: lastHolder?.host ?? null }, "Run lock is busy");
  }

  return { lockFile, ownToken, fsImpl };
}

function releaseLock({ lockFile, ownToken, fsImpl }) {
  const currentRead = readLockJson(lockFile, fsImpl);
  const current = currentRead ? currentRead.holder : null;
  if (current && current.token === ownToken) {
    try {
      fsImpl.unlinkSync(lockFile);
    } catch {}
  }
}

// shortcut: the 3-racer dead-lock reclaim window stays; upgrade to an fcntl-style lock if it is ever observed.
export function withRunLock(paths, fn, opts = {}) {
  const handle = acquireLock(paths, opts);
  try {
    return fn();
  } finally {
    releaseLock(handle);
  }
}

export async function withRunLockAsync(paths, fn, opts = {}) {
  const handle = acquireLock(paths, opts);
  try {
    return await fn();
  } finally {
    releaseLock(handle);
  }
}
