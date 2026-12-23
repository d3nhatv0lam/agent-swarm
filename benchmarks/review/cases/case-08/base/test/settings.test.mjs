import assert from "node:assert/strict";
import { test } from "node:test";
import { readSettings } from "../src/settings.mjs";

test("retries defaults to 3", () => {
  assert.equal(readSettings({}).retries, 3);
  assert.equal(readSettings({ retries: 0 }).retries, 0);
});
