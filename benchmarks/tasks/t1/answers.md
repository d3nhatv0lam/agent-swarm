Product decisions, for questions that come up:

- Saturday and Sunday are never working days.
- `--on last-weekday` is only for `--every month`. With `--every week` it is refused like any other wrong day.
- `bills list` shows such a bill as `every month on last-weekday`.
- `skip` is refused for a date on which the bill is not due, for a date that is already paid, and for a date that is already skipped. `unskip` is refused for a date that is not skipped.
- A skipped date cannot be paid. Bring it back first.
- `bills due --skipped` shows the skipped dates in their normal place among the others. Together with `--unpaid` it shows the open and the skipped dates.
- `export` has no option for skipped dates and leaves them out.
- On success, `skip` prints `Skipped <name> for <date>` and `unskip` prints `Restored <name> for <date>`.
- Refused input behaves as in the rest of the program: a message on stderr, exit code 1, and the data file stays as it was.
- People use the program on more than one machine, and not all of them update on the same day. The old version must still be able to read a file that the new version has written, at least for `bills list`. It does not have to know the new features.
- No new dependencies.
