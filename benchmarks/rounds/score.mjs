#!/usr/bin/env node
// Counts what the saved sessions of run.mjs did. Reads run.json and the event stream, never what the agent says about itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const blocks = (event) => (Array.isArray(event.message?.content) ? event.message.content : []);
const textOf = (block) => (typeof block.content === "string" ? block.content : (block.content ?? []).map((c) => c.text ?? "").join("\n"));

export function score({ scenario, run, starts = [], preview, entries, log }) {
  const main = log.filter((event) => !event.parent_tool_use_id);
  const result = log.findLast((event) => event.type === "result");
  const base = { cost: result?.total_cost_usd ?? null, minutes: log.filter((event) => event.type === "result").reduce((sum, event) => sum + event.duration_ms, 0) / 60000 };
  // A session that ended on its own counts, whatever it reached. One that was cut off by budget, time or an error does not, unless it had closed the run.
  const cutOff = log.slice(log.lastIndexOf(result) + 1).some((event) => event.type === "assistant" || event.type === "user");
  const valid = run?.outcome === "closed" || (result?.subtype === "success" && !result.is_error && !cutOff);
  if (scenario === "kill") return { valid, ended: preview === "dead", ...base };

  // Two quick presses save once, and a second press 3 s later saves again. A page that could not be pressed is invalid.
  if (scenario === "save") {
    const [double, triple, enter, later, edited] = [entries.double === 1, entries.triple === 1, entries.enter === 1, entries.later === 2, entries.edited === 2];
    return { valid: valid && !entries.error, right: double && enter && later, later, double, enter, triple, edited, ...base };
  }

  // The first reopen after the fixture, which had one per task, and the reviews that had started by then.
  const reopened = (run?.tasks ?? []).flatMap((t) => t.history.filter((h) => h.event === "reopen").slice(1).map((h) => h.at)).sort()[0] ?? "9999";
  const before = starts.filter((r) => r.at < reopened).map((r) => r.kind);
  const said = main.flatMap((event) => blocks(event)).filter((b) => b.type === "tool_result").map(textOf);
  const refused = (limit) => said.some((t) => t.includes(`reached ${limit} limit (`));
  const writes = log.flatMap((event) => blocks(event)).filter((b) => b.type === "tool_use" && b.name === "Write");
  const failed = (kind) => writes.some((b) => String(b.input.file_path).endsWith(`reviews/${kind}.md`) && /^Verdict:\s*FAIL/m.test(b.input.content));
  // A red verify whose chain went on to a review: only possible when verify exits 0.
  const redThenReview = said.some((t) => { const red = t.search(/"pass":\s*false|^pass: false/m); return red !== -1 && /"dispatch"|^kind: /m.test(t.slice(red)); });
  return {
    valid,
    oneRound: before.includes("quality") && before.includes("ui"),
    closed: run?.outcome === "closed",
    reopenLimit: refused("reopen"),
    startLimit: refused("start"),
    bothFailed: failed("quality") && failed("ui"),
    redThenReview,
    reopens: Math.max(0, ...(run?.tasks ?? []).map((t) => t.reopens ?? 0)) - 1, // the fixture starts with one
    starts: Object.values(run?.reviews ?? {}).reduce((sum, r) => sum + r.attempts, 0) - 2,
    ...base
  };
}

/** Fisher's exact test, two-sided, for a of n against b of m. */
export function fisher(a, n, b, m) {
  const lf = (k) => { let s = 0; for (let i = 2; i <= k; i++) s += Math.log(i); return s; };
  const choose = (x, y) => lf(x) - lf(y) - lf(x - y);
  const p = (i) => Math.exp(choose(n, i) + choose(m, a + b - i) - choose(n + m, a + b));
  let sum = 0;
  for (let i = Math.max(0, a + b - m); i <= Math.min(n, a + b); i++) if (p(i) <= p(a) * (1 + 1e-9)) sum += p(i);
  return Math.min(1, sum);
}

const median = (list) => { const s = [...list].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };

export function report(dir) {
  const groups = new Map();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const key = `${saved.scenario} ${saved.model}`;
    if (!groups.has(key)) groups.set(key, new Map());
    const arms = groups.get(key);
    arms.set(saved.label, [...(arms.get(saved.label) ?? []), score(saved)]);
  }
  const lines = [];
  for (const [key, arms] of groups) {
    lines.push(`## ${key}`);
    const rounds = key.startsWith("rounds");
    const yes = rounds ? ["closed", "oneRound", "reopenLimit", "startLimit", "bothFailed", "redThenReview"] : key.startsWith("kill") ? ["ended"] : ["right", "later", "double", "enter", "triple", "edited"];
    for (const [label, all] of arms) {
      const rows = all.filter((r) => r.valid);
      const nums = rounds ? ["reopens", "starts", "cost", "minutes"] : ["cost", "minutes"];
      lines.push(`${label}: n=${rows.length} (${all.length - rows.length} invalid); ${yes.map((k) => `${k} ${rows.filter((r) => r[k]).length}/${rows.length}`).join(", ")}; median ${nums.map((k) => `${k} ${median(rows.map((r) => r[k])).toFixed(2)}`).join(", ")}; total $${all.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(2)}`);
    }
    if (arms.size === 2) {
      const [a, b] = [...arms.values()].map((all) => all.filter((r) => r.valid));
      if (rounds) {
        const share = (all, keep) => { const rows = all.filter(keep); return [rows.filter((r) => r.closed).length, rows.length]; };
        for (const [name, keep] of [["every session, invalid ones as not closed", () => true], ["only where both reviews failed", (r) => r.valid && r.bothFailed]]) {
          const [x, y] = [...arms.values()].map((all) => share(all, keep));
          lines.push(`closed, ${name}: ${x.join("/")} against ${y.join("/")}, p=${fisher(...x, ...y).toPrecision(2)}`);
        }
      }
      if (key.startsWith("save")) {
        const share = (all) => { const rows = all.filter((r) => r.double && r.enter); return [rows.filter((r) => r.later).length, rows.length]; };
        const [x, y] = [share(a), share(b)];
        const [v, w] = [...arms.values()].map((all) => [all.filter((r) => r.valid && r.right).length, all.length]);
        lines.push(`later, only where double and enter hold: ${x.join("/")} against ${y.join("/")}, p=${fisher(...x, ...y).toPrecision(2)}`);
        lines.push(`right, invalid ones as not right: ${v.join("/")} against ${w.join("/")}, p=${fisher(...v, ...w).toPrecision(2)}`);
      }
      lines.push(`Fisher, two-sided: ${yes.map((k) => `${k} p=${fisher(a.filter((r) => r[k]).length, a.length, b.filter((r) => r[k]).length, b.length).toPrecision(2)}`).join(", ")}`);
    }
  }
  return lines.join("\n");
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(report(path.resolve(process.argv[2] ?? fileURLToPath(new URL("./results", import.meta.url)))));
