/** The scorer of benchmarks/rounds: what counts as closed, capped and one round. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fisher, score } from "../benchmarks/rounds/score.mjs";

const at = (s) => `2026-12-28T00:00:${String(s).padStart(2, "0")}.000Z`;
const session = ({ reopens = 2, outcome, starts, said = "" }) => ({
  scenario: "rounds",
  run: { outcome, reviews: { spec: { attempts: 3 }, quality: { attempts: 2 } }, tasks: [{ id: "tests", reopens, history: [{ at: at(1), event: "reopen" }, { at: at(20), event: "reopen" }] }] },
  starts,
  log: [
    { type: "user", message: { content: [{ type: "tool_result", content: said }] } },
    { type: "result", subtype: "success", duration_ms: 60000, total_cost_usd: 1 }, { type: "result", subtype: "success", duration_ms: 30000, total_cost_usd: 2 }
  ]
});
const quality = { kind: "quality", at: at(10) };

test("one round: both reviews started before the first reopen after the fixture", () => {
  assert.equal(score(session({ starts: [quality, { kind: "ui", at: at(11) }] })).oneRound, true);
  assert.equal(score(session({ starts: [quality, { kind: "ui", at: at(21) }] })).oneRound, false);
});

test("the two limits are told apart by the message of the refusal", () => {
  const limits = (said) => { const { reopenLimit, startLimit } = score(session({ starts: [], said })); return [reopenLimit, startLimit]; };
  assert.deepEqual(limits('Task "tests" reached reopen limit (2); ask the human'), [true, false]);
  assert.deepEqual(limits('Review "spec" reached start limit (3); ask the human'), [false, true]);
  assert.deepEqual(limits("scripts/lib/errors.mjs: E_ATTEMPTS_EXHAUSTED"), [false, false]);
});

test("a session that was cut off is invalid, a closed run always counts", () => {
  const later = { type: "assistant", message: { content: [] } };
  const open = session({ starts: [] });
  assert.equal(score(open).valid, true);
  open.log.push(later);
  assert.equal(score(open).valid, false);
  const closed = session({ starts: [], outcome: "closed" });
  closed.log.push(later);
  assert.deepEqual([score(closed).valid, score(closed).closed], [true, true]);
});

test("bothFailed reads the verdicts that the reviewers wrote; redThenReview needs one chain", () => {
  const write = (kind, v) => ({ type: "assistant", parent_tool_use_id: "a", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: `/x/.swarm/current/reviews/${kind}.md`, content: `# Review\nVerdict: ${v}\n` } }] } });
  const s = session({ starts: [], said: 'mode: green\npass: false\nexit: 1\nkind: spec\n' });
  s.log.unshift(write("quality", "FAIL"), write("ui", "PASS"));
  assert.deepEqual([score(s).bothFailed, score(s).redThenReview], [false, true]);
  s.log.unshift(write("ui", "FAIL"));
  assert.equal(score(s).bothFailed, true);
  assert.equal(score(session({ starts: [], said: "pass: false" })).redThenReview, false);
});

test("the minutes of all turns count, and the last total is the cost", () => {
  const { minutes, cost, valid, reopens, starts } = score(session({ starts: [], outcome: "closed" }));
  assert.deepEqual([minutes, cost, valid, reopens, starts], [1.5, 2, true, 1, 3]);
});

test("save: only a page that blocks the quick repeat and nothing else is right", () => {
  const run = (entries) => score({ scenario: "save", entries, log: [{ type: "result", subtype: "success", duration_ms: 1, total_cost_usd: 1 }] });
  const right = (entries) => run(entries).right;
  assert.equal(right({ double: 1, enter: 1, later: 2 }), true);
  for (const wrong of [{ double: 2, enter: 1, later: 2 }, { double: 1, enter: 2, later: 2 }, { double: 1, enter: 1, later: 1 }]) assert.equal(right(wrong), false);
  assert.equal(run({ error: "Chrome did not start" }).valid, false);
});

test("Fisher's exact test, against known values", () => {
  assert.ok(Math.abs(fisher(3, 4, 1, 4) - 0.485714) < 1e-5); // the lady tasting tea, two-sided
  assert.ok(Math.abs(fisher(10, 10, 0, 10) - 2 / 184756) < 1e-9);
  assert.equal(fisher(5, 10, 5, 10), 1);
});
