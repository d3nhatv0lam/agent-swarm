import fs from "node:fs";

/** The current time as an ISO string. Tests put a time into the file LIBRARY_NOW_FILE, and can change it while the server runs. */
export function now() {
  const file = process.env.LIBRARY_NOW_FILE;
  return (file ? new Date(fs.readFileSync(file, "utf8").trim()) : new Date()).toISOString();
}

export const addHours = (time, hours) => new Date(Date.parse(time) + hours * 3_600_000).toISOString();
