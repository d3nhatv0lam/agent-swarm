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

const quote = (value) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/** CSV text that importContacts reads back. */
export function exportContacts(contacts) {
  const lines = contacts.map((contact) => COLUMNS.map((column) => quote(contact[column])).join());
  return [COLUMNS.join(), ...lines, ""].join("\n");
}
