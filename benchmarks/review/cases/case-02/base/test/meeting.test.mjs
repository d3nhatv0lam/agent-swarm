import assert from "node:assert/strict";
import { test } from "node:test";
import { createMeeting } from "../src/meeting.mjs";

test("createMeeting accepts whole minutes in order", () => {
  assert.deepEqual(createMeeting(600, 630), { start: 600, end: 630 });
});

test("createMeeting rejects empty, reversed, fractional and out-of-day meetings", () => {
  assert.throws(() => createMeeting(600, 600), RangeError);
  assert.throws(() => createMeeting(630, 600), RangeError);
  assert.throws(() => createMeeting(-1, 600), RangeError);
  assert.throws(() => createMeeting(600, 1441), RangeError);
  assert.throws(() => createMeeting(600.5, 630), TypeError);
});
