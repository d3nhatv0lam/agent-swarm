import { allocate } from "./allocate.mjs";

export function createInvoice(lines) {
  for (const { amountCents } of lines) {
    if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new RangeError("amountCents must be whole cents, zero or more");
  }
  return { lines: lines.map((line) => ({ ...line })) };
}

/** Spreads a discount (positive) or a credit note (negative) over the lines. */
export function applyAdjustment(invoice, totalCents) {
  const parts = allocate(totalCents, invoice.lines.map((line) => line.amountCents));
  return { ...invoice, lines: invoice.lines.map((line, i) => ({ ...line, adjustmentCents: parts[i] })) };
}
