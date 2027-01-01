// One plausible mistake per copy of the reference. The hidden tests must fail on every one: [file, text, replacement, ...].
export const BROKEN = {
  "last day instead of last weekday when it is a Sunday": ["src/dates.mjs", '["sat", "sun"]', '["sat"]'],
  "next forgets skipped dates": ["src/schedule.mjs", "return occurrences(bill, after", "return scheduled(bill, after"],
  "total counts skipped dates": ["src/cli.mjs", "of occurrences(bill, `${options.year}-01-01`", "of scheduled(bill, `${options.year}-01-01`"],
  "export shows skipped dates": ["src/cli.mjs", 'needDate(options.to, "--to"));\n    return { out: ["date', 'needDate(options.to, "--to"), true);\n    return { out: ["date'],
  "old data files crash": ["src/schedule.mjs", "(bill.skipped ?? []).includes", "bill.skipped.includes"],
  "a paid date can be skipped": ["src/cli.mjs", "    if (occurrences(bill, date, date).length === 0) fail(`${bill.name} is not due on ${date}.`);\n    if (isPaid(bill, date)) fail(`${bill.name} is already paid for ${date}.`);\n    bill.skipped", "    if (occurrences(bill, date, date).length === 0) fail(`${bill.name} is not due on ${date}.`);\n    bill.skipped"],
  "--unpaid hides skipped dates": ["src/cli.mjs", 'options.unpaid && r.status === "paid"', 'options.unpaid && r.status !== "open"'],
  "the file gets a new version": ["src/store.mjs", "JSON.stringify(data, null, 2)", "JSON.stringify({ ...data, version: 2 }, null, 2)", "data.version !== 1", "data.version > 2"]
};
