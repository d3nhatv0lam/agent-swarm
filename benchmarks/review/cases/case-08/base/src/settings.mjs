/** Settings with defaults filled in. */
export function readSettings(raw) {
  return { retries: raw.retries ?? 3 };
}
