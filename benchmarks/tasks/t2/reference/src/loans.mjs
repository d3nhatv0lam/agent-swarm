import { addHours, now } from "./clock.mjs";
import { HttpError } from "./errors.mjs";
import { needId, needRequestId } from "./input.mjs";
import { getMember } from "./members.mjs";
import { current, fulfil, handOut, isAwaited } from "./reservations.mjs";
import { getTool } from "./tools.mjs";

const MAX_LOANS = 3;
const LOAN_HOURS = 14 * 24;
const EXTENSION_HOURS = 7 * 24;
const SELECT = "SELECT id, tool_id AS toolId, member_id AS memberId, due_at AS dueAt, returned_at AS returnedAt FROM loans";

export function listLoans(db, memberId) {
  getMember(db, memberId);
  return db.prepare(`${SELECT} WHERE member_id = ? ORDER BY id`).all(memberId);
}

function getLoan(db, id) {
  const loan = db.prepare(`${SELECT} WHERE id = ?`).get(id);
  if (!loan) throw new HttpError(404, `There is no loan ${id}.`);
  return loan;
}

function getOpenLoan(db, id) {
  const loan = getLoan(db, id);
  if (loan.returnedAt) throw new HttpError(409, `Loan ${id} was already returned.`);
  return loan;
}

export const addLoan = (db, body) => current(db, () => {
  const requestId = needRequestId(body.requestId);
  const repeated = requestId && db.prepare(`${SELECT} WHERE request_id = ?`).get(requestId);
  if (repeated) return repeated;
  const tool = getTool(db, needId(body.toolId, "toolId"));
  const member = getMember(db, needId(body.memberId, "memberId"));
  const { open } = db.prepare("SELECT count(*) AS open FROM loans WHERE member_id = ? AND returned_at IS NULL").get(member.id);
  if (open >= MAX_LOANS) throw new HttpError(409, `${member.name} already has ${MAX_LOANS} tools at home.`);
  if (!fulfil(db, tool.id, member.id) && tool.available < 1) throw new HttpError(409, `No copy of ${tool.name} is available.`);
  const { lastInsertRowid } = db.prepare("INSERT INTO loans (tool_id, member_id, due_at, request_id) VALUES (?, ?, ?, ?)")
    .run(tool.id, member.id, addHours(now(), LOAN_HOURS), requestId);
  return getLoan(db, lastInsertRowid);
});

export const returnLoan = (db, id) => current(db, () => {
  const loan = getOpenLoan(db, id);
  db.prepare("UPDATE loans SET returned_at = ? WHERE id = ?").run(now(), id);
  handOut(db, loan.toolId, now());
  return getLoan(db, id);
});

export const extendLoan = (db, id) => current(db, () => {
  const loan = getOpenLoan(db, id);
  if (isAwaited(db, loan.toolId)) throw new HttpError(409, "Someone is waiting for this tool.");
  db.prepare("UPDATE loans SET due_at = ? WHERE id = ?").run(addHours(loan.dueAt, EXTENSION_HOURS), id);
  return getLoan(db, id);
});
