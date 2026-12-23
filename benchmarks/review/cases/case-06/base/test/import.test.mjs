import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runImport } from "../src/import.mjs";

test("runImport passes the folder to the job and returns its row count", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "import-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(await runImport(dir, async (d) => (d === dir ? 12 : 0)), { skipped: false, rows: 12 });
});
