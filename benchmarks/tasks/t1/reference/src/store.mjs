import fs from "node:fs";

/** The file is `{ "version": 1, "nextId": 3, "bills": [...] }`. People sync it between machines and keep old copies. */
export function load(file) {
  if (!fs.existsSync(file)) return { version: 1, nextId: 1, bills: [] };
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (data.version !== 1) throw new Error(`${file} has version ${data.version}, and this program reads version 1`);
  return data;
}

export function save(file, data) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(temp, file);
}
