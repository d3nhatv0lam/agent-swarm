export function createSubscription(start, paidMonths = 1) {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(start) ? new Date(`${start}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== start) {
    throw new RangeError(`not a calendar date: ${start}`);
  }
  if (!Number.isInteger(paidMonths) || paidMonths < 1) throw new RangeError("paidMonths must be at least 1");
  return { start, paidMonths };
}
