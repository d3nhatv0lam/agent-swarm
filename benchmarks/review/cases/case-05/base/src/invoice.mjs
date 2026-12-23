export function createInvoice(lines) {
  for (const { amountCents } of lines) {
    if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new RangeError("amountCents must be whole cents, zero or more");
  }
  return { lines: lines.map((line) => ({ ...line })) };
}
