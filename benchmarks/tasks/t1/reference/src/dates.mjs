// Dates are strings like 2026-03-31. All arithmetic is in UTC, so the time zone of the machine never matters.
const DAY = 86_400_000;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const parse = (date) => Date.parse(`${date}T00:00:00Z`);
const format = (ms) => new Date(ms).toISOString().slice(0, 10);

export function isDate(text) {
  return /^\d{4}-\d{2}-\d{2}$/.test(text ?? "") && !Number.isNaN(parse(text)) && format(parse(text)) === text;
}

export const addDays = (date, days) => format(parse(date) + days * DAY);
export const weekday = (date) => WEEKDAYS[new Date(parse(date)).getUTCDay()];
export const isWeekday = (text) => WEEKDAYS.includes(text);

/** The given day of a month; a month that is too short gives its last day. `month` counts from 1. */
export function dayOfMonth(year, month, day) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return format(Date.UTC(year, month - 1, Math.min(day, last)));
}

/** The last day from Monday to Friday of a month. */
export function lastWeekday(year, month) {
  let date = dayOfMonth(year, month, 31);
  while (["sat", "sun"].includes(weekday(date))) date = addDays(date, -1);
  return date;
}

/** The month after the month of a date, as [year, month]. */
export function nextMonth(year, month) {
  return month === 12 ? [year + 1, 1] : [year, month + 1];
}
