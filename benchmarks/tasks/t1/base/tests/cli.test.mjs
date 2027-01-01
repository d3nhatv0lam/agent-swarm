import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli.mjs";

function app(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bills-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "bills.json");
  return { file, bills: (...args) => run(args, { file, today: "2026-01-15" }) };
}

test("a monthly bill on the 31st is due on the last day of short months", (t) => {
  const { bills } = app(t);
  bills("add", "Rent", "850", "--every", "month", "--on", "31", "--start", "2026-01-01");
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-04-30").out,
    ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"].map((d) => `${d}\t1\tRent\t850.00\topen`).join("\n"));
});

test("a weekly bill starts on the first matching day", (t) => {
  const { bills } = app(t);
  bills("add", "Cleaning", "45.50", "--every", "week", "--on", "fri", "--start", "2026-02-01");
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-02-14").out, "2026-02-06\t1\tCleaning\t45.50\topen\n2026-02-13\t1\tCleaning\t45.50\topen");
});

test("a paid date is hidden by --unpaid and passed over by next", (t) => {
  const { bills } = app(t);
  bills("add", "Phone", "20", "--every", "month", "--on", "20");
  assert.equal(bills("next").out, "1\tPhone\t2026-01-20");
  assert.equal(bills("pay", "1", "2026-01-20").code, 0);
  assert.equal(bills("next", "1").out, "1\tPhone\t2026-02-20");
  assert.equal(bills("due", "--from", "2026-01-01", "--to", "2026-01-31", "--unpaid").out, "");
  assert.match(bills("pay", "1", "2026-01-20").err, /already paid/);
  assert.match(bills("pay", "1", "2026-01-21").err, /not due/);
});

test("total adds up each month, and export quotes names", (t) => {
  const { bills } = app(t);
  bills("add", 'Water, "north"', "10.10", "--every", "month", "--on", "5", "--start", "2026-11-01");
  const total = bills("total", "--year", "2026").out.split("\n");
  assert.deepEqual(total.slice(-3), ["2026-11\t10.10", "2026-12\t10.10", "total\t20.20"]);
  assert.equal(bills("export", "--from", "2026-12-01", "--to", "2026-12-31").out, 'date,name,amount,status\n2026-12-05,"Water, ""north""",10.10,open');
});

test("refused input changes nothing", (t) => {
  const { file, bills } = app(t);
  bills("add", "Rent", "850", "--every", "month", "--on", "1");
  const before = fs.readFileSync(file, "utf8");
  for (const args of [["add", "X", "0", "--every", "month", "--on", "1"], ["add", "X", "1", "--every", "month", "--on", "32"], ["add", "X", "1", "--every", "week", "--on", "1"], ["remove", "9"]]) assert.equal(bills(...args).code, 1);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});
