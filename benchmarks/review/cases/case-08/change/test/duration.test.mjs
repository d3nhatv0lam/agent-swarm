import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDuration } from "../src/duration.mjs";
import { readSettings } from "../src/settings.mjs";

test("AC-1 (TC-01): hours, minutes and seconds, alone and combined", () => {
  for (const [text, seconds] of [["2h", 7200], ["5m", 300], ["45s", 45], ["1h30m", 5400], ["1h5s", 3605], ["2m3s", 123], ["1h2m3s", 3723], ["90m", 5400], ["0h5s", 5], ["007s", 7]]) {
    assert.equal(parseDuration(text), seconds, text);
  }
});

test("AC-2 (TC-02): any other form is refused and shown", () => {
  for (const text of ["30m1h", "1s1s", "5d", "90", "h", "1h 30m", " 5s", "5s ", "5s\n", "-5s", "+5s", "1.5h", "5S", "", null, undefined, 90, ["5s"]]) {
    assert.throws(() => parseDuration(text), { name: "TypeError" }, JSON.stringify(text));
  }
  assert.throws(() => parseDuration("5d"), /"5d"/);
});

test("AC-3 (TC-03): above zero and at most 24 hours", () => {
  assert.equal(parseDuration("1s"), 1);
  assert.equal(parseDuration("24h"), 86400);
  for (const text of ["0s", "0h0m0s", "24h1s", "86401s", `${"9".repeat(400)}h`]) {
    assert.throws(() => parseDuration(text), { name: "RangeError" }, text.slice(0, 20));
  }
});

test("AC-4 (TC-04): the settings use the duration, 30 seconds without one, and refuse a bad one", () => {
  assert.deepEqual(readSettings({ timeout: "1m" }), { retries: 3, timeoutSeconds: 60 });
  assert.deepEqual(readSettings({}), { retries: 3, timeoutSeconds: 30 });
  assert.throws(() => readSettings({ timeout: "" }), { name: "TypeError" });
  assert.throws(() => readSettings({ timeout: null }), { name: "TypeError" });
});
