import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { need } from "./errors.mjs";
import { now } from "./time.mjs";

const MAX_WRONG = 5;
const LOCK = 15 * 60_000;
const hash = (pin, salt) => scryptSync(pin, salt, 32);
const digest = (token) => createHash("sha256").update(token).digest("hex");

export function hashPin(pin) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${hash(pin, salt).toString("hex")}`;
}
function matches(pin, stored) {
  const [salt, key] = stored.split(":");
  return timingSafeEqual(hash(pin, salt), Buffer.from(key, "hex"));
}

export const findByName = (db, name) => db.prepare("SELECT * FROM employees WHERE NOT removed").all().find((e) => e.name.toLowerCase() === name.toLowerCase());

/** Not inside a transaction: the count of a refused sign-in has to stay. */
export function login(db, managerPin, { name, pin }) {
  need(typeof name === "string" && typeof pin === "string", "name and pin are needed.");
  const key = name.trim().toLowerCase();
  const attempt = db.prepare("SELECT * FROM attempts WHERE name = ?").get(key);
  const locked = attempt?.locked_until && Date.parse(attempt.locked_until) > now();
  need(!locked, "Too many wrong PINs. Try again in 15 minutes.", 429);
  const employee = key === "manager" ? null : findByName(db, key);
  const stored = key === "manager" ? managerPin : employee?.pin;
  if (!matches(pin, stored ?? `00:${"00".repeat(32)}`) || !stored) {
    const wrong = (attempt?.locked_until ? 0 : attempt?.wrong ?? 0) + 1;
    db.prepare("INSERT OR REPLACE INTO attempts VALUES (?, ?, ?)").run(key, wrong, wrong >= MAX_WRONG ? new Date(now() + LOCK).toISOString() : null);
    need(false, "The name or the PIN is wrong.", 401);
  }
  db.prepare("DELETE FROM attempts WHERE name = ?").run(key);
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions VALUES (?, ?)").run(digest(token), employee?.id ?? null);
  return { token, role: employee ? "employee" : "manager", employeeId: employee?.id ?? null };
}

export function whoIs(db, header) {
  const token = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  const session = token && db.prepare("SELECT * FROM sessions WHERE token = ?").get(digest(token));
  need(session, "Please sign in.", 401);
  return { token: session.token, role: session.employee_id ? "employee" : "manager", id: session.employee_id };
}
export const logout = (db, user) => { db.prepare("DELETE FROM sessions WHERE token = ?").run(user.token); return {}; };
