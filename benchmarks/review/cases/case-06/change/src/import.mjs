import path from "node:path";
import { acquireLock, releaseLock } from "./lock.mjs";

/** Runs the import job for a data folder, unless another import is running there. */
export async function runImport(dir, job) {
  const lockFile = path.join(dir, "import.lock");
  const token = acquireLock(lockFile);
  if (token === null) return { skipped: true };
  try {
    return { skipped: false, rows: await job(dir) };
  } finally {
    releaseLock(lockFile, token);
  }
}
