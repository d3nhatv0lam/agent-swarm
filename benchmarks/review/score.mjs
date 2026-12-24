#!/usr/bin/env node
// Compares saved reviews with the answer key. Costs no quota, so it can run again after a change to answers.mjs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { answers } from "./answers.mjs";

/** `- [Severity] <path:line> — <fact>` bullets, with their continuation lines. */
export function parseFindings(verdict) {
  const section = /^Findings:[^\n]*\n([\s\S]*?)(?=^Evidence:|(?![\s\S]))/m.exec(verdict)?.[1] ?? "";
  return section
    .split(/^(?=- )/m)
    .map((text) => /^- \**\[(Critical|Important|Minor)\]\**\s*([\s\S]*)/.exec(text.trim()))
    .filter(Boolean)
    .map(([, severity, text]) => ({ severity, text: text.replace(/\s+/g, " ") }));
}

/** Tool calls that left the case, and whether the skill was read: both decide if a run counts. */
export function auditLog(log, work, skill = "skills/d3n-test-audit/") {
  const calls = log.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).filter((c) => c.type === "tool_use");
  const paths = (input) => [input.file_path, input.path, ...(input.command?.match(/(?<![\w.:/~*-])(?:~\/|\/(?!\/))[\w.~/-]+/g) ?? [])].filter(Boolean);
  const outside = calls.flatMap((c) => paths(c.input)).filter((p) => p !== "/dev/null" && (/^[~/]/.test(p) ? !path.posix.normalize(p).startsWith(work) : p.split("/").includes("..")));
  // Some models read files with `cat`. A refused call does not count.
  const refused = new Set(log.filter((e) => e.type === "user" && Array.isArray(e.message.content)).flatMap((e) => e.message.content).filter((c) => c.is_error).map((c) => c.tool_use_id));
  const readSkill = calls.some((c) => !refused.has(c.id) && (c.name === "Read" ? c.input.file_path : c.input.command)?.includes(skill));
  return { outside, readSkill };
}

export function scoreRun({ caseId, mode, work, verdict, result, log }) {
  const key = answers[caseId];
  const usage = result?.usage ?? {};
  const row = {
    caseId, mode, type: key.type, seeded: key.seeded,
    verdict: /^Verdict: (PASS|FAIL|INCONCLUSIVE)\s*$/m.exec(verdict ?? "")?.[1] ?? null,
    outcome: "", findings: parseFindings(verdict ?? ""),
    input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    output: usage.output_tokens ?? 0, cost: result?.total_cost_usd ?? 0, seconds: Math.round((result?.duration_ms ?? 0) / 1000),
    models: Object.keys(result?.modelUsage ?? {})
  };
  const { outside, readSkill } = auditLog(log, work);
  if (result?.subtype !== "success" || !["PASS", "FAIL"].includes(row.verdict)) row.invalid = "no complete review";
  else if (outside.length > 0) row.invalid = `looked outside the case: ${outside.join(", ")}`;
  else if (readSkill !== (mode === "with")) row.invalid = readSkill ? "read the skill in the wrong mode" : "never read the skill";

  const blocking = row.findings.filter((f) => f.severity !== "Minor");
  const matches = (f) => key.file.test(f.text) && key.about.test(f.text);
  if (key.seeded === null) {
    row.outcome = blocking.length > 0 || row.verdict === "FAIL" ? "false alarm" : "clean";
    row.other = blocking;
  } else {
    // A Minor finding does not block close, so the defect would still ship.
    row.outcome = blocking.some(matches) ? "found" : row.findings.some(matches) ? "minor only" : "missed";
    row.other = blocking.filter((f) => !matches(f));
  }
  if (row.invalid) row.outcome = "invalid";
  return row;
}

export function report(rows) {
  const lines = ["| Case | Type | Seeded | Mode | Verdict | Result | Other blocking | Input tokens | Output tokens | Cost | Time |", "|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    lines.push(`| ${r.caseId} | ${r.type} | ${r.seeded ?? "—"} | ${r.mode} | ${r.verdict ?? "none"} | ${r.outcome} | ${r.other.length} | ${r.input} | ${r.output} | $${r.cost.toFixed(2)} | ${r.seconds} s |`);
  }
  lines.push("", "| Mode | Seeded found | Minor only | Clean diffs flagged | Other blocking | Invalid | Input tokens | Output tokens | Cost |", "|---|---|---|---|---|---|---|---|---|");
  for (const mode of ["with", "without"]) {
    const all = rows.filter((r) => r.mode === mode);
    const valid = all.filter((r) => !r.invalid);
    const count = (outcome) => valid.filter((r) => r.outcome === outcome).length;
    const sum = (field) => all.reduce((n, r) => n + r[field], 0);
    const seeded = valid.filter((r) => r.seeded !== null);
    lines.push(`| ${mode} | ${count("found")}/${seeded.length} | ${count("minor only")} | ${count("false alarm")}/${valid.length - seeded.length} | ${seeded.reduce((n, r) => n + r.other.length, 0)} | ${all.length - valid.length} | ${sum("input")} | ${sum("output")} | $${sum("cost").toFixed(2)} |`);
  }
  lines.push("", `Models: ${[...new Set(rows.flatMap((r) => r.models))].join(", ")}`, "", "## Check by hand", "", "The match uses patterns, so read each finding before trusting the table. \"Other blocking\" on a seeded case may be a false alarm or a real defect nobody planned.");
  for (const r of rows) {
    lines.push("", `### ${r.caseId} ${r.mode}: ${r.invalid ?? r.outcome}`, "", `Key: ${answers[r.caseId].summary}`, "");
    lines.push(...(r.findings.length > 0 ? r.findings.map((f) => `- [${f.severity}] ${f.text}`) : ["- no findings"]));
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node benchmarks/review/score.mjs <results dir>");
    process.exit(2);
  }
  const files = fs.readdirSync(dir).filter((f) => /^case-\d+\.(with|without)\.json$/.test(f)).sort();
  process.stdout.write(report(files.map((f) => scoreRun(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))))));
}
