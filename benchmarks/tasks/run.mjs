#!/usr/bin/env node
// Runs one task in up to four ways of working on live sessions of Claude Code. Spends quota, so a human starts it. See README.md.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { git } from "../review/build.mjs";
import { sandbox } from "../review/run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANCH = "feat/change";
/** The only thing that the "user" ever says after the request. */
const REPLY = "Approved. For anything you asked: the product decisions in my first message hold, and what they do not settle you decide yourself. Go on until it is finished.";

const { values } = parseArgs({
  options: {
    task: { type: "string", default: "t1" }, n: { type: "string", default: "1" }, bundle: { type: "string" }, // unpacked package with node_modules
    cap: { type: "string", default: "5" }, model: { type: "string", default: "opus" }, effort: { type: "string", default: "high" },
    minutes: { type: "string", default: "90" }, out: { type: "string", default: path.join(HERE, "results") }, only: { type: "string" }
  }
});
if (!values.bundle) {
  console.error("Usage: node benchmarks/tasks/run.mjs --bundle <dir> [--task t1] [--n 1] [--cap 5] [--model opus] [--effort high] [--minutes 90] [--only single|swarm|light] [--out <dir>]");
  process.exit(2);
}
const task = path.join(HERE, values.task);
const claude = fs.realpathSync(spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim());
const request = `${fs.readFileSync(path.join(task, "request.md"), "utf8")}\n${fs.readFileSync(path.join(task, "answers.md"), "utf8")}`;

/** A repo with the start state, a remote that is a local folder, and a `gh` that is a program of our own. */
async function build(way) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-")));
  const [repo, home, bin, remote, sessions] = ["app", "home", "bin", "remote.git", "sessions"].map((d) => path.join(work, d));
  for (const dir of [home, bin, sessions]) fs.mkdirSync(dir);
  fs.cpSync(path.join(task, "base"), repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "dev");
  git(repo, "config", "user.email", "dev@example.com");
  // The sandbox hides this repo, so the fake `gh` is copied. The wrapper keeps its variables away from every other program.
  const fixture = path.join(work, "fake-gh.mjs");
  fs.copyFileSync(path.join(HERE, "../../tests/v3/fixtures/fake-gh.mjs"), fixture);
  const gh = (await import(pathToFileURL(fixture).href)).installFakeGh({ bin: path.join(work, "gh-bin"), dir: path.join(work, "gh"), remote });
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nexport NODE_OPTIONS='${gh.env.NODE_OPTIONS}' FAKE_GH='${gh.env.FAKE_GH}'\nexec '${work}/gh-bin/gh' "$@"\n`, { mode: 0o755 });
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLAUDE"))), PATH: `${bin}:${process.env.PATH}` };
  if (way !== "single") {
    const res = spawnSync("node", [path.join(path.resolve(values.bundle), "scripts/install.mjs"), "--local", "--harness", "claude", "--project", repo, "--shim-dir", bin, "-y"], { cwd: repo, env: { ...env, HOME: home }, encoding: "utf8" });
    if (res.status !== 0) throw new Error(res.stdout + res.stderr);
    fs.appendFileSync(path.join(repo, ".gitignore"), ".swarm/\n");
    // What a user would add to the config for this kind of project, such as `uiGlobs`.
    const extra = fs.existsSync(path.join(task, "swarm.json")) ? JSON.parse(fs.readFileSync(path.join(task, "swarm.json"), "utf8")) : {};
    fs.mkdirSync(path.join(repo, ".swarm"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".swarm/config.json"), `${JSON.stringify({ schema: "d3n-swarm/config@1", ...(way === "swarm" && { autonomy: "full" }), verify: { test: ["npm", "test"] }, ...extra }, null, 2)}\n`);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "chore: start");
  git(work, "init", "-q", "--bare", "-b", "main", remote);
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "switch", "-q", "-c", BRANCH);
  return { work, repo, sessions, env, gh };
}

/** One call of Claude Code. Returns its events. */
async function call({ work, repo, sessions, env }, prompt, budget, resume) {
  const config = path.join(os.homedir(), ".claude");
  const mask = ["CLAUDE.md", "RTK.md"].map((f) => path.join(config, f)).filter((f) => fs.existsSync(f)).flatMap((f) => ["--ro-bind", "/dev/null", f]);
  const flags = [...sandbox(work, repo, claude).slice(0, -1), ...mask, "--bind", sessions, path.join(config, "projects"), "--unshare-pid"];
  const child = spawn("timeout", [`${values.minutes}m`, "bwrap", ...flags, claude, "-p", prompt, ...(resume ? ["--resume", resume] : []),
    "--model", values.model, "--effort", values.effort, "--max-budget-usd", budget.toFixed(2), "--setting-sources", "project", "--strict-mcp-config",
    "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Agent,Skill,Read,Glob,Grep,Edit,Write", "--output-format", "stream-json", "--verbose"
  ], { env, stdio: ["ignore", "pipe", "pipe"] });
  const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr)]);
  const log = stdout.split("\n").flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  return { prompt, budget, log, stderr: stderr.slice(-2000), result: log.findLast((e) => e.type === "result") ?? null };
}

/** The swarm is finished when it opened its PR. The others are, unless the last paragraph asks something. */
const finished = (way, place, last) => (way === "swarm" ? place.gh.state().prs.length > 0 : !/\?\s*$/.test(last.result.result ?? ""));

/** A session and its answers, until it is finished, out of money, or asked too often. */
async function work(way, place, prompt, cap) {
  const calls = [];
  const spent = () => calls.reduce((sum, c) => sum + (c.result?.total_cost_usd ?? 0), 0);
  for (let next = prompt; calls.length < 7 && cap - spent() > 0.05; next = REPLY) {
    const last = await call(place, next, cap - spent(), calls.at(-1)?.result.session_id);
    calls.push(last);
    if (!last.result || last.result.is_error || last.result.subtype !== "success" || finished(way, place, last)) break;
  }
  return { calls, cost: spent(), replies: calls.length - 1, minutes: calls.reduce((sum, c) => sum + (c.result?.duration_ms ?? 0), 0) / 60000, end: calls.at(-1)?.result?.subtype ?? "no result" };
}

function save(name, way, place, done) {
  const dir = path.join(path.resolve(values.out), values.task, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(place.repo, path.join(dir, "app"), { recursive: true });
  fs.writeFileSync(path.join(dir, "run.json"), `${JSON.stringify({ way, model: values.model, effort: values.effort, ...done, calls: undefined, prs: place.gh.state().prs.length }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "calls.json"), JSON.stringify(done.calls));
  console.log(name, `$${done.cost.toFixed(2)}`, `${done.minutes.toFixed(1)} min`, `replies ${done.replies}`, done.end);
}

async function session(way, n) {
  const place = await build(way);
  const cap = Number(values.cap);
  try {
    const first = await work(way, place, { swarm: `/agent-swarm ${request}`, light: `/d3n-light ${request}` }[way] ?? request, cap);
    save(`${way}.${n}`, way, place, first);
    if (way !== "single") return;
    // "single + review" goes on from the very result of "single", so the two differ only in the review.
    const review = await work("review", place, `Someone else made the change below in this repo; \`git diff main\` and \`git status\` show it. Review it against the request, critically and as a whole, and fix every problem that you find. The result has to be ready to use.\n\n<request>\n${request}\n</request>`, cap - first.cost);
    save(`review.${n}`, "review", place, { calls: [...first.calls, ...review.calls], cost: first.cost + review.cost, replies: first.replies + review.replies, minutes: first.minutes + review.minutes, end: review.end });
  } finally {
    fs.rmSync(place.work, { recursive: true, force: true });
  }
}

const jobs = Array.from({ length: Number(values.n) }, (_, i) => ["single", "swarm", "light"].filter((w) => (values.only ? w === values.only : w !== "light")).map((way) => [way, i + 1])).flat();
for (const res of await Promise.allSettled(jobs.map(([way, n]) => session(way, n)))) {
  if (res.status === "rejected") { console.error(res.reason); process.exitCode = 1; }
}
