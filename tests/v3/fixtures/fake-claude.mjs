/**
 * A `claude` for tests of `d3n-swarm auto`: a real process that writes the events a test tells it to, without any model.
 * The events have the form that Claude Code 2.1.358 writes; the ones of a refusal are BUILT, because nobody has seen them.
 * POSIX only, because `auto` refuses on Windows: `claude` is a script with the path of this file and of its folder in it.
 *
 * `claude --version` prints a version and does not count as a start.
 * The n-th start does the steps of the n-th list in `sessions.json`, or DEFAULT when there is none, and then exits:
 *   { out: object }     writes it as one line
 *   { raw: "text" }     writes the text as it is, so also half a line
 *   { flood: MB }       writes at least that many MB of lines of known and unknown types
 *   { leave: file, stubborn }  starts a child in a group of its own that adds a dot to the file every 100 ms. On SIGTERM it
 *                       adds "terminated" and exits. A stubborn one ignores that, and holds the output of the session open
 *   { stubborn: true }  from now on, this process ignores SIGTERM
 *   { quiet: minutes }  writes nothing until that much time of the clock in the test has passed, or until the test deletes the file `quiet`
 *   { hang: true }      stays there until something ends it
 *   { exit: code }      the exit code at the end
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const EV = {
  init: (permissionMode = "auto") => ({ type: "system", subtype: "init", cwd: "/work/repo", session_id: "s", tools: ["Task", "Bash"], permissionMode, claude_code_version: "2.1.358" }),
  tool: () => ({ type: "assistant", message: { model: "claude-haiku-5-5", type: "message", role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "d3n-swarm status --json" } }] }, session_id: "s" }),
  /** `resetsAt` in ms; without it, the event names no time. */
  limit: (status, resetsAt, isUsingOverage = false) => ({ type: "rate_limit_event", rate_limit_info: { status, ...(resetsAt ? { resetsAt: resetsAt / 1000 } : {}), rateLimitType: "five_hour", isUsingOverage }, session_id: "s" }),
  result: (result = "All done. Every plan is closed.", more = {}) => ({ type: "result", subtype: "success", is_error: false, num_turns: 6, api_error_status: null, result, permission_denials: [], session_id: "s", ...more }),
  refusal: () => EV.result("You've hit your 5-hour limit · resets 11pm", { is_error: true, num_turns: 1, api_error_status: 429 })
};
const out = (event) => ({ out: event });
/** It works a little, says that everything is done, and ends with 0. */
export const DEFAULT = [out(EV.init()), out(EV.tool()), out(EV.result())];
/** Claude Code refuses before any work. */
export const refused = (resetsAt) => [out(EV.init()), out(EV.limit("rejected", resetsAt)), out(EV.refusal()), { exit: 1 }];
/** The quota ends in the middle of the work. */
export const cutOff = (resetsAt) => [out(EV.init()), out(EV.tool()), out(EV.limit("rejected", resetsAt)), out(EV.refusal()), { exit: 1 }];

const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** Makes `claude` in the folder `bin`, and its files in `dir`. */
export function installFakeClaude({ bin, dir }) {
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(bin, "claude"), `#!${process.execPath}\nimport(${JSON.stringify(import.meta.url)}).then((m) => m.main(${JSON.stringify(dir)}));\n`, { mode: 0o755 });
  const log = path.join(dir, "log.jsonl");
  return {
    /** The steps of each session, in order. */
    script: (sessions) => fs.writeFileSync(path.join(dir, "sessions.json"), JSON.stringify(sessions)),
    /** Every start so far: `{ n, pid, pgid, args, cwd, env }`. `pgid` is null where /proc is missing. */
    starts: () => linesOf(log).filter((e) => e.args),
    /** The numbers of the sessions that did all their steps. */
    ended: () => linesOf(log).filter((e) => e.ended).map((e) => e.n),
    /** The process ids of all sessions and their children. */
    pids: () => linesOf(log).flatMap((e) => (e.pid ? [e.pid] : [])),
    /** The file that is there while a session waits for the clock. It holds the ms that must pass and the number of bytes written before. */
    quiet: path.join(dir, "quiet")
  };
}

// --- the program ---

/** Nothing outlives a test run for long. */
const LIFETIME = 60_000;
const CHILD = `const fs = require("node:fs");
const [file, stubborn] = process.argv.slice(1);
process.on("SIGTERM", () => {
  if (stubborn === "true") return;
  fs.appendFileSync(file, "terminated");
  process.exit();
});
const dot = () => fs.appendFileSync(file, ".");
dot();
setInterval(dot, 100);
setTimeout(() => process.exit(), ${LIFETIME});`;

let written = 0;
const write = (text) => {
  written += Buffer.byteLength(text);
  return new Promise((resolve) => process.stdout.write(text, resolve));
};

async function flood(mb) {
  const text = "x".repeat(8000);
  let left = mb * 1024 * 1024;
  while (left > 0) {
    const chunk = Array.from({ length: 32 }, (_, i) => `${JSON.stringify(i % 4 === 0 ? { type: `unknown_${i}`, text } : { type: "user", message: { role: "user", content: [{ type: "tool_result", content: text }] } })}\n`).join("");
    left -= chunk.length;
    await write(chunk);
  }
}

export async function main(dir) {
  if (process.argv[2] === "--version") return console.log("2.1.358 (Claude Code)"); // no session
  const log = (entry) => fs.appendFileSync(path.join(dir, "log.jsonl"), `${JSON.stringify(entry)}\n`);
  const n = linesOf(path.join(dir, "log.jsonl")).filter((e) => e.args).length + 1;
  const stat = fs.existsSync("/proc/self/stat") ? fs.readFileSync("/proc/self/stat", "utf8") : null;
  log({ n, pid: process.pid, pgid: stat && Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]), args: process.argv.slice(2), cwd: process.cwd(), env: process.env });
  setTimeout(() => process.exit(99), LIFETIME);

  const quiet = path.join(dir, "quiet");
  const steps = JSON.parse(fs.readFileSync(path.join(dir, "sessions.json"), "utf8"))[n - 1] ?? DEFAULT;
  for (const step of steps) {
    if (step.out) await write(`${JSON.stringify(step.out)}\n`);
    if (step.raw) await write(step.raw);
    if (step.flood) await flood(step.flood);
    if (step.leave) {
      const child = spawn(process.execPath, ["-e", CHILD, step.leave, String(step.stubborn === true)], { detached: true, stdio: ["ignore", step.stubborn ? "inherit" : "ignore", "ignore"] });
      child.unref();
      log({ pid: child.pid });
      while (!fs.existsSync(step.leave)) await delay(5); // now its handler is there
    } else if (step.stubborn) process.on("SIGTERM", () => {});
    if (step.quiet) {
      fs.writeFileSync(`${quiet}.tmp`, `${step.quiet * 60_000} ${written}`);
      fs.renameSync(`${quiet}.tmp`, quiet);
      while (fs.existsSync(quiet)) await delay(5);
    }
    if (step.hang) await delay(2 * LIFETIME);
    if (step.exit !== undefined) process.exitCode = step.exit;
  }
  log({ n, ended: true });
  process.exit();
}
