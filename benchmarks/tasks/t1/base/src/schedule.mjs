import { addDays, dayOfMonth, nextMonth, weekday } from "./dates.mjs";

/** All due dates of a bill from `from` to `to`, both included, in order. */
export function occurrences(bill, from, to) {
  const start = from > bill.start ? from : bill.start;
  const dates = [];
  if (bill.every === "week") {
    let date = start;
    while (weekday(date) !== bill.on) date = addDays(date, 1);
    for (; date <= to; date = addDays(date, 7)) dates.push(date);
    return dates;
  }
  let [year, month] = start.split("-").map(Number);
  for (;;) {
    const date = dayOfMonth(year, month, bill.on);
    if (date > to) return dates;
    if (date >= start) dates.push(date);
    [year, month] = nextMonth(year, month);
  }
}

export const isPaid = (bill, date) => bill.paid.includes(date);

/** The first unpaid due date on or after a date. Looks ahead two years. */
export function nextDue(bill, after) {
  return occurrences(bill, after, addDays(after, 731)).find((date) => !isPaid(bill, date)) ?? null;
}
