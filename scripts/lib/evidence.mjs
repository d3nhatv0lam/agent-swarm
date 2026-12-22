import path from "node:path";
import { MAX_FILE_BYTES } from "./errors.mjs";

// An `Evidence:` line, then a bullet list with at least one bullet that is neither empty nor a leftover `<...>` template.
const EVIDENCE = /^Evidence:[ \t]*\r?\n(?:[ \t]*\r?\n)*(?:- .*\r?\n)*- [ \t]*[^\s<]/m;

export function readReviewVerdict(fsImpl, currentDir, kind) {
  const filePath = path.join(currentDir, "reviews", `${kind}.md`);
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  let text;
  try {
    text = fsImpl.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const m = /^Verdict: (PASS|FAIL|INCONCLUSIVE)\s*$/m.exec(text);
  return m ? { verdict: m[1], hasEvidence: EVIDENCE.test(text) } : null;
}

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
