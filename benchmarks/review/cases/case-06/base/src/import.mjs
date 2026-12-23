/** Runs the import job for a data folder. */
export async function runImport(dir, job) {
  return { skipped: false, rows: await job(dir) };
}
