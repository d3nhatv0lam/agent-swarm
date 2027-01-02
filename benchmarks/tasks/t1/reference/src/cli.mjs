import { parseArgs } from "node:util";
import { isDate, isWeekday } from "./dates.mjs";
import { fromCents, toCents } from "./money.mjs";
import { isPaid, isSkipped, nextDue, occurrences, scheduled } from "./schedule.mjs";
import { load, save } from "./store.mjs";

const USAGE = `Usage:
  bills add <name> <amount> --every month --on <1-31|last-weekday> [--start <date>]
  bills add <name> <amount> --every week --on <mon|tue|wed|thu|fri|sat|sun> [--start <date>]
  bills list
  bills due --from <date> --to <date> [--unpaid] [--skipped]
  bills next [<id>]
  bills pay <id> <date>
  bills skip <id> <date>
  bills unskip <id> <date>
  bills total --year <year>
  bills export --from <date> --to <date>
  bills remove <id>`;

class UserError extends Error {}
const fail = (message) => { throw new UserError(message); };

function findBill(data, id) {
  return data.bills.find((bill) => String(bill.id) === id) ?? fail(`There is no bill ${id}.`);
}

function needDate(text, name) {
  return isDate(text) ? text : fail(`${name} must be a date like 2026-03-31.`);
}

function parseRule(every, on) {
  if (every === "month") {
    if (on === "last-weekday") return { every, on };
    if (!/^\d{1,2}$/.test(on ?? "") || Number(on) < 1 || Number(on) > 31) fail("--on must be a day from 1 to 31, or last-weekday.");
    return { every, on: Number(on) };
  }
  if (every === "week") {
    if (!isWeekday(on)) fail("--on must be a day like mon.");
    return { every, on };
  }
  return fail("--every must be month or week.");
}

/** Every due date of every bill in a period, with the skipped ones if asked: by date, then by the order in which the bills were added. */
function dueRows(data, from, to, withSkipped = false) {
  return data.bills
    .flatMap((bill) => (withSkipped ? scheduled : occurrences)(bill, from, to).map((date) => ({ date, bill, status: isSkipped(bill, date) ? "skipped" : isPaid(bill, date) ? "paid" : "open" })))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.bill.id - b.bill.id));
}

const csv = (text) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

const commands = {
  add([name, amount], options, { data, today }) {
    if (!name) fail("A bill needs a name.");
    const cents = toCents(amount) ?? fail("The amount must be a number like 12.50.");
    const rule = parseRule(options.every, options.on);
    const start = options.start === undefined ? today : needDate(options.start, "--start");
    const bill = { id: data.nextId, name, cents, ...rule, start, paid: [] };
    data.nextId += 1;
    data.bills.push(bill);
    return { changed: true, out: `Added ${bill.id}: ${name}` };
  },

  list(args, options, { data }) {
    return { out: data.bills.map((b) => `${b.id}\t${b.name}\t${fromCents(b.cents)}\tevery ${b.every} on ${b.on}\tfrom ${b.start}`).join("\n") };
  },

  due(args, options, { data }) {
    const rows = dueRows(data, needDate(options.from, "--from"), needDate(options.to, "--to"), options.skipped);
    return { out: rows.filter((r) => !(options.unpaid && r.status === "paid")).map((r) => `${r.date}\t${r.bill.id}\t${r.bill.name}\t${fromCents(r.bill.cents)}\t${r.status}`).join("\n") };
  },

  next([id], options, { data, today }) {
    const bills = id === undefined ? data.bills : [findBill(data, id)];
    return { out: bills.map((b) => `${b.id}\t${b.name}\t${nextDue(b, today) ?? "-"}`).join("\n") };
  },

  pay([id, date], options, { data }) {
    const bill = findBill(data, id);
    needDate(date, "The second argument");
    if (isSkipped(bill, date)) fail(`${bill.name} is skipped on ${date}. Bring it back first.`);
    if (occurrences(bill, date, date).length === 0) fail(`${bill.name} is not due on ${date}.`);
    if (isPaid(bill, date)) fail(`${bill.name} is already paid for ${date}.`);
    bill.paid.push(date);
    return { changed: true, out: `Paid ${bill.name} for ${date}` };
  },

  skip([id, date], options, { data }) {
    const bill = findBill(data, id);
    needDate(date, "The second argument");
    if (isSkipped(bill, date)) fail(`${bill.name} is already skipped on ${date}.`);
    if (occurrences(bill, date, date).length === 0) fail(`${bill.name} is not due on ${date}.`);
    if (isPaid(bill, date)) fail(`${bill.name} is already paid for ${date}.`);
    bill.skipped = [...(bill.skipped ?? []), date];
    return { changed: true, out: `Skipped ${bill.name} for ${date}` };
  },

  unskip([id, date], options, { data }) {
    const bill = findBill(data, id);
    needDate(date, "The second argument");
    if (!isSkipped(bill, date)) fail(`${bill.name} is not skipped on ${date}.`);
    bill.skipped = bill.skipped.filter((d) => d !== date);
    return { changed: true, out: `Restored ${bill.name} for ${date}` };
  },

  total(args, options, { data }) {
    if (!/^\d{4}$/.test(options.year ?? "")) fail("--year must be a year like 2026.");
    const months = Array(12).fill(0);
    for (const bill of data.bills) {
      for (const date of occurrences(bill, `${options.year}-01-01`, `${options.year}-12-31`)) months[Number(date.slice(5, 7)) - 1] += bill.cents;
    }
    const rows = months.map((cents, i) => `${options.year}-${String(i + 1).padStart(2, "0")}\t${fromCents(cents)}`);
    return { out: [...rows, `total\t${fromCents(months.reduce((a, b) => a + b, 0))}`].join("\n") };
  },

  export(args, options, { data }) {
    const rows = dueRows(data, needDate(options.from, "--from"), needDate(options.to, "--to"));
    return { out: ["date,name,amount,status", ...rows.map((r) => [r.date, csv(r.bill.name), fromCents(r.bill.cents), r.status].join(","))].join("\n") };
  },

  remove([id], options, { data }) {
    const bill = findBill(data, id);
    data.bills.splice(data.bills.indexOf(bill), 1);
    return { changed: true, out: `Removed ${bill.name}` };
  }
};

export function run(argv, { file, today = new Date().toISOString().slice(0, 10) }) {
  try {
    const [name, ...rest] = argv;
    if (!Object.hasOwn(commands, name ?? "")) return { code: 2, err: USAGE };
    const { positionals, values } = parseArgs({
      args: rest, allowPositionals: true,
      options: { every: { type: "string" }, on: { type: "string" }, start: { type: "string" }, from: { type: "string" }, to: { type: "string" }, year: { type: "string" }, unpaid: { type: "boolean" }, skipped: { type: "boolean" } }
    });
    const data = load(file);
    const { out, changed } = commands[name](positionals, values, { data, today });
    if (changed) save(file, data);
    return { code: 0, out };
  } catch (err) {
    return { code: err instanceof UserError ? 1 : 2, err: err.message };
  }
}
