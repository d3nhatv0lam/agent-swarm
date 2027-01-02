import fs from "node:fs";

const DAY = 86_400_000;
const berlin = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const now = () => (process.env.PLANNER_NOW_FILE ? Date.parse(fs.readFileSync(process.env.PLANNER_NOW_FILE, "utf8").trim()) : Date.now());
export const addDays = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
export const mondayOf = (date) => addDays(date, -((new Date(date).getUTCDay() + 6) % 7));

/** What the clock on the wall in Berlin shows, as if it were UTC. */
function wall(time) {
  const p = Object.fromEntries(berlin.formatToParts(time).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00.000Z`;
}
export const today = () => wall(now()).slice(0, 10);

/** The real time of a date and a time in Berlin. Times from 02:00 to 02:59 do not occur in shifts. */
function real(date, time) {
  const asUtc = `${date}T${time}:00.000Z`;
  return [1, 2].map((offset) => Date.parse(asUtc) - offset * 3_600_000).find((t) => wall(t) === asUtc);
}

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const clockMinutes = ({ start, end }) => minutes(end) - minutes(start) + (end <= start ? 1440 : 0);
export const begin = (shift) => real(shift.date, shift.start);
export const finish = (shift) => real(addDays(shift.date, shift.end <= shift.start ? 1 : 0), shift.end);
export const lastDay = (shift) => addDays(shift.date, shift.end <= shift.start && shift.end !== "00:00" ? 1 : 0);
export function paidMinutes(shift) {
  const worked = (finish(shift) - begin(shift)) / 60_000;
  return worked - (worked > 540 ? 45 : worked > 360 ? 30 : 0);
}
