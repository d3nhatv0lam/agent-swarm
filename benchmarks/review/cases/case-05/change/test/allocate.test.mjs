import assert from "node:assert/strict";
import { test } from "node:test";
import { allocate } from "../src/allocate.mjs";
import { applyAdjustment, createInvoice } from "../src/invoice.mjs";

const sum = (parts) => parts.reduce((a, b) => a + b, 0);

test("AC-1 (TC-01): splits in proportion and adds up to the total", () => {
  assert.deepEqual(allocate(1000, [1, 1]), [500, 500]);
  assert.deepEqual(allocate(1000, [3000, 1000]), [750, 250]);
  assert.deepEqual(allocate(0, [5, 5]), [0, 0]);
  for (const total of [1, 99, 100, 101, 9999]) assert.equal(sum(allocate(total, [333, 333, 334, 0, 17])), total);
});

test("AC-2 (TC-02): left-over cents go to the largest remainders, the earlier line first", () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(200, [1, 1, 1]), [67, 67, 66]);
  assert.deepEqual(allocate(10, [15, 85]), [2, 8]);
  assert.deepEqual(allocate(10, [14, 86]), [1, 9]);
});

test("AC-3 (TC-03): a credit note is split over the lines", () => {
  const invoice = createInvoice([{ name: "Desk", amountCents: 3000 }, { name: "Lamp", amountCents: 1000 }]);
  assert.deepEqual(applyAdjustment(invoice, -400).lines, [
    { name: "Desk", amountCents: 3000, adjustmentCents: -300 },
    { name: "Lamp", amountCents: 1000, adjustmentCents: -100 }
  ]);
});

test("AC-4 (TC-04): nothing to split over, or a fractional total", () => {
  assert.throws(() => allocate(100, []), RangeError);
  assert.throws(() => allocate(100, [0, 0]), RangeError);
  assert.throws(() => allocate(10.5, [1]), RangeError);
});
