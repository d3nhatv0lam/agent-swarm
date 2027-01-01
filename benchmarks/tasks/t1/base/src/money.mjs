/** "12.50" -> 1250. Null for anything that is not an amount above zero with at most two decimals. */
export function toCents(text) {
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text ?? "")) return null;
  const [whole, part = ""] = text.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0")) || null;
}

export const fromCents = (cents) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
