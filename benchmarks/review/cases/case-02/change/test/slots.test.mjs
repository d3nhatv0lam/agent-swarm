import assert from "node:assert/strict";
import { test } from "node:test";
import { createMeeting, WORK_DAY } from "../src/meeting.mjs";
import { freeSlots } from "../src/slots.mjs";

const free = (...meetings) => freeSlots(WORK_DAY, meetings.map(([start, end]) => createMeeting(start, end))).map((s) => [s.start, s.end]);

test("AC-1 (TC-01): the whole day without meetings, two gaps around one meeting", () => {
  assert.deepEqual(free(), [[540, 1080]]);
  assert.deepEqual(free([600, 660]), [[540, 600], [660, 1080]]);
});

test("AC-1: a gap of one minute is kept, and no empty slot at either end", () => {
  assert.deepEqual(free([540, 600], [601, 1080]), [[600, 601]]);
});

test("AC-2 (TC-02): overlapping, touching, equal and contained meetings leave no gap between them", () => {
  assert.deepEqual(free([600, 660], [630, 700]), [[540, 600], [700, 1080]]);
  assert.deepEqual(free([600, 660], [660, 700]), [[540, 600], [700, 1080]]);
  assert.deepEqual(free([600, 660], [600, 660]), [[540, 600], [660, 1080]]);
  assert.deepEqual(free([600, 800], [650, 700], [750, 780]), [[540, 600], [800, 1080]]);
});

test("AC-3 (TC-03): only the part inside working hours counts", () => {
  assert.deepEqual(free([500, 600]), [[600, 1080]]);
  assert.deepEqual(free([1000, 1200]), [[540, 1000]]);
  assert.deepEqual(free([400, 500], [1100, 1200]), [[540, 1080]]);
  assert.deepEqual(free([400, 540], [1080, 1200]), [[540, 1080]]);
  assert.deepEqual(free([0, 1440]), []);
  assert.deepEqual(free([540, 1080], [1100, 1200]), []);
});

test("AC-4 (TC-04): any order works and the list is unchanged", () => {
  const meetings = [createMeeting(900, 960), createMeeting(600, 660)];
  const copy = structuredClone(meetings);
  assert.deepEqual(freeSlots(WORK_DAY, meetings), [{ start: 540, end: 600 }, { start: 660, end: 900 }, { start: 960, end: 1080 }]);
  assert.deepEqual(meetings, copy);
});
