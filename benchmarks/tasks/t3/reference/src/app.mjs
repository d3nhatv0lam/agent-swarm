import fs from "node:fs";
import http from "node:http";
import { hashPin, login, logout, whoIs } from "./auth.mjs";
import { transaction } from "./db.mjs";
import { HttpError, need } from "./errors.mjs";
import * as p from "./planner.mjs";
import { undo } from "./store.mjs";

/** [method, path, who, handler(db, { id, body, query, user })]; `id` is the number or the Monday in the path. */
const ROUTES = [
  ["POST", "/api/logout", "staff", (db, { user }) => logout(db, user)],
  ["GET", "/api/employees", "manager", (db) => p.listEmployees(db)],
  ["POST", "/api/employees", "manager", (db, { body }) => p.addEmployee(db, body), 201],
  ["PATCH", "/api/employees/:id", "manager", (db, { id, body }) => p.changeEmployee(db, id, body)],
  ["DELETE", "/api/employees/:id", "manager", (db, { id }) => p.removeEmployee(db, id)],
  ["GET", "/api/absences", "manager", (db) => p.listAbsences(db)],
  ["POST", "/api/absences", "manager", (db, { body }) => p.addAbsence(db, body), 201],
  ["DELETE", "/api/absences/:id", "manager", (db, { id }) => p.removeAbsence(db, id)],
  ["GET", "/api/shifts", "manager", (db, { query }) => p.listShifts(db, query.get("week"))],
  ["POST", "/api/shifts", "manager", (db, { body }) => p.addShift(db, body), 201],
  ["PATCH", "/api/shifts/:id", "manager", (db, { id, body }) => p.changeShift(db, id, body)],
  ["DELETE", "/api/shifts/:id", "manager", (db, { id, query }) => p.removeShift(db, id, query.get("version") ? Number(query.get("version")) : undefined)],
  ["GET", "/api/weeks/:monday", "manager", (db, { id }) => p.getWeek(db, id)],
  ["POST", "/api/weeks/:monday/copy", "manager", (db, { id, body }) => p.copyWeek(db, id, body), 201],
  ["POST", "/api/weeks/:monday/publish", "manager", (db, { id }) => p.publish(db, id)],
  ["GET", "/api/plan", "staff", (db, { query }) => p.getPlan(db, query.get("week"))],
  ["GET", "/api/offers", "staff", (db) => p.listOffers(db)],
  ["POST", "/api/offers", "employee", (db, { user, body }) => p.addOffer(db, user, body), 201],
  ["DELETE", "/api/offers/:id", "employee", (db, { user, id }) => p.withdrawOffer(db, user, id)],
  ["POST", "/api/offers/:id/take", "employee", (db, { user, id }) => p.takeOffer(db, user, id)],
  ["POST", "/api/offers/:id/approve", "manager", (db, { id }) => p.approveOffer(db, id)],
  ["POST", "/api/offers/:id/reject", "manager", (db, { id }) => p.rejectOffer(db, id)],
  ["POST", "/api/undo", "manager", (db) => { undo(db); return {}; }],
  ["GET", "/api/report.csv", "manager", (db, { query }) => p.report(db, query.get("month"))]
].map(([method, path, ...rest]) => [method, new RegExp(`^${path.replace(":id", "(\\d+)").replace(":monday", "([^/]+)").replace(".csv", "\\.csv")}$`), ...rest]);

const FILES = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/style.css": ["style.css", "text/css"] };

async function readBody(req) {
  let text = "";
  for await (const chunk of req.setEncoding("utf8")) {
    text += chunk;
    need(text.length <= 100_000, "The body is too long.");
  }
  if (text === "") return {};
  let body = null;
  try { body = JSON.parse(text); } catch { /* refused below */ }
  need(body !== null && typeof body === "object" && !Array.isArray(body), "The body must be a JSON object.");
  return body;
}

async function handle(db, managerPin, req) {
  const url = new URL(req.url, "http://localhost");
  const body = await readBody(req);
  if (req.method === "POST" && url.pathname === "/api/login") return [200, login(db, managerPin, body)];
  const user = whoIs(db, req.headers.authorization);
  for (const [method, pattern, who, handler, status = 200] of ROUTES) {
    const match = method === req.method && pattern.exec(url.pathname);
    if (!match) continue;
    need(who === "staff" || who === user.role, "You may not do this.", 403);
    const id = /^\d+$/.test(match[1] ?? "") ? Number(match[1]) : match[1];
    return [status, transaction(db, () => handler(db, { id, body, query: url.searchParams, user }))];
  }
  throw new HttpError(404, "There is nothing here.");
}

export function createApp(db, pin) {
  const managerPin = hashPin(pin);
  return http.createServer(async (req, res) => {
    const file = req.method === "GET" && FILES[req.url.split("?")[0]];
    if (file) {
      res.writeHead(200, { "content-type": `${file[1]}; charset=utf-8`, "cache-control": "no-cache", "content-security-policy": "default-src 'self'; img-src data:" });
      return res.end(fs.readFileSync(new URL(`../public/${file[0]}`, import.meta.url)));
    }
    let status, answer;
    try {
      [status, answer] = await handle(db, managerPin, req);
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      [status, answer] = err instanceof HttpError ? [err.status, { error: err.message, ...err.extra }] : [500, { error: "Something went wrong." }];
    }
    const csv = typeof answer === "string";
    res.writeHead(status, { "content-type": csv ? "text/csv; charset=utf-8" : "application/json", "cache-control": "no-store" }).end(csv ? answer : JSON.stringify(answer));
  });
}
