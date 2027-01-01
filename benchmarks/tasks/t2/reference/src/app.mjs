import http from "node:http";
import { HttpError } from "./errors.mjs";
import { needId } from "./input.mjs";
import { addLoan, extendLoan, listLoans, returnLoan } from "./loans.mjs";
import { addMember, getMember, removeMember } from "./members.mjs";
import { addReservation, cancelReservation, current, getReservation, listReservations } from "./reservations.mjs";
import { addTool, changeTool, getTool, listTools } from "./tools.mjs";

/** [method, path, status on success, handler(db, { id, body, query })] */
const ROUTES = [
  ["POST", /^\/members$/, 201, (db, { body }) => addMember(db, body)],
  ["GET", /^\/members\/(\d+)$/, 200, (db, { id }) => getMember(db, id)],
  ["DELETE", /^\/members\/(\d+)$/, 200, (db, { id }) => removeMember(db, id)],
  ["POST", /^\/tools$/, 201, (db, { body }) => addTool(db, body)],
  ["GET", /^\/tools$/, 200, (db) => listTools(db)],
  ["GET", /^\/tools\/(\d+)$/, 200, (db, { id }) => current(db, () => getTool(db, id))],
  ["PATCH", /^\/tools\/(\d+)$/, 200, (db, { id, body }) => changeTool(db, id, body)],
  ["POST", /^\/loans$/, 201, (db, { body }) => addLoan(db, body)],
  ["GET", /^\/loans$/, 200, (db, { query }) => listLoans(db, needId(Number(query.get("memberId")), "memberId"))],
  ["POST", /^\/loans\/(\d+)\/return$/, 200, (db, { id }) => returnLoan(db, id)],
  ["POST", /^\/loans\/(\d+)\/extend$/, 200, (db, { id }) => extendLoan(db, id)],
  ["POST", /^\/reservations$/, 201, (db, { body }) => addReservation(db, body)],
  ["GET", /^\/reservations$/, 200, (db, { query }) => listReservations(db, query)],
  ["GET", /^\/reservations\/(\d+)$/, 200, (db, { id }) => getReservation(db, id)],
  ["DELETE", /^\/reservations\/(\d+)$/, 200, (db, { id }) => cancelReservation(db, id)]
];

async function readBody(req) {
  let text = "";
  for await (const chunk of req.setEncoding("utf8")) {
    text += chunk;
    if (text.length > 100_000) throw new HttpError(413, "The body is too long.");
  }
  if (text === "") return {};
  let body;
  try { body = JSON.parse(text); } catch { throw new HttpError(400, "The body is not JSON."); }
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "The body must be a JSON object.");
  return body;
}

async function handle(db, req) {
  const url = new URL(req.url, "http://localhost");
  const body = await readBody(req);
  for (const [method, pattern, status, handler] of ROUTES) {
    const match = method === req.method && pattern.exec(url.pathname);
    if (match) return [status, handler(db, { id: Number(match[1]), body, query: url.searchParams })];
  }
  throw new HttpError(404, "There is nothing here.");
}

export const createApp = (db) => http.createServer(async (req, res) => {
  let status, answer;
  try {
    [status, answer] = await handle(db, req);
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    [status, answer] = err instanceof HttpError ? [err.status, { error: err.message }] : [500, { error: "Something went wrong." }];
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
});
