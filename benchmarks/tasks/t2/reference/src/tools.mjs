import { now } from "./clock.mjs";
import { HttpError } from "./errors.mjs";
import { needCopies, needName } from "./input.mjs";
import { current, handOut } from "./reservations.mjs";

const SELECT = `SELECT id, name, copies,
  copies - (SELECT count(*) FROM loans WHERE tool_id = tools.id AND returned_at IS NULL)
    - (SELECT count(*) FROM reservations WHERE tool_id = tools.id AND status = 'ready') AS available FROM tools`;

export const listTools = (db) => current(db, () => db.prepare(`${SELECT} ORDER BY name, id`).all());

/** Inside `current`. */
export function getTool(db, id) {
  const tool = db.prepare(`${SELECT} WHERE id = ?`).get(id);
  if (!tool) throw new HttpError(404, `There is no tool ${id}.`);
  return tool;
}

export function addTool(db, body) {
  const { lastInsertRowid } = db.prepare("INSERT INTO tools (name, copies) VALUES (?, ?)").run(needName(body.name), needCopies(body.copies ?? 1));
  return getTool(db, lastInsertRowid);
}

export const changeTool = (db, id, body) => current(db, () => {
  const tool = getTool(db, id);
  const copies = needCopies(body.copies);
  const inUse = tool.copies - tool.available;
  if (copies < inUse) throw new HttpError(409, `${inUse} copies of ${tool.name} are in use.`);
  db.prepare("UPDATE tools SET copies = ? WHERE id = ?").run(copies, id);
  handOut(db, id, now());
  return getTool(db, id);
});
