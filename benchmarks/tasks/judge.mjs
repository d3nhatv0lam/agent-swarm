#!/usr/bin/env node
// Blind judges for the results of one task. Spends quota, so a human starts it. See README.md.
// It removes nothing: its copies stay in the temporary folder of the system.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sandbox } from "../review/run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: { task: { type: "string" }, results: { type: "string" }, out: { type: "string" }, judge: { type: "string", default: "claude" }, cap: { type: "string", default: "3" }, model: { type: "string" }, only: { type: "string" } }
});
if (!values.task || !values.results || !values.out) {
  console.error("Usage: node benchmarks/tasks/judge.mjs --task t3 --results <dir> --out <new dir> [--judge claude|gemini] [--cap 3] [--model <m>] [--only single.1]");
  process.exit(2);
}
const task = path.join(HERE, values.task);
/** Tests, docs, history and hidden folders would tell how an app was made. */
const TRACES = /^(\..+|docs|tests?|node_modules)$/;

const PROMPT = `You judge a program that somebody else wrote. \`request.md\` and \`answers.md\` say what it has to do, \`app/\` is the program. Its tests were left out on purpose. Find defects: places where the program, in use, does something else than the two texts ask for, loses or corrupts data, is insecure, or cannot be used. Most obvious behaviour is known to work, so look for what ordinary tests miss. Do not report style, missing tests, missing features that nobody asked for, or what the texts leave open.

A defect counts only if you have reproduced it by running the program. For each one write \`findings/NN.mjs\`, a script without packages (\`playwright-core\` can be imported, with executablePath "/usr/bin/google-chrome-stable" and args ["--no-sandbox"]) that starts the program from the folder in the environment variable APP_DIR with its own new temporary data, shows the defect, prints what was expected and what happened, and exits with 1 if the defect is there and 0 if not. Stop every process that you start. Do not change \`app/\`.

At the end write \`findings/report.json\`: a list of { "file", "title", "severity", "quote", "scenario" }. "severity" is "serious" (a wrong stored value, lost data, a security hole, or a main function that does not work in normal use) or "minor". "quote" is the sentence of the texts that is broken. Report at most 10, the worst first, and an empty list if you find none. A wrong report counts against you.`;

async function judge(name) {
  const out = path.join(path.resolve(values.out), `${values.judge}-${name}`);
  if (fs.existsSync(out)) throw new Error(`${out} exists already`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "judge-")); // its random name is all that the judge learns about the origin
  fs.cpSync(path.join(path.resolve(values.results), name, "app"), path.join(work, "app"), { recursive: true, filter: (from) => !TRACES.test(path.basename(from)) });
  for (const file of ["request.md", "answers.md"]) fs.copyFileSync(path.join(task, file), path.join(work, file));
  fs.cpSync(path.join(HERE, "node_modules"), path.join(work, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(work, "findings"));
  const claude = values.judge === "claude";
  const program = fs.realpathSync(spawnSync("sh", ["-c", `command -v ${claude ? "claude" : "agy"}`], { encoding: "utf8" }).stdout.trim());
  const box = [...sandbox(work, work, program).slice(0, -1), "--unshare-pid"];
  const gemini = path.join(os.homedir(), ".gemini"); // the login of agy
  if (!claude) box.push("--bind", gemini, gemini);
  // Both judges may run any command: bwrap is the limit, and a headless agy stops at the first command that is not allowed.
  const args = claude
    ? ["-p", PROMPT, "--model", values.model ?? "opus", "--effort", "high", "--max-budget-usd", values.cap, "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands", "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Read,Glob,Grep,Edit,Write", "--output-format", "stream-json", "--verbose"]
    : ["-p", PROMPT, "--model", values.model ?? "gemini-helium-high", "--no-server", "--mode", "accept-edits", "--settings", JSON.stringify({ permissions: { allow: ["command(*)"] } }), "--output-format", "stream-json"];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLAUDE")));
  const child = spawn("timeout", ["60m", "bwrap", ...box, program, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr)]);
  fs.cpSync(path.join(work, "findings"), out, { recursive: true });
  fs.writeFileSync(path.join(out, "log.txt"), `${stdout}\n${stderr}`);
  const cost = /"total_cost_usd":([\d.]+)/.exec(stdout.split("\n").findLast((l) => l.includes('"type":"result"')) ?? "")?.[1];
  console.log(values.judge, name, cost ? `$${Number(cost).toFixed(2)}` : "cost unknown", fs.existsSync(path.join(out, "report.json")) ? "report" : "NO REPORT");
}

const names = fs.readdirSync(path.resolve(values.results)).filter((n) => !values.only || n === values.only);
for (const res of await Promise.allSettled(names.map(judge))) if (res.status === "rejected") { console.error(res.reason); process.exitCode = 1; }
