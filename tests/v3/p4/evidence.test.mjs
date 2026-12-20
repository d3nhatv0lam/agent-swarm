import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "../../../scripts/lib/cmd/common.mjs";
import { DEFAULT_TEST_GLOBS } from "../../../scripts/lib/plancheck.mjs";
import { makeTempDir } from "../helpers.mjs";

const EVIDENCE_MOD = "../../../scripts/lib/evidence.mjs";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const NOW = "2026-12-20T12:00:00.000Z";
const LATER = "2026-12-20T12:05:00.000Z";

function makeRun(overrides = {}) {
  return {
    tasks: [
      { id: "t-test", role: "test-agent", globs: ["tests/**"], state: "done" },
      { id: "t-1", role: "code-agent", globs: ["src/**"], state: "pending" }
    ],
    verify: [],
    ...overrides
  };
}

describe("AC-2, AC-3, AC-4, AC-5 / TC-01, TC-02: evidence.mjs unit tests", () => {
  test("AC-4, AC-5: isBuilder returns true only for non-test-agent tasks with at least one glob", async () => {
    const { isBuilder } = await import(EVIDENCE_MOD);

    assert.equal(isBuilder({ role: "code-agent", globs: ["src/**"] }), true);
    assert.equal(isBuilder({ role: "docs-agent", globs: ["docs/**"] }), true);
    assert.equal(isBuilder({ role: "ui-agent", globs: ["ui/**"] }), true);
    assert.equal(isBuilder({ role: "security-agent", globs: ["sec/**"] }), true);

    assert.equal(isBuilder({ role: "test-agent", globs: ["tests/**"] }), false);
    assert.equal(isBuilder({ role: "test-agent", globs: [] }), false);
    assert.equal(isBuilder({ role: "code-agent", globs: [] }), false);
    assert.equal(isBuilder({ role: "docs-agent", globs: [] }), false);
  });

  test("AC-2 / TC-01: splitTestFiles classifies runnable, support, and deleted test-glob paths", async () => {
    const { splitTestFiles } = await import(EVIDENCE_MOD);

    const changed = [
      "README.md",
      "app.test.mjs",
      "src/app.js",
      "src/widget.spec.ts",
      "tests/a.test.mjs",
      "tests/deleted.test.mjs",
      "tests/fixtures/sample.json",
      "tests/helpers.mjs",
      "tests/removed-helper.mjs"
    ];
    const missing = new Set(["tests/deleted.test.mjs", "tests/removed-helper.mjs"]);
    const res = splitTestFiles(changed, DEFAULT_TEST_GLOBS, (p) => !missing.has(p));

    assert.deepEqual([...res.runnable].sort(), ["app.test.mjs", "src/widget.spec.ts", "tests/a.test.mjs"]);
    assert.deepEqual([...res.support].sort(), ["tests/fixtures/sample.json", "tests/helpers.mjs"]);
    assert.deepEqual([...res.deleted].sort(), ["tests/deleted.test.mjs", "tests/removed-helper.mjs"]);

    const custom = splitTestFiles(
      ["spec/a.test.js", "spec/util.js", "spec/old.js", "tests/ignored.test.js"],
      ["spec/**"],
      (p) => p !== "spec/old.js"
    );
    assert.deepEqual(custom.runnable, ["spec/a.test.js"]);
    assert.deepEqual(custom.support, ["spec/util.js"]);
    assert.deepEqual(custom.deleted, ["spec/old.js"]);

    const empty = splitTestFiles([], DEFAULT_TEST_GLOBS, () => true);
    assert.deepEqual(empty, { runnable: [], support: [], deleted: [] });
  });

  test("AC-2, AC-3 / TC-02: redChecked selects runnable files with word-bounded AC ids and skips maintenance/unreadable files", async () => {
    const { redChecked } = await import(EVIDENCE_MOD);

    const contents = new Map([
      ["tests/ac1.test.mjs", "test('AC-1: creates run', () => {});"],
      ["tests/ac10.test.mjs", "test('AC-10: other criterion', () => {});"],
      ["tests/prefixed.test.mjs", "test('P4-AC-1: matches AC-1 on word boundary', () => {});"],
      ["tests/maintenance.test.mjs", "test('legacy test without any AC id', () => {});"],
      ["tests/unreadable.test.mjs", null]
    ]);
    const runnable = Array.from(contents.keys());
    const selected = redChecked(runnable, ["AC-1"], (rel) => contents.get(rel) ?? null);

    assert.deepEqual([...selected].sort(), ["tests/ac1.test.mjs", "tests/prefixed.test.mjs"]);
    assert.deepEqual(redChecked([], ["AC-1"], () => "AC-1"), []);
    assert.deepEqual(redChecked(runnable, [], (rel) => contents.get(rel) ?? null), []);
  });

  test("AC-3 / TC-01, TC-02: unreferencedAcs enforces word boundaries (AC-1 vs AC-10, P4-AC-1) and handles empty/unreadable files", async () => {
    const { unreferencedAcs } = await import(EVIDENCE_MOD);

    // TC-01: zero runnable files -> every AC is missing
    assert.deepEqual(unreferencedAcs(["AC-1", "AC-2"], [], () => ""), ["AC-1", "AC-2"]);

    // TC-02: AC-1 does not match AC-10, AC-1_extra, or XAC-1
    const nonMatching = new Map([
      ["tests/a.test.mjs", "AC-10 AC-1_extra XAC-1 AC-11"]
    ]);
    assert.deepEqual(
      unreferencedAcs(["AC-1"], ["tests/a.test.mjs"], (rel) => nonMatching.get(rel) ?? null),
      ["AC-1"]
    );

    // TC-02: P4-AC-1 does match AC-1
    const prefixed = new Map([
      ["tests/p4.test.mjs", "// P4-AC-1 covers verify"]
    ]);
    assert.deepEqual(
      unreferencedAcs(["AC-1"], ["tests/p4.test.mjs"], (rel) => prefixed.get(rel) ?? null),
      []
    );

    // Unreadable file (null) contributes nothing
    const partial = new Map([
      ["tests/one.test.mjs", "AC-1"],
      ["tests/oversized.test.mjs", null]
    ]);
    assert.deepEqual(
      unreferencedAcs(["AC-1", "AC-2"], ["tests/one.test.mjs", "tests/oversized.test.mjs"], (rel) => partial.get(rel) ?? null),
      ["AC-2"]
    );

    // Multiple files together cover all ACs
    const full = new Map([
      ["tests/one.test.mjs", "AC-1"],
      ["tests/two.test.mjs", "AC-2"]
    ]);
    assert.deepEqual(
      unreferencedAcs(["AC-1", "AC-2"], ["tests/one.test.mjs", "tests/two.test.mjs"], (rel) => full.get(rel) ?? null),
      []
    );
  });

  test("AC-3 / TC-02, TC-05: readCapped reads up to exact 1 MB, returns null for 1 MB + 1 byte, directories, missing files, and symlinks", async (t) => {
    const { readCapped, unreferencedAcs } = await import(EVIDENCE_MOD);
    const root = makeTempDir(t, "swarm-ev-");

    fs.mkdirSync(path.join(root, "tests"), { recursive: true });
    fs.writeFileSync(path.join(root, "tests", "small.test.mjs"), "// AC-1\n", "utf8");
    assert.equal(readCapped(root, "tests/small.test.mjs"), "// AC-1\n");

    // Exact 1 MB (1,048,576 bytes) is readable and scanned
    const marker = "AC-1";
    const exactContent = " ".repeat(MAX_FILE_BYTES - marker.length) + marker;
    assert.equal(Buffer.byteLength(exactContent, "utf8"), MAX_FILE_BYTES);
    fs.writeFileSync(path.join(root, "tests", "exact-1mb.test.mjs"), exactContent, "utf8");
    const exactRead = readCapped(root, "tests/exact-1mb.test.mjs");
    assert.equal(typeof exactRead, "string");
    assert.equal(Buffer.byteLength(exactRead, "utf8"), MAX_FILE_BYTES);
    assert.deepEqual(
      unreferencedAcs(["AC-1"], ["tests/exact-1mb.test.mjs"], (rel) => readCapped(root, rel)),
      []
    );

    // 1 MB + 1 byte (1,048,577 bytes) is unreadable (null) and contributes nothing
    const overContent = `${exactContent} `;
    assert.equal(Buffer.byteLength(overContent, "utf8"), MAX_FILE_BYTES + 1);
    fs.writeFileSync(path.join(root, "tests", "over-1mb.test.mjs"), overContent, "utf8");
    assert.equal(readCapped(root, "tests/over-1mb.test.mjs"), null);
    assert.deepEqual(
      unreferencedAcs(["AC-1"], ["tests/over-1mb.test.mjs"], (rel) => readCapped(root, rel)),
      ["AC-1"]
    );

    // Missing file and directory return null
    assert.equal(readCapped(root, "tests/missing.test.mjs"), null);
    assert.equal(readCapped(root, "tests"), null);

    // Symlink returns null (POSIX)
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(root, "tests", "small.test.mjs"), path.join(root, "tests", "link.test.mjs"));
      assert.equal(readCapped(root, "tests/link.test.mjs"), null);
    }
  });

  test("AC-1, AC-2 / TC-03: latestEntry and recordEntry keep at most one entry per mode without mutating input", async () => {
    const { latestEntry, recordEntry } = await import(EVIDENCE_MOD);

    const g1 = { at: NOW, mode: "green", exit: 1, ok: false, timedOut: false, contentFp: FP_A };
    const r1 = { at: NOW, mode: "red", exit: 0, ok: true, timedOut: false, contentFp: FP_A, files: ["tests/a.test.mjs"] };
    const g2 = { at: LATER, mode: "green", exit: 0, ok: true, timedOut: false, contentFp: FP_B };
    const r2 = { at: LATER, mode: "red", exit: 0, ok: true, timedOut: false, contentFp: FP_B, files: ["tests/b.test.mjs"] };

    assert.equal(latestEntry({}, "green") ?? null, null);
    assert.equal(latestEntry({ verify: [] }, "red") ?? null, null);
    assert.deepEqual(latestEntry({ verify: [g1, g2] }, "green"), g2);

    const run0 = {};
    const v1 = recordEntry(run0, g1);
    assert.deepEqual(v1, [g1]);
    assert.equal(run0.verify, undefined);

    const run1 = { verify: v1 };
    const v2 = recordEntry(run1, r1);
    assert.equal(v2.length, 2);
    assert.deepEqual(latestEntry({ verify: v2 }, "green"), g1);
    assert.deepEqual(latestEntry({ verify: v2 }, "red"), r1);
    assert.equal(v1.length, 1);

    const v3 = recordEntry({ verify: v2 }, g2);
    assert.equal(v3.length, 2);
    assert.equal(v3.filter((e) => e.mode === "green").length, 1);
    assert.deepEqual(latestEntry({ verify: v3 }, "green"), g2);
    assert.deepEqual(latestEntry({ verify: v3 }, "red"), r1);

    const v4 = recordEntry({ verify: v3 }, r2);
    assert.equal(v4.length, 2);
    assert.equal(v4.filter((e) => e.mode === "red").length, 1);
    assert.deepEqual(latestEntry({ verify: v4 }, "green"), g2);
    assert.deepEqual(latestEntry({ verify: v4 }, "red"), r2);
  });

  test("AC-4 / TC-01: checkGreen returns null on matching ok green entry, or E_NO_EVIDENCE with MISSING, NOT_OK, STALE (never throws)", async () => {
    const { checkGreen } = await import(EVIDENCE_MOD);

    // MISSING: no verify array, empty array, or only red entry
    const m1 = checkGreen({}, FP_A);
    assert.equal(m1?.code, "E_NO_EVIDENCE");
    assert.equal(m1?.details?.reason, "MISSING");

    const m2 = checkGreen({ verify: [] }, FP_A);
    assert.equal(m2?.code, "E_NO_EVIDENCE");
    assert.equal(m2?.details?.reason, "MISSING");

    const m3 = checkGreen(
      { verify: [{ at: NOW, mode: "red", exit: 0, ok: true, contentFp: FP_A, files: ["tests/a.test.mjs"] }] },
      FP_A
    );
    assert.equal(m3?.code, "E_NO_EVIDENCE");
    assert.equal(m3?.details?.reason, "MISSING");

    // NOT_OK
    const notOk = checkGreen(
      { verify: [{ at: NOW, mode: "green", exit: 1, ok: false, timedOut: false, contentFp: FP_A }] },
      FP_A
    );
    assert.equal(notOk?.code, "E_NO_EVIDENCE");
    assert.equal(notOk?.details?.reason, "NOT_OK");

    // STALE (with expected and actual)
    const stale = checkGreen(
      { verify: [{ at: NOW, mode: "green", exit: 0, ok: true, timedOut: false, contentFp: FP_A }] },
      FP_B
    );
    assert.equal(stale?.code, "E_NO_EVIDENCE");
    assert.equal(stale?.details?.reason, "STALE");
    assert.equal(stale?.details?.expected, FP_A);
    assert.equal(stale?.details?.actual, FP_B);

    // Passing green entry at matching contentFp -> null
    const ok = checkGreen(
      { verify: [{ at: NOW, mode: "green", exit: 0, ok: true, timedOut: false, contentFp: FP_A }] },
      FP_A
    );
    assert.equal(ok, null);
  });

  test("AC-5 / TC-01, TC-02, TC-03: checkRed returns null when valid, or E_RED_REQUIRED with MISSING, NOT_OK, FILES_CHANGED, TEST_TASK_RUNNING (never throws)", async () => {
    const { checkRed } = await import(EVIDENCE_MOD);

    // MISSING
    const m0 = checkRed({ tasks: makeRun().tasks }, ["tests/a.test.mjs"]);
    assert.equal(m0?.code, "E_RED_REQUIRED");
    assert.equal(m0?.details?.reason, "MISSING");

    const m1 = checkRed(makeRun({ verify: [] }), ["tests/a.test.mjs"]);
    assert.equal(m1?.code, "E_RED_REQUIRED");
    assert.equal(m1?.details?.reason, "MISSING");

    const m2 = checkRed(
      makeRun({ verify: [{ at: NOW, mode: "green", exit: 0, ok: true, contentFp: FP_A }] }),
      ["tests/a.test.mjs"]
    );
    assert.equal(m2?.code, "E_RED_REQUIRED");
    assert.equal(m2?.details?.reason, "MISSING");

    // NOT_OK
    const notOk = checkRed(
      makeRun({
        verify: [{ at: NOW, mode: "red", exit: 1, ok: false, contentFp: FP_A, files: ["tests/a.test.mjs"] }]
      }),
      ["tests/a.test.mjs"]
    );
    assert.equal(notOk?.code, "E_RED_REQUIRED");
    assert.equal(notOk?.details?.reason, "NOT_OK");

    // FILES_CHANGED (added and removed)
    const changed = checkRed(
      makeRun({
        verify: [
          {
            at: NOW,
            mode: "red",
            exit: 0,
            ok: true,
            contentFp: FP_A,
            files: ["tests/a.test.mjs", "tests/b.test.mjs"]
          }
        ]
      }),
      ["tests/b.test.mjs", "tests/c.test.mjs"]
    );
    assert.equal(changed?.code, "E_RED_REQUIRED");
    assert.equal(changed?.details?.reason, "FILES_CHANGED");
    assert.deepEqual(changed?.details?.added, ["tests/c.test.mjs"]);
    assert.deepEqual(changed?.details?.removed, ["tests/a.test.mjs"]);

    // TC-03: new AC-referencing test file added after red run -> FILES_CHANGED
    const addedOnly = checkRed(
      makeRun({
        verify: [{ at: NOW, mode: "red", exit: 0, ok: true, contentFp: FP_A, files: ["tests/a.test.mjs"] }]
      }),
      ["tests/a.test.mjs", "tests/new.test.mjs"]
    );
    assert.equal(addedOnly?.code, "E_RED_REQUIRED");
    assert.equal(addedOnly?.details?.reason, "FILES_CHANGED");
    assert.deepEqual(addedOnly?.details?.added, ["tests/new.test.mjs"]);
    assert.deepEqual(addedOnly?.details?.removed, []);

    // TEST_TASK_RUNNING
    const testRunning = checkRed(
      makeRun({
        tasks: [
          { id: "t-test", role: "test-agent", globs: ["tests/**"], state: "running" },
          { id: "t-1", role: "code-agent", globs: ["src/**"], state: "pending" }
        ],
        verify: [{ at: NOW, mode: "red", exit: 0, ok: true, contentFp: FP_A, files: ["tests/a.test.mjs"] }]
      }),
      ["tests/a.test.mjs"]
    );
    assert.equal(testRunning?.code, "E_RED_REQUIRED");
    assert.equal(testRunning?.details?.reason, "TEST_TASK_RUNNING");

    // TC-02: test-agent done, no test task running, matching files (order-independent) -> null
    const ok = checkRed(
      makeRun({
        verify: [
          {
            at: NOW,
            mode: "red",
            exit: 0,
            ok: true,
            contentFp: FP_A,
            files: ["tests/a.test.mjs", "tests/b.test.mjs"]
          }
        ]
      }),
      ["tests/b.test.mjs", "tests/a.test.mjs"]
    );
    assert.equal(ok, null);
  });
});
