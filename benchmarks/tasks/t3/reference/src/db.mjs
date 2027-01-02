import { DatabaseSync } from "node:sqlite";

export function openDatabase(file) {
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec(`PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS employees (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, max_hours REAL NOT NULL, pin TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS absences (id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id INTEGER NOT NULL, first TEXT NOT NULL, last TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shifts (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, employee_id INTEGER,
      note TEXT NOT NULL, swaps INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS shifts_date ON shifts (date);
    CREATE TABLE IF NOT EXISTS weeks (monday TEXT PRIMARY KEY, published_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS published (monday TEXT NOT NULL, id INTEGER NOT NULL, date TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, employee_id INTEGER, PRIMARY KEY (monday, id));
    CREATE TABLE IF NOT EXISTS offers (id INTEGER PRIMARY KEY AUTOINCREMENT, shift_id INTEGER NOT NULL, from_id INTEGER NOT NULL, taken_by_id INTEGER, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY AUTOINCREMENT, rows TEXT NOT NULL, approvals INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, employee_id INTEGER);
    CREATE TABLE IF NOT EXISTS attempts (name TEXT PRIMARY KEY, wrong INTEGER NOT NULL, locked_until TEXT);`);
  return db;
}

export function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
