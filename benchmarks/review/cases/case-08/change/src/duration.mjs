const DURATION = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;
const MAX_SECONDS = 24 * 60 * 60;

/** Whole seconds in a text such as "1h30m". */
export function parseDuration(text) {
  const match = typeof text === "string" && text !== "" ? DURATION.exec(text) : null;
  if (!match) throw new TypeError(`invalid duration: ${JSON.stringify(text)} (expected a form like 1h30m or 45s)`);
  const [hours, minutes, seconds] = match.slice(1).map((digits) => Number(digits ?? 0));
  const total = hours * 3600 + minutes * 60 + seconds;
  if (total === 0 || total > MAX_SECONDS) throw new RangeError(`duration must be above zero and at most 24h: ${text}`);
  return total;
}
