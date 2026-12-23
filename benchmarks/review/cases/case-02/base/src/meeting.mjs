export const WORK_DAY = Object.freeze({ start: 540, end: 1080 });

export function createMeeting(start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end)) throw new TypeError("start and end must be whole minutes");
  if (start < 0 || end > 1440 || start >= end) throw new RangeError("a meeting must start before it ends, within one day");
  return { start, end };
}
