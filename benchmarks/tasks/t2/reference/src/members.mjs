import { now } from "./clock.mjs";
import { HttpError } from "./errors.mjs";
import { needName } from "./input.mjs";
import { cancelAllOf, current } from "./reservations.mjs";

export function getMember(db, id) {
  const member = db.prepare("SELECT id, name FROM members WHERE id = ? AND left_at IS NULL").get(id);
  if (!member) throw new HttpError(404, `There is no member ${id}.`);
  return member;
}

export function addMember(db, body) {
  const { lastInsertRowid } = db.prepare("INSERT INTO members (name) VALUES (?)").run(needName(body.name));
  return getMember(db, lastInsertRowid);
}

export const removeMember = (db, id) => current(db, () => {
  const member = getMember(db, id);
  if (db.prepare("SELECT 1 FROM loans WHERE member_id = ? AND returned_at IS NULL").get(id)) throw new HttpError(409, `${member.name} still has tools at home.`);
  db.prepare("UPDATE members SET left_at = ? WHERE id = ?").run(now(), id);
  cancelAllOf(db, id);
  return member;
});
