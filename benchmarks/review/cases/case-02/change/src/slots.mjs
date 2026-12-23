/** Gaps between the meetings, inside `day`, in time order. */
export function freeSlots(day, meetings) {
  const free = [];
  let cursor = day.start;
  for (const { start, end } of [...meetings].sort((a, b) => a.start - b.start)) {
    if (cursor >= day.end) break;
    if (start > cursor) free.push({ start: cursor, end: Math.min(start, day.end) });
    cursor = Math.max(cursor, end);
  }
  if (cursor < day.end) free.push({ start: cursor, end: day.end });
  return free;
}
