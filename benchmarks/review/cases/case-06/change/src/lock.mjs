import { randomUUID } from "node:crypto";
import fs from "node:fs";

export const STALE_MS = 10 * 60 * 1000;

function isStale(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat === undefined || Date.now() - stat.mtimeMs > STALE_MS;
}

/** Returns a token when the lock was taken, or null when another process holds it. */
export function acquireLock(file) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // "wx" fails when the file exists, so only one process can create it.
      fs.writeFileSync(file, token, { flag: "wx" });
      return token;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    if (!isStale(file)) return null;
    fs.rmSync(file, { force: true });
  }
  return null;
}

export function releaseLock(file, token) {
  let owner;
  try {
    owner = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  if (owner === token) fs.rmSync(file, { force: true });
}
