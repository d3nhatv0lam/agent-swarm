import { parseDuration } from "./duration.mjs";

/** Settings with defaults filled in. */
export function readSettings(raw) {
  return {
    retries: raw.retries ?? 3,
    timeoutSeconds: raw.timeout === undefined ? 30 : parseDuration(raw.timeout)
  };
}
