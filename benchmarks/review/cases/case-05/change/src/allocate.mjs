/** Splits totalCents in proportion to the weights (largest remainder method). */
export function allocate(totalCents, weights) {
  if (!Number.isSafeInteger(totalCents)) throw new RangeError("totalCents must be whole cents");
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new RangeError("at least one weight must be above zero");

  const exact = weights.map((weight) => (totalCents * weight) / sum);
  const parts = exact.map((value) => Math.trunc(value));
  const left = totalCents - parts.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - parts[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let i = 0; i < left; i++) parts[byRemainder[i].index] += 1;
  return parts;
}
