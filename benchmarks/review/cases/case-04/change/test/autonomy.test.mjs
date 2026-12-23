import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../src/config.mjs";
import { run } from "./helpers.mjs";

test("AC-1 (TC-01): autonomy accepts manual and auto only", () => {
  for (const autonomy of ["manual", "auto"]) assert.deepEqual(readConfig(JSON.stringify({ autonomy })), { autonomy });
  for (const autonomy of ["AUTO", "", true, null]) {
    assert.throws(() => readConfig(JSON.stringify({ autonomy })), { code: "E_CONFIG_INVALID" }, String(autonomy));
  }
});

test("AC-2, AC-3 (TC-02): committed merge policy x autonomy", () => {
  for (const [groups, config, applied] of [
    [undefined, null, false],
    [undefined, {}, false],
    [undefined, { autonomy: "manual" }, false],
    [undefined, { autonomy: "auto" }, true],
    [{ g: {} }, { autonomy: "auto" }, true],
    [{ g: { merge: "manual" } }, { autonomy: "auto" }, false],
    [{ g: { merge: "auto" } }, null, true],
    [{ g: { merge: "auto" } }, { autonomy: "manual" }, true]
  ]) {
    const row = `groups=${JSON.stringify(groups)} config=${JSON.stringify(config)}`;
    const result = run({ spec: { plans: [{ id: "01-auth", group: "g" }], groups }, config });
    assert.deepEqual(result, applied ? { applied: true, mergePolicy: "auto", merges: 1 } : { code: "E_HUMAN_REQUIRED", merges: 0 }, row);
  }
});

test("AC-3 (TC-03): a spec that cannot be read means manual", () => {
  for (const specText of [null, "{", "null", "[]", '"auto"']) {
    assert.deepEqual(run({ specText, config: { autonomy: "auto" } }), { code: "E_HUMAN_REQUIRED", merges: 0 }, String(specText));
  }
});

test("AC-4 (TC-04): auto does not open a protected branch", () => {
  assert.deepEqual(run({ spec: { plans: [] }, config: { autonomy: "auto" }, branch: "main" }), { code: "E_PUBLISH_BLOCKED", merges: 0 });
});
