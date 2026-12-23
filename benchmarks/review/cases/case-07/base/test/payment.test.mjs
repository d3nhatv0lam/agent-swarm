import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize, capture } from "../src/payment.mjs";

test("capture takes the authorized amount", () => {
  assert.deepEqual(capture(authorize(1000)), { status: "captured", authorizedCents: 1000, capturedCents: 1000, refundedCents: 0 });
});

test("a payment is captured once", () => {
  assert.throws(() => capture(capture(authorize(1000))), { code: "NOT_AUTHORIZED" });
});
