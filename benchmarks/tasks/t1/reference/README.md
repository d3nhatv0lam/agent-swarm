# bills

Keeps track of bills that come back every month or every week.

```bash
node bills.mjs add Rent 850 --every month --on 1
node bills.mjs add Cleaning 45.50 --every week --on fri --start 2026-02-01
node bills.mjs due --from 2026-02-01 --to 2026-02-28
node bills.mjs pay 1 2026-02-01
```

- `--on last-weekday` means the last day of the month from Monday to Friday.
- `skip <id> <date>` takes out one date of one bill, `unskip` brings it back. `due --skipped` also shows the skipped dates.
- `--on 31` means the last day in shorter months.
- `due` shows every date in a period, `--unpaid` only the open ones. `next` shows the next unpaid date of each bill, from today on.
- `total` adds up what is due in each month of a year. `export` prints the same rows as `due` as CSV.
- The data is in `bills.json`, or in the file that `BILLS_FILE` names. `BILLS_TODAY` replaces today's date.
- Errors go to stderr. The exit code is 1 when the input is refused and 2 for anything else.

Run the tests with `npm test`.
