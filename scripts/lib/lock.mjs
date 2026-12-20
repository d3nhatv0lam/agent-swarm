import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPidAlive } from "../run-locked.mjs";
import { MAX_FILE_BYTES, fail } from "./cmd/common.mjs";

function readLockJson(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
      return null;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    return null;
  }
}

function isReclaimable(holder, currentHost) {
  return (
    holder !== null &&
    holder !== undefined &&
    holder.host === currentHost &&
    Number.isInteger(holder.pid) &&
    !isPidAlive(holder.pid)
  );
}

function writeLockDirect(lockFile, payload) {
  const fd = fs.openSync(lockFile, "wx");
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function withRunLock(paths, fn) {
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
      const fd = fs.openSync(tmpLock, "wx");
      try {
        try {
          fs.writeFileSync(fd, payload, "utf8");
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        try {
          fs.linkSync(tmpLock, lockFile);
        } catch (linkErr) {
          if (linkErr?.code === "EPERM" || linkErr?.code === "ENOTSUP" || linkErr?.code === "EXDEV") {
            writeLockDirect(lockFile, payload);
          } else {
            throw linkErr;
          }
        }
      } finally {
        try {
          fs.unlinkSync(tmpLock);
        } catch {}
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
        fail("E_NO_RUN", { currentDir: path.dirname(lockFile) }, "No active run");
      }
      if (err?.code !== "EEXIST") throw err;
      const holder = readLockJson(lockFile);
      if (holder === undefined) continue;
      lastHolder = holder;
      if (isReclaimable(holder, currentHost)) {
        const stalePath = `${lockFile}.stale.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`;
        try {
          fs.renameSync(lockFile, stalePath);
        } catch {
          continue;
        }
        const moved = readLockJson(stalePath);
        if (moved && !isReclaimable(moved, currentHost)) {
          try {
            fs.linkSync(stalePath, lockFile);
          } catch {}
          try {
            fs.unlinkSync(stalePath);
          } catch {}
          fail("E_LOCK_BUSY", { pid: moved.pid ?? null, host: moved.host ?? null }, "Run lock is busy");
        }
        try {
          fs.unlinkSync(stalePath);
        } catch {}
        continue;
      }
      fail("E_LOCK_BUSY", { pid: holder?.pid ?? null, host: holder?.host ?? null }, "Run lock is busy");
    }
  }

  if (!acquired) {
    fail("E_LOCK_BUSY", { pid: lastHolder?.pid ?? null, host: lastHolder?.host ?? null }, "Run lock is busy");
  }

  try {
    return fn();
  } finally {
    const current = readLockJson(lockFile);
    if (current && current.token === ownToken) {
      try {
        fs.unlinkSync(lockFile);
      } catch {}
    }
  }
}
