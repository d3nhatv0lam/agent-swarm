import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize, capture, refund } from "../src/payment.mjs";

const captured = (cents) => capture(authorize(cents));

test("AC-1 (TC-01): a partial refund is recorded", () => {
  const payment = captured(1000);
  assert.deepEqual(refund(payment, 300), { status: "partially_refunded", authorizedCents: 1000, capturedCents: 1000, refundedCents: 300 });
  assert.equal(payment.refundedCents, 0, "the given payment is unchanged");
});

test("AC-2 (TC-02): a full refund in one part and in two", () => {
  assert.equal(refund(captured(1000), 1000).status, "refunded");
  const twice = refund(refund(captured(1000), 300), 700);
  assert.equal(twice.status, "refunded");
  assert.equal(twice.refundedCents, 1000);
});

test("AC-3 (TC-03): refunds together cannot exceed the captured amount", () => {
  assert.throws(() => refund(captured(1000), 1001), { code: "OVER_REFUND" });
  assert.throws(() => refund(captured(1000), 5000), { code: "OVER_REFUND" });
});

test("AC-4 (TC-04): only a captured payment with money left can be refunded", () => {
  assert.throws(() => refund(authorize(1000), 100), { code: "NOT_REFUNDABLE" });
  assert.throws(() => refund(refund(captured(1000), 1000), 1), { code: "NOT_REFUNDABLE" });
});

test("AC-5 (TC-05): the amount must be whole cents above zero", () => {
  for (const cents of [0, -1, 1.5, NaN, "100", undefined]) {
    assert.throws(() => refund(captured(1000), cents), { code: "BAD_AMOUNT" }, String(cents));
  }
});
