export function checkGreen(run, fp) {
  const entry = run?.verify;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { code: "E_NO_EVIDENCE", details: { reason: "MISSING" } };
  }
  if (!entry.ok) {
    return { code: "E_NO_EVIDENCE", details: { reason: "NOT_OK" } };
  }
  if (entry.contentFp !== fp) {
    return {
      code: "E_NO_EVIDENCE",
      details: { reason: "STALE", expected: entry.contentFp, actual: fp }
    };
  }
  return null;
}
