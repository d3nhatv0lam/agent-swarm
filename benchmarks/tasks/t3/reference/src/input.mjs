import { need } from "./errors.mjs";
import { clockMinutes, mondayOf } from "./time.mjs";

export function needDate(value, field) {
  need(typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value), `${field} must be a date like 2026-03-02.`);
  return value;
}
export function needMonday(value, field = "week") {
  need(mondayOf(needDate(value, field)) === value, `${field} must be a Monday.`);
  return value;
}
export function needTime(value, field) {
  need(typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value), `${field} must be a time like 08:30.`);
  need(!value.startsWith("02"), "No shift begins or ends from 02:00 to 02:59.");
  return value;
}
export function needId(value, field) {
  need(Number.isSafeInteger(value) && value > 0, `${field} must be an id.`);
  return value;
}
export function needName(value) {
  need(typeof value === "string" && value.trim() !== "" && value.trim().length <= 100 && !/\p{Cc}/u.test(value.trim()), "The name must be a text of up to 100 characters.");
  return value.trim();
}
export function needPin(value) {
  need(typeof value === "string" && /^\d{4,8}$/.test(value), "The PIN must have 4 to 8 digits.");
  return value;
}
export function needHours(value) {
  need(typeof value === "number" && value > 0 && value <= 60, "The hours per week must be above 0, up to 60.");
  return value;
}
export function needShift({ date, start, end, employeeId = null, note = "" }) {
  needDate(date, "date");
  needTime(start, "start");
  needTime(end, "end");
  need(clockMinutes({ start, end }) <= 720, "A shift lasts at most 12 hours.");
  if (employeeId !== null) needId(employeeId, "employeeId");
  need(typeof note === "string" && note.length <= 200, "The note must be a text of up to 200 characters.");
  return { date, start, end, employee_id: employeeId, note };
}
