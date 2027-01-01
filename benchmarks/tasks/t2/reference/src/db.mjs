import { DatabaseSync } from "node:sqlite";

/** One entry per version of the schema. Never change an entry that was released; add a new one. */
const MIGRATIONS = [
  `CREATE TABLE members (id INTEGER PRIMARY KEY, name TEXT NOT NULL, left_at TEXT);
   CREATE TABLE tools (id INTEGER PRIMARY KEY, name TEXT NOT NULL, copies INTEGER NOT NULL);
   CREATE TABLE loans (
     id INTEGER PRIMARY KEY,
     tool_id INTEGER NOT NULL REFERENCES tools (id),
     member_id INTEGER NOT NULL REFERENCES members (id),
     due_at TEXT NOT NULL,
     returned_at TEXT
   );`,
  `ALTER TABLE loans ADD COLUMN request_id TEXT;
   CREATE UNIQUE INDEX loans_request ON loans (request_id);`,
  `CREATE TABLE reservations (
     id INTEGER PRIMARY KEY,
     tool_id INTEGER NOT NULL REFERENCES tools (id),
     member_id INTEGER NOT NULL REFERENCES members (id),
     status TEXT NOT NULL,
     expires_at TEXT,
     request_id TEXT UNIQUE
   );
   CREATE INDEX reservations_tool ON reservations (tool_id, status);`
];

export function openDatabase(file) {
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("PRAGMA foreign_keys = ON");
  transaction(db, () => {
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
    if (version < MIGRATIONS.length) db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
  return db;
}

/** Takes the write lock at once, because other server processes use the same file. */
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
