#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { abort as runAbort } from "./lib/cmd/abort.mjs";
import { run as runClose } from "./lib/cmd/close.mjs";
import { SwarmError, envelope, exitFor, formatRefusal } from "./lib/cmd/common.mjs";
import { pause as runPause, resume as runResume, takeover as runTakeover } from "./lib/cmd/owner.mjs";
import { run as runStart } from "./lib/cmd/start.mjs";
import { run as runStatus } from "./lib/cmd/status.mjs";
import { clean, ignoreHint, logTail } from "./lib/explain.mjs";
import { createDefaultIo } from "./lib/human.mjs";
import { resolveRun } from "./lib/run.mjs";
import { unlistedText } from "./lib/skills.mjs";
import { checkForUpdate, formatUpdateNotice } from "./lib/update-check.mjs";

const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readBundleVersion() {
  for (const manifest of ["plugin.json", "package.json"]) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(BUNDLE_ROOT, manifest), "utf8"));
      if (typeof data?.version === "string" && data.version.trim()) {
        return data.version.trim();
      }
    } catch {
      // Try next manifest
    }
  }
  return "0.0.0";
}

function formatCliHelp() {
  return [
    "Usage: d3n-swarm <command> [options]",
    "",
    "Commands:",
    "  init                                                    Set up this project: config, .gitignore, and what is still missing",
    "  plan check <plan-dir>                                   Validate plan schema, globs, DAG, and open questions",
    "  plan amend --reason <text> [--reset-task <id>...]       Amend an active plan (TTY required for risky edits)",
    "  plan amend --propose --reason <text> --model <m>        Ask a reviewer to approve changed plan files (autonomy full)",
    "    [--effort <lvl>] --token <t>",
    "  plan amend --reviewed|--discard --token <t>             Apply the approved proposal, or restore the plan files",
    "  spec check <spec-dir>                                   Validate spec.json and all member plans",
    "  spec status <spec-dir>                                  Show plan waves and live runs across linked worktrees",
    "  spec approve <spec-dir> [--retry <plan-id>]             Accept what differs from the baseline, clear a halt, and let a parked plan start again (TTY required)",
    "  spec worktree open|list|verify-merge|clean <spec-dir>   Manage parallel worktrees and group merges",
    "  start <plan-dir> --as <agy|claude|codex|generic>        Start a run and emit a one-time --token",
    "  status                                                  Show active run state, headMoved, and planChanged",
    "  task start <id> --model <m> [--effort <lvl>] --token <t> Start a task inside its assigned lane",
    "  task brief <id>                                         Print task brief with contractNotes and testFiles",
    "  task done <id> --token <t>                              Mark task done and lock touched files",
    "  task fail <id> --exit <quota|model-unavailable|error>   Record a task failure",
    "  task reopen <id> [--reason <text>] --token <t>          Reopen a done task after a failed review",
    "  verify --token <t>                                      Run configured test suite and record verification",
    "  try -- <program> [args]                                 Run a command in a throwaway copy of the repo (100 seconds at most)",
    "  review start <spec|quality|security|ui> --model <m>     Start an independent read-only review",
    "    [--effort <lvl>] [--full] --token <t>                 (a repeat covers only what changed, unless --full)",
    "  escalate --reason <text> --token <t>                    One more round after a retry cap, once per run (autonomy full)",
    "  halt <spec-dir> --reason <text>                         Stop a spec until a human approves it (autonomy full)",
    "  park --reason <text> [--needs-human] --token <t>        Put a stuck plan aside; its files go to a branch (autonomy full)",
    "  park <plan-dir> --reason <text>                         Put a plan aside that has no run (autonomy full)",
    "  settle <spec-dir> [--message <text>]                    Commit a closed or parked plan with proof (autonomy full)",
    "  finish <spec-dir|plan-dir>                              Final test, push and draft PR; merge and release if configured (autonomy full)",
    "  auto <spec-dir> --as claude [--max-hours <n>]           Work on a spec without you until it is finished or a limit is reached:",
    "    [--max-sessions <n>] [--max-stalled <n>]              24 hours, 10 sessions, 3 without progress (autonomy full, TTY required)",
    "  close --token <t>                                       Verify gates, handover, lessons, and archive run",
    "  pause | resume [--as <h>] | takeover --as <h> | abort   Interactive TTY human controls",
    "  update                                                  Update the CLI, hooks and skills to the latest npm version",
    "",
    "Global options:",
    "  --json                                                  Emit machine-readable JSON output",
    "  -h, --help                                              Show this help message",
    "  -v, --version                                           Print installed version"
  ].join("\n") + "\n";
}

async function runTask(rest, ctx) {
  const sub = rest[0];
  if (sub === "brief") {
    const mod = await import("./lib/cmd/brief.mjs");
    return mod.run(rest.slice(1), ctx);
  }
  if (sub !== "start" && sub !== "done" && sub !== "fail" && sub !== "reopen") {
    const err = new SwarmError(
      "E_USAGE",
      { subcommand: sub ?? null },
      "Expected: task start|done|fail|reopen|brief"
    );
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
  const mod = await import("./lib/cmd/task.mjs");
  return mod[sub](rest.slice(1), ctx);
}

async function runInit(rest, ctx) {
  const mod = await import("./lib/cmd/init.mjs");
  return mod.run(rest, ctx);
}

async function runUpdate(rest, ctx) {
  const mod = await import("./lib/cmd/update.mjs");
  return mod.run(rest, ctx);
}

async function runVerify(rest, ctx) {
  const mod = await import("./lib/cmd/verify.mjs");
  return mod.run(rest, ctx);
}

async function runTry(rest, ctx) {
  const mod = await import("./lib/cmd/try.mjs");
  return mod.run(rest, ctx);
}

async function runReview(rest, ctx) {
  const sub = rest[0];
  if (sub !== "start") {
    const err = new SwarmError(
      "E_USAGE",
      { subcommand: sub ?? null },
      "Expected: review start"
    );
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
  const mod = await import("./lib/cmd/review.mjs");
  return mod.start(rest.slice(1), ctx);
}

async function runPlan(rest, ctx) {
  const sub = rest[0];
  if (sub === "amend" && rest.some((a) => ["--propose", "--reviewed", "--discard"].includes(a))) {
    const mod = await import("./lib/cmd/amend-review.mjs");
    return mod.run(rest.slice(1), ctx);
  }
  if (sub === "amend") {
    const mod = await import("./lib/cmd/amend.mjs");
    return mod.amend(rest.slice(1), ctx);
  }
  if (sub === "check") {
    const mod = await import("./lib/cmd/check.mjs");
    return mod.planCheck(rest.slice(1), ctx);
  }
  const err = new SwarmError(
    "E_USAGE",
    { subcommand: sub ?? null },
    "Expected: plan amend|check"
  );
  return { exitCode: exitFor(err.code), result: envelope(err) };
}

async function runEscalate(rest, ctx) {
  const mod = await import("./lib/cmd/escalate.mjs");
  return mod.run(rest, ctx);
}

async function runHalt(rest, ctx) {
  const mod = await import("./lib/cmd/spec-control.mjs");
  return mod.halt(rest, ctx);
}

async function runPark(rest, ctx) {
  const mod = await import("./lib/cmd/park.mjs");
  return mod.run(rest, ctx);
}

async function runSettle(rest, ctx) {
  const mod = await import("./lib/cmd/settle.mjs");
  return mod.run(rest, ctx);
}

async function runFinish(rest, ctx) {
  const mod = await import("./lib/cmd/finish.mjs");
  return mod.run(rest, { ...ctx, io: undefined }); // it chooses its own, which depends on --json
}

async function runAuto(rest, ctx) {
  // When the terminal is closed, a failed write must not end the watcher before it has stopped its session.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  const mod = await import("./lib/cmd/auto.mjs");
  return mod.run(rest, { ...ctx, io: undefined }); // as for finish
}

async function runSpec(rest, ctx) {
  const sub = rest[0];
  if (sub === "approve") {
    const mod = await import("./lib/cmd/spec-control.mjs");
    return mod.approve(rest.slice(1), ctx);
  }
  if (sub === "check") {
    const mod = await import("./lib/cmd/check.mjs");
    return mod.specCheck(rest.slice(1), ctx);
  }
  if (sub === "status") {
    const mod = await import("./lib/cmd/check.mjs");
    return mod.specStatus(rest.slice(1), ctx);
  }
  if (sub === "worktree") {
    const mod = await import("./lib/cmd/worktree.mjs");
    return mod.run(rest.slice(1), ctx);
  }
  const err = new SwarmError(
    "E_USAGE",
    { subcommand: sub ?? null },
    "Expected: spec check|status|approve|worktree"
  );
  return { exitCode: exitFor(err.code), result: envelope(err) };
}

const COMMANDS = {
  start: runStart,
  status: runStatus,
  close: runClose,
  resume: runResume,
  pause: runPause,
  takeover: runTakeover,
  abort: runAbort,
  task: runTask,
  review: runReview,
  plan: runPlan,
  spec: runSpec,
  halt: runHalt,
  escalate: runEscalate,
  park: runPark,
  settle: runSettle,
  finish: runFinish,
  auto: runAuto,
  verify: runVerify,
  try: runTry,
  update: runUpdate,
  init: runInit
};

function warningLines(warnings) {
  return [`warnings: ${warnings.length}`, ...warnings.map((w) => `warning: ${formatErrorEntry(w)}`)];
}

// Two checks can need the same command: a first commit also commits the changed files.
const openChecks = (checks) => checks.filter((c) => c.ok !== true)
  .filter((c, i, open) => open.findIndex((o) => o.command === c.command) === i)
  .map((c) => clean(`${c.ok === null ? "unknown" : c.level}: ${c.text}: ${c.command}`));

const skillLines = ({ roles, unlisted }) => [
  ...Object.entries(roles).map(([role, s]) => clean(`skills ${role}: ${[...s.builtin, ...s.config.map((dir) => (s.missing.includes(dir) ? `${dir} (not found)` : dir))].join(", ") || "none"}`)),
  ...unlisted.map((dir) => clean(`note: ${unlistedText(dir)}`))
];

function initLines({ root, written, cancelled, skills, checks }) {
  return [
    clean(`project: ${root}`),
    cancelled ? "cancelled: nothing was written" : `written: ${written.join(", ") || "none"}`,
    ...skillLines(skills),
    ...openChecks(checks),
    "next: /d3n-brainstorm or /d3n-plan-intake"
  ];
}

/** What `init` would write, when it cannot ask. */
function proposalLines({ root, config, gitignoreAdded, gitignoreRemoved, skills, checks }) {
  return [
    `project: ${root}`,
    `${path.relative(root, resolveRun(root).configFile).split(path.sep).join("/")}:`,
    ...JSON.stringify(config, null, 2).split("\n"),
    ".gitignore:",
    ...gitignoreRemoved.map((l) => `- ${l}`),
    ...gitignoreAdded.map((l) => `+ ${l}`),
    ...skillLines(skills),
    ...openChecks(checks)
  ];
}

const guideLines = (guide) => (guide ? [`guide: ${guide}`] : []);
/** `auto` has shown its report already. */
const autoLines = (result) => `reason: ${result.reason}\nreport: ${result.report ?? "none"}\n`;
const parkingText = (parking) => (parking ? sanitizeLine(parking.reason) : "none");

/** What `verify` shows about a run that did not pass, after its usual lines. */
function verifyDetails(result, changedPaths) {
  const { repoRoot } = resolveRun(process.cwd());
  const lines = result.startError ? [`reason: ${clean(result.startError)}`] : [];
  if (result.changedFiles) {
    lines.push("reason: the tests changed files", ...result.changedFiles.map((f) => `  ${f.change} ${clean(f.path)}`));
    const more = result.changedCount - result.changedFiles.length;
    if (more > 0) lines.push(`  +${more} more`);
    const hint = ignoreHint(repoRoot, changedPaths, { verify: true });
    if (hint) lines.push(`hint: ${hint}`);
  }
  if (result.exit !== 0) { // a timeout is 124, and a command that did not start left no log
    const tail = logTail(path.resolve(repoRoot, result.log));
    if (tail.length > 0) lines.push("last lines of the log:", ...tail);
  }
  return lines;
}

/** The files of one failure, 20 at most. */
function pathLines(code, paths) {
  const lines = paths.slice(0, 20).map((p) => `${code}: ${clean(p.path)} (${clean(p.reason)})`);
  if (paths.length > 20) lines.push(`${code}: +${paths.length - 20} more`);
  return lines;
}

/** Each failure of `close`, or the files that `task done` refuses, then the hint for those files. */
function refusedLines({ code, details }) {
  const lines = [];
  const files = [];
  if (Array.isArray(details?.failures)) {
    for (const f of details.failures) {
      if (f.paths) {
        lines.push(...pathLines(f.code, f.paths));
        files.push(...f.paths);
      } else {
        const text = [f.kind, f.reason, f.open?.join(", ")].filter(Boolean).join(" ");
        lines.push([f.code, text].filter(Boolean).join(": "));
      }
    }
  } else if (code === "E_OUT_OF_SCOPE" && details?.paths) {
    lines.push(...pathLines(code, details.paths));
    files.push(...details.paths);
  }
  if (files.length > 0) {
    const hint = ignoreHint(resolveRun(process.cwd()).repoRoot, files.map((p) => p.path));
    if (hint) lines.push(`hint: ${hint}`);
  }
  return lines;
}

async function formatHumanSuccess(subcmd, rest, result, changedPaths) {
  switch (subcmd) {
    case "init":
      return `${initLines(result).join("\n")}\n`;
    case "start": {
      const lines = [`runId: ${result.runId}`, `token: ${result.token}`, ...guideLines(result.guide)];
      if (result.warnings?.length > 0) lines.push(...warningLines(result.warnings));
      return `${lines.join("\n")}\n`;
    }
    case "status":
      if (!result.active) return "active: false\n";
      if (result.corrupt) {
        return `active: true\ncorrupt: true\nerror: ${result.error}\n`;
      }
      return [
        `status: ${result.status}`,
        `runId: ${result.runId}`,
        `planId: ${result.planId}`,
        `owner: ${result.ownerHarness}`,
        `base: ${result.base}`,
        `headMoved: ${result.headMoved}`,
        `planChanged: ${result.planChanged}`,
        `parking: ${parkingText(result.parking)}`,
        `tasks: ${Array.isArray(result.tasks) ? result.tasks.length : 0}`
      ].join("\n") + "\n";
    case "close":
      return `archived: ${result.archived}\nhandover: ${result.handover}\nautonomy: ${result.autonomy}\n${
        result.distill ? `lessons: ${result.lessons}, time to distill them: ${result.distill}\n` : ""
      }`;
    case "pause":
      return `status: ${result.status}\n`;
    case "resume": {
      const running = Array.isArray(result.running) && result.running.length > 0
        ? result.running.join(", ")
        : "none";
      const proposal = result.proposal ? (result.proposal.verdict ?? "no verdict") : "none";
      return `token: ${result.token}\nrunning: ${running}\nreviews: ${result.reviews.join(", ") || "none"}\nproposal: ${proposal}\nplanChanged: ${result.planChanged}\nparking: ${parkingText(result.parking)}\n${guideLines(result.guide).map((l) => `${l}\n`).join("")}`;
    }
    case "escalate":
      return `escalated: ${result.escalated}\nunblocked: ${result.unblocked.join(", ") || "none"}\n`;
    case "park": {
      const lines = ["parked", "branch", "handover", "archived"].map((key) => `${key}: ${result[key] ?? "none"}`);
      if (result.warnings.length > 0) lines.push(...warningLines(result.warnings));
      return `${lines.join("\n")}\n`;
    }
    case "settle":
      return ["committed", "planId", "kind", "active", "merging"].map((key) => `${key}: ${result[key] ?? "none"}\n`).join("");
    case "finish": {
      const { test } = result;
      const lowered = result.lowered.join(", ").replace(/\p{Cc}+/gu, " "); // holds file names
      return [
        `level: ${result.level}`,
        `wanted: ${result.wanted}`,
        `lowered: ${lowered || "none"}`,
        `pr: ${result.pr ?? "none"}`,
        `merged: ${result.merged ?? "none"}`,
        `released: ${result.released}`,
        `test: exit ${test.exit}${test.timedOut ? ", timed out" : ""}\n`
      ].join("\n");
    }
    case "auto":
      return autoLines(result);
    case "takeover":
      return `token: ${result.token}\n`;
    case "halt":
      return `halted: ${result.halted}\nreason: ${sanitizeLine(result.reason)}\n`;
    case "abort":
      return `archived: ${result.archived}\n`;
    case "task": {
      if (rest[0] === "brief") {
        const mod = await import("./lib/cmd/brief.mjs");
        const text = mod.formatBrief(result);
        return text.endsWith("\n") ? text : `${text}\n`;
      }
      const lines = [];
      if (result.task !== undefined) lines.push(`task: ${result.task}`);
      if (result.state !== undefined) lines.push(`state: ${result.state}`);
      if (result.reason !== undefined) lines.push(`reason: ${result.reason}`);
      if (typeof result.attempts === "number") lines.push(`attempts: ${result.attempts}`);
      if (result.model !== undefined) lines.push(`model: ${result.model}`);
      if (result.dispatch !== undefined) lines.push(`dispatch: ${JSON.stringify(result.dispatch)}`);
      if (typeof result.files === "number") {
        lines.push(`files: ${result.files}`);
      } else if (result.files && typeof result.files === "object") {
        lines.push(`files: ${Object.keys(result.files).length}`);
      }
      if (result.hint !== undefined) lines.push(`hint: ${result.hint}`);
      // `task fail` has warnings too; its plain output stays as it was.
      if (rest[0] === "start" && result.warnings?.length > 0) lines.push(...warningLines(result.warnings));
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "review": {
      const lines = [];
      if (result.kind !== undefined) lines.push(`kind: ${result.kind}`);
      if (result.model !== undefined) lines.push(`model: ${result.model}`);
      if (result.scope !== undefined) lines.push(`scope: ${JSON.stringify(result.scope)}`);
      if (result.skills !== undefined) lines.push(`skills: ${JSON.stringify(result.skills)}`);
      if (result.dispatch !== undefined) lines.push(`dispatch: ${JSON.stringify(result.dispatch)}`);
      if (result.contentFp !== undefined) lines.push(`contentFp: ${result.contentFp}`);
      if (result.warnings?.length > 0) lines.push(...warningLines(result.warnings));
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "plan": {
      const lines = [];
      if (result.planFp !== undefined) lines.push(`planFp: ${result.planFp}`);
      if (result.reviewed !== undefined) lines.push(`reviewed: ${result.reviewed}`);
      if (result.proposal !== undefined) {
        lines.push(`proposal: ${result.proposal}`, `newFp: ${result.newFp}`, ...result.changes.map((c) => `change: ${sanitizeLine(c)}`), `dispatch: ${JSON.stringify(result.dispatch)}`);
      }
      if (result.discarded !== undefined) {
        lines.push(...(result.discarded.length > 0 ? result.discarded : ["none"]).map((f) => `discarded: ${f}`), `saved: ${result.saved ?? "none"}`);
      }
      if (result.rev !== undefined) lines.push(`rev: ${result.rev}`);
      if (result.planId !== undefined) lines.push(`planId: ${result.planId}`);
      if (Array.isArray(result.warnings)) lines.push(...warningLines(result.warnings));
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "spec": {
      const lines = [];
      if (result.specId !== undefined) lines.push(`specId: ${result.specId}`);
      if (rest[0] === "approve") {
        lines.push(`approved: ${result.specDir}`, `accepted: ${result.accepted.length}`);
      }
      if (rest[0] === "worktree") {
        if (result.group !== undefined) lines.push(`group: ${result.group}`);
        if (result.into !== undefined) lines.push(`into: ${result.into}`);
        if (result.mergePolicy !== undefined) lines.push(`mergePolicy: ${result.mergePolicy}`);
        if (result.applied !== undefined) lines.push(`applied: ${result.applied}`);
        if (result.clean !== undefined) lines.push(`clean: ${result.clean}`);
        if (Array.isArray(result.worktrees)) {
          for (const w of result.worktrees) {
            const extra = w.runStatus ? ` status=${w.runStatus} closed=${w.closed} dirty=${w.dirty}` : "";
            lines.push(`worktree: ${w.planId} branch=${w.branch} path=${w.path}${extra}`);
          }
        }
        if (Array.isArray(result.skipped)) {
          for (const s of result.skipped) lines.push(`skipped: ${s.planId} ${s.status}`);
        }
        if (Array.isArray(result.mergeCommands)) {
          for (const c of result.mergeCommands) lines.push(`cmd: ${c}`);
        }
        if (Array.isArray(result.merged)) {
          for (const b of result.merged) lines.push(`merged: ${b}`);
        }
        if (Array.isArray(result.removed)) {
          for (const r of result.removed) lines.push(`removed: ${r.planId} path=${r.path}`);
        }
        return `${lines.join("\n")}\n`;
      }
      if (Array.isArray(result.waves)) {
        if (Array.isArray(result.plans)) {
          for (const p of result.plans) {
            const wave = p.wave === null || p.wave === undefined ? "-" : p.wave;
            const wt = p.worktree ? ` worktree=${p.worktree}` : "";
            lines.push(`plan: ${p.id} ${p.status} wave=${wave}${wt}`);
          }
        }
        lines.push(`waves: ${result.waves.length}`);
        if (result.run?.corrupt) {
          lines.push("run: corrupt");
        } else if (result.run) {
          lines.push(`run: ${result.run.planId} (${result.run.status})`);
        } else if (Array.isArray(result.runs) && result.runs.length > 0) {
          lines.push(`runs: ${result.runs.map((r) => `${r.planId}(${r.status})`).join(", ")}`);
        } else {
          lines.push("run: none");
        }
      } else if (Array.isArray(result.plans)) {
        lines.push(`plans: ${result.plans.length}`);
        for (const w of result.warnings ?? []) lines.push(`warning: ${formatErrorEntry(w)}`);
        for (const p of result.plans) {
          const state = p.closed
            ? "closed"
            : `ok warnings=${Array.isArray(p.warnings) ? p.warnings.length : 0}`;
          lines.push(`plan: ${p.id} ${state}`);
          for (const w of p.warnings ?? []) lines.push(`warning: ${formatErrorEntry(w)}`);
        }
      }
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "try": {
      const notes = [result.timedOut && "timed out (a script that started a server must end itself)", result.repoChanged && "the real repo changed while it ran"].filter(Boolean);
      const cut = result.truncated ? "(only the end of the output)\n" : "";
      return `${cut}${result.output}${result.output && !result.output.endsWith("\n") ? "\n" : ""}${[`exit: ${result.exit}`, ...notes].join(", ")}\n`;
    }
    case "verify": {
      const lines = [];
      if (result.mode !== undefined) lines.push(`mode: ${result.mode}`);
      if (result.pass !== undefined) lines.push(`pass: ${result.pass}`);
      if (result.exit !== undefined) lines.push(`exit: ${result.exit}`);
      if (result.log !== undefined) lines.push(`log: ${result.log}`);
      lines.push(...verifyDetails(result, changedPaths));
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "update": {
      const lines = result.installs.map((u) => {
        const where = `${u.dest}${u.harnesses ? ` [${u.harnesses.join(", ")}]` : ""}`;
        if (u.from !== u.to) return `${u.target}: ${u.from} -> ${u.to} ${where}`;
        if (u.to !== result.latest) return `${u.target}: ${u.to} (newer than npm) ${where}`;
        return `${u.target}: Already the latest version (${u.to}). Reinstalled to make sure hooks and skills are complete. ${where}`;
      });
      if (result.warnings.length > 0) lines.push(...warningLines(result.warnings));
      if (result.installs.some((u) => u.to === result.latest)) lines.push("Restart open agent sessions, so they load the new hooks and skills.");
      return `${lines.join("\n")}\n`;
    }
    default:
      return `${JSON.stringify(result)}\n`;
  }
}

function sanitizeLine(s) {
  return clean(s);
}

function formatErrorEntry(err) {
  if (!err || typeof err !== "object") {
    return sanitizeLine(err);
  }
  switch (err.kind) {
    case "schema":
      return sanitizeLine(`schema ${err.file ?? ""} ${err.path ?? ""}: ${err.message ?? ""}`.trim());
    case "missing":
      return sanitizeLine(`missing ${err.file ?? ""}`.trim());
    case "plan-id":
      return sanitizeLine(
        err.expected !== undefined
          ? `plan-id ${err.id ?? ""} (expected ${err.expected})`
          : `plan-id ${err.id ?? ""}`
      );
    case "duplicate":
      return sanitizeLine(`duplicate ${err.of ?? ""} ${err.id ?? ""}`.trim());
    case "unknown-dep":
      return sanitizeLine(`unknown-dep ${err.from ?? ""} -> ${err.dep ?? ""}`);
    case "unknown-ac":
      return sanitizeLine(`unknown-ac ${err.task ?? ""} -> ${err.ac ?? ""}`);
    case "cycle":
      return sanitizeLine(`cycle ${Array.isArray(err.ids) ? err.ids.join(" -> ") : ""}`);
    case "overlap": {
      const fmtSide = (s) =>
        s?.plan ? `${s.plan}:${s.task ?? ""}(${s.glob ?? ""})` : `${s?.task ?? ""}(${s?.glob ?? ""})`;
      const grp = err.group ? `[${err.group}] ` : "";
      return sanitizeLine(`overlap ${grp}${fmtSide(err.a)} <-> ${fmtSide(err.b)}`);
    }
    case "test-glob":
      return sanitizeLine(`test-glob ${err.task ?? ""} ${err.glob ?? ""} (matches ${err.testGlob ?? ""})`);
    case "contract":
      return sanitizeLine(`contract ${err.path ?? ""}: ${err.message ?? ""}`);
    case "glob-too-long":
      return sanitizeLine(`glob-too-long ${err.task ?? ""} ${err.glob ?? ""}`);
    case "open-questions":
      return sanitizeLine(`open-questions: ${err.message ?? ""}`);
    default: {
      if (err.kind) {
        const fields = Object.entries(err)
          .filter(([k]) => k !== "kind")
          .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
          .join(" ");
        return sanitizeLine(fields ? `${err.kind} ${fields}` : err.kind);
      }
      if (err.path !== undefined && err.message !== undefined) {
        return sanitizeLine(`${err.path}: ${err.message}`);
      }
      return sanitizeLine(JSON.stringify(err));
    }
  }
}

function formatHumanFailure(subcmd, rest, result) {
  if (subcmd === "auto" && !result.code) return autoLines(result); // a limit or a signal, no refusal
  const lines = [formatRefusal(result)];
  const message = clean(result.message);
  // These refusals print their reason from the details below.
  const hasReason =
    result.code === "E_SPEC_HALTED" || (["finish", "auto"].includes(subcmd) && result.code === "E_UNATTENDED_BLOCKED");
  if (message && message !== result.code && !clean(lines[0]).includes(message) && !hasReason) lines.push(`reason: ${message}`);
  if (subcmd === "update" && result.details?.path) lines.push(`the run is in ${result.details.path}`);
  if (["E_AMEND_NEEDS_HUMAN", "E_BASELINE_CHANGED"].includes(result.code) && Array.isArray(result.details?.changes)) {
    lines.push(...result.details.changes.map((c) => `change: ${sanitizeLine(c)}`));
  }
  if (result.code === "E_AMEND_NEEDS_HUMAN" && Array.isArray(result.details?.forbidden)) {
    lines.push(...result.details.forbidden.map((c) => `forbidden: ${sanitizeLine(c)}`));
  }
  if (result.code === "E_SPEC_HALTED") lines.push(`reason: ${sanitizeLine(result.details?.reason)}`);
  if (result.code === "E_PLAN_PARKED") lines.push(`branch: ${result.details?.branch ?? "none"}`);
  if (["finish", "auto"].includes(subcmd) && result.code === "E_UNATTENDED_BLOCKED") lines.push(`reason: ${result.details.reason}`);
  if (["finish", "auto"].includes(subcmd) && result.code === "E_TASKS_OPEN") lines.push(`open: ${result.details.open.join(", ")}`);
  const showErrors =
    ["start", "auto", "init"].includes(subcmd) ||
    (subcmd === "plan" && rest[0] === "check") ||
    (subcmd === "spec" && (rest[0] === "check" || rest[0] === "approve"));
  if (showErrors && result?.details && typeof result.details === "object") {
    if (Array.isArray(result.details.errors)) {
      for (const err of result.details.errors) {
        lines.push(formatErrorEntry(err));
      }
    }
    if (subcmd === "spec" && rest[0] === "check" && Array.isArray(result.details.plans)) {
      for (const p of result.details.plans) {
        if (!p || !Array.isArray(p.errors)) continue;
        for (const err of p.errors) {
          lines.push(`${sanitizeLine(p.id)}: ${formatErrorEntry(err)}`);
        }
      }
    }
  }
  if (subcmd === "init" && result.code === "E_HUMAN_REQUIRED") lines.push(...proposalLines(result.details));
  lines.push(...refusedLines(result));
  return `${lines.map(clean).join("\n")}\n`; // here, so no line above can forget it
}

/** Without the command that `try` runs, which may have a `--json` of its own. */
const ownArgs = (argv) => (argv[0] === "try" && argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv);

async function main(argv = process.argv.slice(2)) {
  const subcmd = argv[0];
  const rest = argv.slice(1);
  const wantsJson = ownArgs(argv).includes("--json");

  if (subcmd === "-h" || subcmd === "--help" || subcmd === "help") {
    if (wantsJson) {
      process.stdout.write(
        `${JSON.stringify({
          ok: true,
          usage: "d3n-swarm <command> [options]",
          commands: Object.keys(COMMANDS)
        })}\n`
      );
    } else {
      process.stdout.write(formatCliHelp());
    }
    process.exitCode = 0;
    return;
  }

  if (subcmd === "-v" || subcmd === "--version") {
    const version = readBundleVersion();
    if (wantsJson) {
      process.stdout.write(`${JSON.stringify({ ok: true, name: "agent-swarm", version })}\n`);
    } else {
      process.stdout.write(`${version}\n`);
      const update = await checkForUpdate({ currentVersion: version });
      if (update) {
        process.stderr.write(`\n${formatUpdateNotice(update)}\n`);
      }
    }
    process.exitCode = 0;
    return;
  }

  if (!subcmd || !Object.hasOwn(COMMANDS, subcmd)) {
    const err = new SwarmError(
      "E_USAGE",
      { command: subcmd ?? null },
      subcmd
        ? `Unknown command "${subcmd}". Expected: start|status|close|resume|pause|takeover|abort|task|review|plan|spec|halt|escalate|park|settle|finish|auto|verify|try|update|init`
        : "Missing command. Expected: start|status|close|resume|pause|takeover|abort|task|review|plan|spec|halt|escalate|park|settle|finish|auto|verify|try|update|init"
    );
    const res = envelope(err);
    if (wantsJson) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    } else {
      process.stderr.write(formatHumanFailure(subcmd, rest, res));
    }
    process.exitCode = exitFor(err.code);
    return;
  }

  const ctx = {
    cwd: process.cwd(),
    env: process.env,
    io: createDefaultIo(),
    now: () => new Date(),
    bundleRoot: BUNDLE_ROOT,
    fs
  };

  const { exitCode, result, changedPaths } = await COMMANDS[subcmd](rest, ctx);

  if (wantsJson) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else if (!result.ok) {
    process.stderr.write(formatHumanFailure(subcmd, rest, result));
  } else {
    process.stdout.write(await formatHumanSuccess(subcmd, rest, result, changedPaths));
  }

  process.exitCode = exitCode;
}

try {
  await main();
} catch (err) {
  if (ownArgs(process.argv.slice(2)).includes("--json")) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        code: "E_INTERNAL",
        rule: null,
        message: err?.message ?? String(err),
        details: {}
      })}\n`
    );
  } else {
    process.stderr.write(`${err?.message ?? String(err)}\n`);
  }
  process.exitCode = 1;
}
