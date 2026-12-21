import { describe, test } from "node:test";
import assert from "node:assert/strict";

const EVIDENCE_MOD = "../../../scripts/lib/evidence.mjs";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const NOW = "2026-12-20T12:00:00.000Z";

describe("v3.1 evidence.mjs unit tests", () => {
  test("checkGreen returns null on matching ok verify object, or E_NO_EVIDENCE with MISSING, NOT_OK, STALE (never throws)", async () => {
    const { checkGreen } = await import(EVIDENCE_MOD);

    // MISSING: absent verify, null verify, or non-object (e.g. legacy array)
    for (const run of [{}, { verify: null }, { verify: [] }]) {
      const m = checkGreen(run, FP_A);
      assert.equal(m?.code, "E_NO_EVIDENCE");
      assert.equal(m?.details?.reason, "MISSING");
    }

    // NOT_OK
    const notOk = checkGreen(
      { verify: { at: NOW, exit: 1, ok: false, timedOut: false, contentFp: FP_A } },
      FP_A
    );
    assert.equal(notOk?.code, "E_NO_EVIDENCE");
    assert.equal(notOk?.details?.reason, "NOT_OK");

    // STALE (with expected and actual)
    const stale = checkGreen(
      { verify: { at: NOW, exit: 0, ok: true, timedOut: false, contentFp: FP_A } },
      FP_B
    );
    assert.equal(stale?.code, "E_NO_EVIDENCE");
    assert.equal(stale?.details?.reason, "STALE");
    assert.equal(stale?.details?.expected, FP_A);
    assert.equal(stale?.details?.actual, FP_B);

    // Passing green entry at matching contentFp -> null
    const ok = checkGreen(
      { verify: { at: NOW, exit: 0, ok: true, timedOut: false, contentFp: FP_A } },
      FP_A
    );
    assert.equal(ok, null);
  });
});
