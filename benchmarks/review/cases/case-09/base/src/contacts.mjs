import { parseCsv } from "./csv.mjs";

export const COLUMNS = ["name", "email", "note"];

export function importContacts(text) {
  const [header, ...rows] = parseCsv(text);
  if (header?.join() !== COLUMNS.join()) throw new SyntaxError(`the first line must be ${COLUMNS.join()}`);
  return rows.map((row, i) => {
    if (row.length !== COLUMNS.length) throw new SyntaxError(`contact ${i + 1} must have ${COLUMNS.length} fields`);
    return Object.fromEntries(COLUMNS.map((column, c) => [column, row[c]]));
  });
}
