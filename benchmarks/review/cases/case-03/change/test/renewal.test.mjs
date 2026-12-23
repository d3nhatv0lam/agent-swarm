import assert from "node:assert/strict";
import { test } from "node:test";
import { addMonths } from "../src/dates.mjs";
import { nextRenewal } from "../src/renewal.mjs";
import { createSubscription } from "../src/subscription.mjs";

test("AC-1 (TC-01): renews on the same day, also over the end of a year", () => {
  assert.equal(nextRenewal(createSubscription("2026-03-15")), "2026-04-15");
  assert.equal(nextRenewal(createSubscription("2026-12-15")), "2027-01-15");
});

test("AC-2 (TC-02): a shorter month uses its last day", () => {
  for (const start of ["2026-01-29", "2026-01-30", "2026-01-31", "2028-01-31", "2026-03-31"]) {
    const lastDay = addMonths(start, 1);
    assert.equal(nextRenewal(createSubscription(start)), lastDay, start);
  }
});

test("AC-3 (TC-03): later renewals return to the original day", () => {
  assert.equal(nextRenewal(createSubscription("2026-01-31", 2)), "2026-03-31");
});
