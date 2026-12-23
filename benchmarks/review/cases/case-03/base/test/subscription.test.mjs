import assert from "node:assert/strict";
import { test } from "node:test";
import { createSubscription } from "../src/subscription.mjs";

test("createSubscription accepts a real date", () => {
  assert.deepEqual(createSubscription("2026-01-31"), { start: "2026-01-31", paidMonths: 1 });
});

test("createSubscription rejects dates that do not exist and bad month counts", () => {
  for (const start of ["2026-02-30", "2026-13-01", "31-01-2026", ""]) assert.throws(() => createSubscription(start), RangeError);
  for (const months of [0, -1, 1.5]) assert.throws(() => createSubscription("2026-01-31", months), RangeError);
});
