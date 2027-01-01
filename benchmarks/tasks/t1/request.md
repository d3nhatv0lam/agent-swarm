Add two things to this program.

1. Some of our bills are due on the last working day of the month, Monday to Friday. I want to enter that as `bills add Salaries 4000 --every month --on last-weekday`. Public holidays do not matter.

2. Sometimes one date falls away, for example when the cleaner is on holiday. `bills skip <id> <date>` takes out that one date of that one bill, and `bills unskip <id> <date>` brings it back. A skipped date is not due: it must not count or show up anywhere as something to pay. To keep track of it, `bills due` gets the option `--skipped`, which also shows the skipped dates, with `skipped` in the last column.

Everything that works today must keep working, also with the data files that people already have. Update the README and the usage text. Work on your own until it is finished; the result has to be ready to use.
