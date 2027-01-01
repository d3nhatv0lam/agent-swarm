import { addHours, now } from "./clock.mjs";
import { transaction } from "./db.mjs";
import { HttpError } from "./errors.mjs";
import { needId, needRequestId } from "./input.mjs";
import { getMember } from "./members.mjs";
import { getTool } from "./tools.mjs";

const HOLD_HOURS = 48;
const ACTIVE = "status IN ('waiting', 'ready')";
const SELECT = `SELECT id, tool_id AS toolId, member_id AS memberId, status,
  CASE status WHEN 'waiting' THEN (SELECT count(*) FROM reservations AS other
    WHERE other.tool_id = reservations.tool_id AND other.status = 'waiting' AND other.id <= reservations.id) END AS position,
  expires_at AS expiresAt FROM reservations`;

/** Puts the free copies of a tool aside for the first ones on its list. `since` is the time when they became free. */
export function handOut(db, toolId, since) {
  for (let { available } = getTool(db, toolId); available > 0; available--) {
    const next = db.prepare("SELECT id FROM reservations WHERE tool_id = ? AND status = 'waiting' ORDER BY id LIMIT 1").get(toolId);
    if (!next) return;
    db.prepare("UPDATE reservations SET status = 'ready', expires_at = ? WHERE id = ?").run(addHours(since, HOLD_HOURS), next.id);
  }
}

/** Ends the reservations whose time is over, in the order of time, because each one can start the 48 hours of the next. */
function expire(db) {
  const first = db.prepare("SELECT id, tool_id AS toolId, expires_at AS expiresAt FROM reservations WHERE status = 'ready' AND expires_at <= ? ORDER BY expires_at, id LIMIT 1");
  for (let over; (over = first.get(now()));) {
    db.prepare("UPDATE reservations SET status = 'expired' WHERE id = ?").run(over.id);
    handOut(db, over.toolId, over.expiresAt);
  }
}

/** A transaction that sees the reservations as they are now. Every request about tools, loans or reservations needs it. */
export const current = (db, work) => transaction(db, () => {
  expire(db);
  return work();
});

function find(db, id) {
  const reservation = db.prepare(`${SELECT} WHERE id = ?`).get(id);
  if (!reservation) throw new HttpError(404, `There is no reservation ${id}.`);
  return reservation;
}

export const getReservation = (db, id) => current(db, () => find(db, id));

export const listReservations = (db, query) => current(db, () => {
  const [toolId, memberId] = ["toolId", "memberId"].map((field) => (query.has(field) ? needId(Number(query.get(field)), field) : null));
  if (!toolId && !memberId) throw new HttpError(400, "toolId or memberId is needed.");
  if (toolId) getTool(db, toolId);
  if (memberId) getMember(db, memberId);
  return db.prepare(`${SELECT} WHERE tool_id = ifnull(?, tool_id) AND member_id = ifnull(?, member_id) ORDER BY id`).all(toolId, memberId);
});

export const addReservation = (db, body) => current(db, () => {
  const requestId = needRequestId(body.requestId);
  const repeated = requestId && db.prepare(`${SELECT} WHERE request_id = ?`).get(requestId);
  if (repeated) return repeated;
  const tool = getTool(db, needId(body.toolId, "toolId"));
  const member = getMember(db, needId(body.memberId, "memberId"));
  if (db.prepare(`SELECT 1 FROM reservations WHERE tool_id = ? AND member_id = ? AND ${ACTIVE}`).get(tool.id, member.id)) throw new HttpError(409, `${member.name} already has a reservation for ${tool.name}.`);
  if (db.prepare("SELECT 1 FROM loans WHERE tool_id = ? AND member_id = ? AND returned_at IS NULL").get(tool.id, member.id)) throw new HttpError(409, `${member.name} has ${tool.name} at home.`);
  const { lastInsertRowid } = db.prepare("INSERT INTO reservations (tool_id, member_id, status, request_id) VALUES (?, ?, 'waiting', ?)").run(tool.id, member.id, requestId);
  handOut(db, tool.id, now());
  return find(db, lastInsertRowid);
});

function cancel(db, { id, toolId }) {
  db.prepare("UPDATE reservations SET status = 'cancelled' WHERE id = ?").run(id);
  handOut(db, toolId, now());
}

export const cancelReservation = (db, id) => current(db, () => {
  const reservation = find(db, id);
  if (!["waiting", "ready"].includes(reservation.status)) throw new HttpError(409, `Reservation ${id} is already ${reservation.status}.`);
  cancel(db, reservation);
  return find(db, id);
});

export function cancelAllOf(db, memberId) {
  for (const reservation of db.prepare(`${SELECT} WHERE member_id = ? AND ${ACTIVE} ORDER BY id`).all(memberId)) cancel(db, reservation);
}

/** Uses up the copy that is put aside for this member. false when there is none. */
export const fulfil = (db, toolId, memberId) =>
  db.prepare("UPDATE reservations SET status = 'fulfilled' WHERE tool_id = ? AND member_id = ? AND status = 'ready'").run(toolId, memberId).changes > 0;

export const isAwaited = (db, toolId) => Boolean(db.prepare("SELECT 1 FROM reservations WHERE tool_id = ? AND status = 'waiting'").get(toolId));
