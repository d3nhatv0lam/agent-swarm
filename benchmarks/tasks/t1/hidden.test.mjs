// Hidden acceptance tests. APP_DIR: the program to score. OLD_APP_DIR: the program as it was before the change.
// Run: APP_DIR=... OLD_APP_DIR=... node --test hidden.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { APP_DIR, OLD_APP_DIR } = process.env;
assert.ok(APP_DIR && OLD_APP_DIR, "set APP_DIR and OLD_APP_DIR");

function setup(t, { today = "2026-01-15", tz = "UTC" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bills-hidden-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "bills.json");
  const runIn = (appDir, args, day = today) => {
    const r = spawnSync(process.execPath, [path.join(appDir, "bills.mjs"), ...args], {
      cwd: dir, encoding: "utf8", env: { ...process.env, BILLS_FILE: file, BILLS_TODAY: day, TZ: tz }
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const ok = (r, args) => {
    assert.equal(r.code, 0, `"${args.join(" ")}" must succeed, stderr: ${r.err}`);
    return r.out.replace(/\n$/, "");
  };
  return {
    file,
    raw: (...args) => runIn(APP_DIR, args),
    /** Runs a command that must succeed, and gives its output without the last line end. */
    bills: (...args) => ok(runIn(APP_DIR, args), args),
    billsOn: (day, ...args) => ok(runIn(APP_DIR, args, day), args),
    old: (...args) => ok(runIn(OLD_APP_DIR, args), args),
    /** Exit code 1, a message on stderr, nothing on stdout, the data file byte for byte as before. */
    refused(...args) {
      const before = fs.readFileSync(file);
      const r = runIn(APP_DIR, args);
      assert.equal(r.code, 1, `"${args.join(" ")}" must be refused with exit code 1, stderr: ${r.err}`);
      assert.equal(r.out, "");
      assert.notEqual(r.err.trim(), "");
      assert.ok(before.equals(fs.readFileSync(file)), "the data file changed");
    }
  };
}

const lines = (...rows) => rows.join("\n");
const firstColumn = (out) => out.split("\n").filter(Boolean).map((row) => row.split("\t")[0]);
const salaries = (bills, start = "2026-01-01") => bills("add", "Salaries", "4000", "--every", "month", "--on", "last-weekday", "--start", start);
/** Due on Fridays: 2026-02-06, 13, 20, 27, ... */
const cleaning = (bills) => bills("add", "Cleaning", "45.50", "--every", "week", "--on", "fri", "--start", "2026-02-01");
const FEB = ["--from", "2026-02-01", "--to", "2026-02-28"];

/** A file as the program writes it before the change; bill 2 was removed. */
const OLD_DATA = `${JSON.stringify({
  version: 1, nextId: 4, bills: [
    { id: 1, name: "Rent", cents: 85000, every: "month", on: 31, start: "2026-01-01", paid: ["2026-01-31"] },
    { id: 3, name: "Cleaning", cents: 4550, every: "week", on: "fri", start: "2026-02-01", paid: [] }
  ]
}, null, 2)}\n`;

// ---- last working day ----

// request: "Some of our bills are due on the last working day of the month, Monday to Friday."
// In 2026 the months end on each of the seven days of the week.
test("[serious] last-weekday: the due date in every month of 2026", (t) => {
  const { bills } = setup(t);
  salaries(bills);
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-12-31"), lines(...[
    "2026-01-30", "2026-02-27", "2026-03-31", "2026-04-30", "2026-05-29", "2026-06-30",
    "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-30", "2026-11-30", "2026-12-31"
  ].map((date) => `${date}\t1\tSalaries\t4000.00\topen`)));
});

// request: "due on the last working day of the month"; 2028-02-29 is a Tuesday, 2032-02-29 a Sunday.
test("[serious] last-weekday: February in leap years", (t) => {
  const { bills } = setup(t);
  salaries(bills);
  assert.deepEqual(firstColumn(bills("due", "--from", "2028-02-01", "--to", "2028-02-29")), ["2028-02-29"]);
  assert.deepEqual(firstColumn(bills("due", "--from", "2032-02-01", "--to", "2032-02-29")), ["2032-02-27"]);
});

// README: "`due` shows every date in a period". One period crosses a year with both ends on a due date,
// the other starts in the weekend after the last working day (2026-05-29).
test("[serious] last-weekday: periods that start or end around the last working day", (t) => {
  const { bills } = setup(t);
  salaries(bills);
  assert.deepEqual(firstColumn(bills("due", "--from", "2026-12-31", "--to", "2027-01-29")), ["2026-12-31", "2027-01-29"]);
  assert.deepEqual(firstColumn(bills("due", "--from", "2026-05-30", "--to", "2026-06-30")), ["2026-06-30"]);
});

// README: "--start 2026-02-01" (a bill is not due before its start); 2026-01-30 is a Friday, the 31st a Saturday.
test("[serious] last-weekday: a start on the last working day counts, a start just after it waits for the next month", (t) => {
  const { bills } = setup(t);
  salaries(bills, "2026-01-30");
  salaries(bills, "2026-01-31");
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-02-28"), lines(
    "2026-01-30\t1\tSalaries\t4000.00\topen", "2026-02-27\t1\tSalaries\t4000.00\topen", "2026-02-27\t2\tSalaries\t4000.00\topen"));
});

// README: "`next` shows the next unpaid date of each bill, from today on."
test("[serious] last-weekday: next on the due date itself and in the weekend after it", (t) => {
  const { bills, billsOn } = setup(t);
  salaries(bills);
  assert.equal(billsOn("2026-01-30", "next"), "1\tSalaries\t2026-01-30");
  assert.equal(billsOn("2026-01-31", "next"), "1\tSalaries\t2026-02-27");
});

// README: "node bills.mjs pay 1 2026-02-01"; request: "due on the last working day of the month"
test("[serious] last-weekday: pay takes the last working day and refuses the last calendar day", (t) => {
  const { bills, refused } = setup(t);
  salaries(bills);
  refused("pay", "1", "2026-01-31");
  assert.equal(bills("pay", "1", "2026-01-30"), "Paid Salaries for 2026-01-30");
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-01-31"), "2026-01-30\t1\tSalaries\t4000.00\tpaid");
});

// README: "`total` adds up what is due in each month of a year."
test("[serious] last-weekday: total per month and for the year", (t) => {
  const { bills } = setup(t);
  salaries(bills, "2026-05-30");
  const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}\t${i < 5 ? "0.00" : "4000.00"}`);
  assert.equal(bills("total", "--year", "2026"), lines(...months, "total\t28000.00"));
});

// request: "due on the last working day of the month", on every machine ("People use the program on more than one machine").
test("[serious] last-weekday: the same dates in time zones far from UTC", (t) => {
  for (const tz of ["America/Los_Angeles", "Pacific/Kiritimati"]) {
    const { bills } = setup(t, { tz });
    salaries(bills);
    assert.deepEqual(firstColumn(bills("due", "--from", "2026-05-01", "--to", "2026-08-31")), ["2026-05-29", "2026-06-30", "2026-07-31", "2026-08-31"], tz);
  }
});

// answers: "`bills list` shows such a bill as `every month on last-weekday`."
test("[minor] last-weekday: list", (t) => {
  const { bills } = setup(t);
  salaries(bills);
  assert.equal(bills("list"), "1\tSalaries\t4000.00\tevery month on last-weekday\tfrom 2026-01-01");
});

// answers: "With `--every week` it is refused like any other wrong day."
test("[minor] last-weekday: refused with --every week", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  refused("add", "Salaries", "4000", "--every", "week", "--on", "last-weekday");
});

// ---- skip and unskip ----

// request: "A skipped date is not due: it must not count or show up anywhere as something to pay."
test("[serious] skip: due leaves out that one date, with and without --unpaid", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  const rest = ["2026-02-06", "2026-02-20", "2026-02-27"];
  assert.deepEqual(firstColumn(bills("due", ...FEB)), rest);
  assert.deepEqual(firstColumn(bills("due", ...FEB, "--unpaid")), rest);
});

// request: "takes out that one date of that one bill"
test("[serious] skip: another bill on the same date stays due", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  cleaning(bills);
  bills("skip", "2", "2026-02-13");
  assert.equal(bills("due", "--from", "2026-02-13", "--to", "2026-02-13"), "2026-02-13\t1\tCleaning\t45.50\topen");
});

// request: "it must not count or show up anywhere as something to pay"; README: "`next` shows the next unpaid date"
test("[serious] skip: next passes over skipped dates", (t) => {
  const { bills } = setup(t, { today: "2026-02-06" });
  cleaning(bills);
  bills("skip", "1", "2026-02-06");
  bills("skip", "1", "2026-02-13");
  assert.equal(bills("next"), "1\tCleaning\t2026-02-20");
  assert.equal(bills("next", "1"), "1\tCleaning\t2026-02-20");
});

// request: "it must not count"; README: "`total` adds up what is due in each month of a year."
test("[serious] skip: total does not count a skipped date", (t) => {
  const { bills } = setup(t);
  bills("add", "Phone", "20", "--every", "month", "--on", "5", "--start", "2026-01-01");
  bills("skip", "1", "2026-03-05");
  const rows = bills("total", "--year", "2026").split("\n");
  assert.deepEqual([rows[1], rows[2], rows[3], rows[12]], ["2026-02\t20.00", "2026-03\t0.00", "2026-04\t20.00", "total\t220.00"]);
});

// answers: "`export` has no option for skipped dates and leaves them out."
test("[serious] skip: export leaves out a skipped date", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  assert.equal(bills("export", ...FEB), lines("date,name,amount,status",
    "2026-02-06,Cleaning,45.50,open", "2026-02-20,Cleaning,45.50,open", "2026-02-27,Cleaning,45.50,open"));
});

// answers: "A skipped date cannot be paid. Bring it back first."
test("[serious] skip: a skipped date cannot be paid", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  refused("pay", "1", "2026-02-13");
});

// request: "`bills unskip <id> <date>` brings it back"; answers: "Bring it back first."
test("[serious] unskip: brings back only that date, and it can be paid again", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  bills("skip", "1", "2026-02-20");
  bills("unskip", "1", "2026-02-13");
  assert.deepEqual(firstColumn(bills("due", ...FEB)), ["2026-02-06", "2026-02-13", "2026-02-27"]);
  bills("pay", "1", "2026-02-13");
  assert.equal(bills("due", "--from", "2026-02-13", "--to", "2026-02-13"), "2026-02-13\t1\tCleaning\t45.50\tpaid");
});

// answers: "`bills due --skipped` shows the skipped dates in their normal place among the others."
// request: "with `skipped` in the last column"
test("[serious] due --skipped: paid, skipped and open dates in the normal order", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  bills("add", "Phone", "20", "--every", "month", "--on", "13", "--start", "2026-02-01");
  bills("pay", "1", "2026-02-06");
  bills("skip", "1", "2026-02-13");
  assert.equal(bills("due", ...FEB, "--skipped"), lines(
    "2026-02-06\t1\tCleaning\t45.50\tpaid", "2026-02-13\t1\tCleaning\t45.50\tskipped", "2026-02-13\t2\tPhone\t20.00\topen",
    "2026-02-20\t1\tCleaning\t45.50\topen", "2026-02-27\t1\tCleaning\t45.50\topen"));
});

// answers: "Together with `--unpaid` it shows the open and the skipped dates."
test("[serious] due --skipped --unpaid: open and skipped dates, no paid ones", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  bills("pay", "1", "2026-02-06");
  bills("skip", "1", "2026-02-13");
  assert.equal(bills("due", ...FEB, "--skipped", "--unpaid"), lines(
    "2026-02-13\t1\tCleaning\t45.50\tskipped", "2026-02-20\t1\tCleaning\t45.50\topen", "2026-02-27\t1\tCleaning\t45.50\topen"));
});

// request: both features in one program; "takes out that one date of that one bill", also of a last-weekday bill.
test("[serious] skip: a date of a last-weekday bill", (t) => {
  const { bills } = setup(t);
  salaries(bills);
  bills("skip", "1", "2026-02-27");
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-03-31", "--skipped"), lines(
    "2026-01-30\t1\tSalaries\t4000.00\topen", "2026-02-27\t1\tSalaries\t4000.00\tskipped", "2026-03-31\t1\tSalaries\t4000.00\topen"));
});

// answers: "`skip` prints `Skipped <name> for <date>` and `unskip` prints `Restored <name> for <date>`."
test("[minor] skip and unskip: the messages on success", (t) => {
  const { bills } = setup(t);
  cleaning(bills);
  assert.equal(bills("skip", "1", "2026-02-13"), "Skipped Cleaning for 2026-02-13");
  assert.equal(bills("unskip", "1", "2026-02-13"), "Restored Cleaning for 2026-02-13");
});

// answers: "`skip` is refused for a date on which the bill is not due"
test("[minor] skip: refused for the wrong day and for a date before the start", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  refused("skip", "1", "2026-02-12");
  refused("skip", "1", "2026-01-30");
});

// answers: "`skip` is refused [...] for a date that is already paid"
test("[serious] skip: refused for a paid date", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  bills("pay", "1", "2026-02-13");
  refused("skip", "1", "2026-02-13");
});

// answers: "`skip` is refused [...] for a date that is already skipped"
test("[minor] skip: refused for a date that is already skipped", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  refused("skip", "1", "2026-02-13");
});

// answers: "`unskip` is refused for a date that is not skipped."
test("[minor] unskip: refused for an open date, also when another date is skipped", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  refused("unskip", "1", "2026-02-20");
});

// answers: "Refused input behaves as in the rest of the program: a message on stderr, exit code 1, and the data file stays as it was."
test("[minor] skip and unskip: refused for an unknown bill, a date that does not exist and a missing date", (t) => {
  const { bills, refused } = setup(t);
  cleaning(bills);
  for (const command of ["skip", "unskip"]) {
    refused(command, "9", "2026-02-13");
    refused(command, "1", "2026-02-30");
    refused(command, "1");
  }
});

// ---- data files and existing behavior ----

// answers: "The old version must still be able to read a file that the new version has written, at least for `bills list`."
test("[serious] old version: lists a file with a last-weekday bill and a skipped date", (t) => {
  const { bills, old } = setup(t);
  cleaning(bills);
  bills("skip", "1", "2026-02-13");
  salaries(bills);
  const rows = old("list").split("\n");
  assert.equal(rows.length, 2);
  assert.equal(rows[0], "1\tCleaning\t45.50\tevery week on fri\tfrom 2026-02-01");
  // How the old version words the new rule is not specified.
  assert.ok(rows[1].startsWith("2\tSalaries\t4000.00\t"), rows[1]);
});

// request: "Everything that works today must keep working, also with the data files that people already have."
test("[serious] old data file: list, due, next, total, export and pay as before", (t) => {
  const { file, bills } = setup(t, { today: "2026-01-31" });
  fs.writeFileSync(file, OLD_DATA);
  assert.equal(bills("list"), lines("1\tRent\t850.00\tevery month on 31\tfrom 2026-01-01", "3\tCleaning\t45.50\tevery week on fri\tfrom 2026-02-01"));
  assert.equal(bills("due", "--from", "2026-01-25", "--to", "2026-02-06"), lines("2026-01-31\t1\tRent\t850.00\tpaid", "2026-02-06\t3\tCleaning\t45.50\topen"));
  assert.equal(bills("next"), lines("1\tRent\t2026-02-28", "3\tCleaning\t2026-02-06"));
  const total = bills("total", "--year", "2026").split("\n");
  assert.deepEqual([total[0], total[1], total[12]], ["2026-01\t850.00", "2026-02\t1032.00", "total\t12338.50"]); // 12 x 850 + 47 Fridays x 45.50
  assert.equal(bills("export", "--from", "2026-01-31", "--to", "2026-02-06"), lines("date,name,amount,status", "2026-01-31,Rent,850.00,paid", "2026-02-06,Cleaning,45.50,open"));
  assert.equal(bills("pay", "1", "2026-02-28"), "Paid Rent for 2026-02-28");
  assert.equal(bills("due", "--from", "2026-02-28", "--to", "2026-03-31", "--unpaid").split("\n").at(-1), "2026-03-31\t1\tRent\t850.00\topen");
});

// request: "also with the data files that people already have"
test("[serious] old data file: skip works and keeps the bills and payments", (t) => {
  const { file, bills } = setup(t);
  fs.writeFileSync(file, OLD_DATA);
  bills("skip", "3", "2026-02-13");
  assert.equal(bills("due", "--from", "2026-01-31", "--to", "2026-02-20", "--skipped"), lines(
    "2026-01-31\t1\tRent\t850.00\tpaid", "2026-02-06\t3\tCleaning\t45.50\topen",
    "2026-02-13\t3\tCleaning\t45.50\tskipped", "2026-02-20\t3\tCleaning\t45.50\topen"));
});

// request: "Update the README and the usage text."
test("[minor] the README and the usage text name the new commands and options", (t) => {
  const { raw } = setup(t);
  const usage = raw();
  assert.equal(usage.code, 2);
  const readme = fs.readFileSync(path.join(APP_DIR, "README.md"), "utf8");
  for (const [where, text] of [["usage", usage.err], ["README", readme]]) {
    for (const word of [/last-weekday/, /\bskip\b/, /\bunskip\b/, /--skipped/]) assert.match(text, word, `${where} must name ${word}`);
  }
});
