import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvoice } from "../src/invoice.mjs";

test("createInvoice copies its lines", () => {
  const line = { name: "Desk", amountCents: 100 };
  const invoice = createInvoice([line]);
  assert.deepEqual(invoice, { lines: [line] });
  assert.notEqual(invoice.lines[0], line);
});

test("createInvoice rejects fractional and negative amounts", () => {
  for (const amountCents of [1.5, -1, "10"]) assert.throws(() => createInvoice([{ amountCents }]), RangeError);
});
