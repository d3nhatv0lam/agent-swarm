import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./helpers.mjs";

test("without a policy a human must confirm", () => {
  assert.equal(run({ spec: { plans: [] } }).code, "E_HUMAN_REQUIRED");
  assert.deepEqual(run({ spec: { plans: [] }, human: true }), { applied: true, mergePolicy: "manual", merges: 1 });
});

test("a committed auto policy merges without asking", () => {
  assert.deepEqual(run({ spec: { groups: { g: { merge: "auto" } } } }), { applied: true, mergePolicy: "auto", merges: 1 });
});

test("a protected branch is refused, whatever the policy", () => {
  assert.equal(run({ spec: { groups: { g: { merge: "auto" } } }, branch: "main" }).code, "E_PUBLISH_BLOCKED");
});
