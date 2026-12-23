#!/usr/bin/env node
// Compares saved design reviews with the answer key. Costs no quota, so it can run again after a change to answers.mjs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFindings } from "../review/score.mjs";
import { answers } from "./answers.mjs";
import { invalidReason, readRun } from "./run.mjs";

const costOf = (run) => (typeof run.result?.total_cost_usd === "number" ? run.result.total_cost_usd : null);

export function scoreRun(run, keys = answers) {
  const key = keys[run.caseId];
  const reply = run.result?.result ?? "";
  const findings = parseFindings(reply);
  // parseFindings drops other list styles silently, so count what looks like a finding.
  const after = /^Findings:[\s\S]*/m.exec(reply)?.[0] ?? "";
  const dropped = (after.match(/^[ \t]*(?:[-*]|\d+[.)])[ \t]+[*_[ \t]*(?:Critical|Important|Minor)\b/gim)?.length ?? 0) - findings.length;
  const invalid = invalidReason(run);
  const blocking = findings.filter((f) => f.severity !== "Minor");
  const matches = (f) => key.about.test(f.text);
  let outcome;
  let other;
  if (key.seeded === null) {
    outcome = blocking.some((f) => f.severity === "Critical") ? "false alarm" : "clean";
    other = blocking;
  } else {
    // A Minor finding would not stop the approval.
    outcome = blocking.some(matches) ? "found" : findings.some(matches) ? "minor only" : "missed";
    other = blocking.filter((f) => !matches(f));
  }
  return {
    caseId: run.caseId, mode: run.mode, n: run.n, model: run.model, kind: key.kind, seeded: key.seeded !== null, summary: key.summary,
    outcome: invalid ? "invalid" : outcome, invalid, findings, other, cost: costOf(run), ...(dropped > 0 && { unreadable: dropped })
  };
}

/** `repeated` holds the costs of the invalid runs that were run again: spent, but not scored. `unknown` names files without a readable cost. */
export function report(rows, repeated = [], unknown = []) {
  const sum = (costs) => costs.reduce((a, b) => a + (b ?? 0), 0);
  const lines = ["| Case | Kind | Seeded | Mode | Run | Model | Result | Other blocking | Cost |", "|---|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    lines.push(`| ${r.caseId} | ${r.kind} | ${r.seeded ? "yes" : "no"} | ${r.mode} | ${r.n} | ${r.model} | ${r.outcome} | ${r.other.length} | ${r.cost === null ? "unknown" : `$${r.cost.toFixed(2)}`} |`);
  }
  lines.push("", "| Mode | Seeded found | Minor only | Clean flagged | Critical on clean | Invalid | Cost |", "|---|---|---|---|---|---|---|");
  for (const mode of [...new Set(rows.map((r) => r.mode))]) {
    const all = rows.filter((r) => r.mode === mode);
    const valid = all.filter((r) => !r.invalid);
    const count = (outcome) => valid.filter((r) => r.outcome === outcome).length;
    const seeded = valid.filter((r) => r.seeded).length;
    const critical = valid.filter((r) => !r.seeded).flatMap((r) => r.findings).filter((f) => f.severity === "Critical").length;
    lines.push(`| ${mode} | ${count("found")}/${seeded} | ${count("minor only")} | ${count("false alarm")}/${valid.length - seeded} | ${critical} | ${all.length - valid.length} | $${sum(all.map((r) => r.cost)).toFixed(2)} |`);
  }
  lines.push("", `Total cost: $${sum([...rows.map((r) => r.cost), ...repeated]).toFixed(2)}, with ${repeated.length} repeated invalid runs ($${sum(repeated).toFixed(2)})`);
  if (unknown.length > 0) lines.push("", "The total is incomplete. These files are unreadable or report no cost, so their cost is unknown:", "", ...unknown.map((f) => `- ${f}`));
  lines.push("", "## Check by hand", "", "The match uses patterns, so read each finding before trusting the table. \"Other blocking\" may be a false alarm or a real defect nobody planned.");
  for (const r of rows) {
    lines.push("", `### ${r.caseId} ${r.mode} ${r.n} ${r.model}: ${r.invalid ? `invalid, ${r.invalid}` : r.outcome}`, "", `Key: ${r.summary}`, "");
    lines.push(...(r.findings.length > 0 ? r.findings.map((f) => `- [${f.severity}] ${f.text}`) : ["- no findings"]));
    if (r.unreadable) lines.push("", `${r.unreadable} finding(s) could not be read; read the reply by hand`);
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node benchmarks/design/score.mjs <results dir>");
    process.exit(2);
  }
  const unknown = [];
  const load = (pattern) => fs.readdirSync(dir).filter((f) => pattern.test(f)).sort().flatMap((f) => {
    const run = readRun(path.join(dir, f));
    if (!run || costOf(run) === null) unknown.push(f);
    return run ? [run] : [];
  });
  const rows = load(/^case-\d+\.[a-z]+\.\d+\.json$/).map((run) => scoreRun(run));
  const repeated = load(/^case-\d+\.[a-z]+\.\d+\.invalid-\d+\.json$/).map(costOf);
  process.stdout.write(report(rows, repeated, unknown));
}
