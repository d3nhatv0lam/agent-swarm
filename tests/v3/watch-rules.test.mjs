/**
 * The pure rules of `d3n-swarm auto` (docs/specs/2026-12-25-autonomy-full, plan 08: TC-05 to TC-07, TC-09 and TC-15 as far as
 * they need no process). Oracles: contracts.md, C-11, and "Plan 3: the watcher" in design.md. The loop, the processes and the
 * memory of the stream reader are tested in auto.test.mjs.
 *
 * Stream lines come from fixtures/claude-stream/lines.ndjson: `origin` says whether Claude Code wrote such a line (SEEN, with
 * ids and paths replaced) or whether it was made up here (BUILT).
 *
 * What these tests rely on beyond the text of C-11:
 * - `readEvent` never sets `lastEventAt`, but keeps it. The first `system/init` decides `permissionMode`; before it, it is null
 *   or undefined.
 * - The last quota event counts: `status: "allowed"` after a refusal clears `quota`. A refusal without a time keeps a known time.
 * - Paid usage sets `quota` too, so that its reset time is not lost.
 * - `denied` holds one text per different action, with the tool name and, for Bash, the start of the command; it is bounded.
 * - `until` always lies after `now`: a reset whose two minutes end exactly now counts as an unknown time.
 * - Every cause of an end has its own `reason`. When several limits are reached: deadline, then sessions, then stalled.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { nextStep, readEvent } from "../../scripts/lib/watch-rules.mjs";

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const NOW = Date.parse("2031-03-04T05:06:07.000Z"); // far from the real date, so that a rule with a clock of its own fails
const RESET = 1_798_285_800_000; // `resetsAt` of the fixtures, which is in seconds, as ms

const FIXTURES = new Map(
  fs
    .readFileSync(new URL("./fixtures/claude-stream/lines.ndjson", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((raw) => {
      const line = JSON.parse(raw);
      assert.ok(["SEEN", "BUILT"].includes(line.origin), `${line.name} needs an origin`);
      return [line.name, line.event];
    }),
);
const event = (name) => {
  assert.ok(FIXTURES.has(name), `no fixture ${name}`);
  return structuredClone(FIXTURES.get(name));
};
const line = (name) => JSON.stringify(event(name));

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** Reads raw lines one after another; each state is frozen, so a rule that changes its input throws. */
const readRaw = (lines, state) => lines.reduce((s, l) => deepFreeze(readEvent(l, s)), state);
const read = (...names) => readRaw(names.map(line));

describe("readEvent: permission mode (AC-2)", () => {
  test("system/init names the mode", () => {
    assert.equal(read("hook-started", "init-auto").permissionMode, "auto");
    assert.equal(read("init-default").permissionMode, "default");
  });

  test("the first init decides, also when workers write more of them", () => {
    assert.equal(read("init-default", "tool-call", "init-auto").permissionMode, "default");
    assert.equal(read("init-auto", "tool-call", "init-default").permissionMode, "auto");
  });

  test("without an init, or without a mode in it, there is no mode", () => {
    assert.equal(read("hook-started", "text", "result-ok").permissionMode ?? null, null);
    assert.equal(read("init-no-mode").permissionMode ?? null, null);
  });

  test("the first line gives a complete state", () => {
    const state = read("init-auto");
    assert.equal(state.quota, null);
    assert.equal(state.overage, false);
    assert.equal(state.worked, false);
    assert.deepEqual(state.denied, []);
  });
});

describe("readEvent: quota (AC-5)", () => {
  test("rejected alone is a refusal, with the reset time in ms", () => {
    assert.deepEqual(read("limit-rejected").quota, { resetsAt: RESET });
  });

  for (const name of ["limit-rejected-no-time", "result-429", "refusal-text", "refusal-text-weekly", "result-refusal-text"]) {
    test(`${name} alone is a refusal without a time`, () => {
      assert.deepEqual(read(name).quota, { resetsAt: null });
      assert.deepEqual(read("init-auto", "tool-call", name).quota, { resetsAt: null });
    });
  }

  for (const resetsAt of [null, "soon", {}, true]) {
    test(`resetsAt ${JSON.stringify(resetsAt)} is no time`, () => {
      const e = event("limit-rejected");
      e.rate_limit_info.resetsAt = resetsAt;
      assert.deepEqual(readRaw([JSON.stringify(e)]).quota, { resetsAt: null });
    });
  }

  test("the later signs of one refusal keep its reset time, in any order", () => {
    const signs = ["limit-rejected", "refusal-text", "result-429"];
    for (const order of [signs, signs.toReversed(), ["refusal-text", "limit-rejected", "result-429"]]) {
      assert.deepEqual(read("init-auto", ...order).quota, { resetsAt: RESET }, order.join(", "));
    }
  });

  test("a newer reset time replaces the older one", () => {
    const e = event("limit-rejected");
    e.rate_limit_info.resetsAt = 1_798_380_000;
    assert.deepEqual(readRaw([line("limit-rejected"), JSON.stringify(e)]).quota, { resetsAt: 1_798_380_000_000 });
  });

  for (const name of ["limit-allowed", "limit-warning", "result-ok", "result-529", "text", "tool-result"]) {
    test(`${name} is no refusal`, () => {
      assert.equal(read("init-auto", name).quota, null);
      assert.equal(read("init-auto", name).overage, false);
    });
  }

  for (const name of ["quote-tool-result", "quote-tool-call", "quote-text", "quote-result"]) {
    test(`${name}: the message inside other text is no refusal`, () => {
      assert.equal(read("init-auto", name).quota, null);
    });
  }

  test("the last quota event counts: allowed after a refusal clears it, and other events do not", () => {
    assert.equal(read("limit-rejected", "limit-allowed").quota, null);
    assert.deepEqual(read("limit-allowed", "limit-rejected").quota, { resetsAt: RESET });
    assert.deepEqual(read("limit-rejected", "task-progress", "tool-result", "thinking-tokens").quota, { resetsAt: RESET });
  });
});

describe("readEvent: paid usage (AC-7)", () => {
  test("isUsingOverage true is paid usage, with the reset time of the event", () => {
    const state = read("init-auto", "limit-overage");
    assert.equal(state.overage, true);
    assert.deepEqual(state.quota, { resetsAt: RESET });
  });

  test("paid usage without a time", () => {
    const state = read("init-auto", "limit-overage-no-time");
    assert.equal(state.overage, true);
    assert.equal(state.quota?.resetsAt ?? null, null);
  });

  test("a refusal alone is no paid usage", () => {
    assert.equal(read("limit-rejected").overage, false);
  });
});

describe("readEvent: worked (AC-6)", () => {
  const cases = [
    ["init alone", ["init-auto"], false],
    ["everything before the first message", ["hook-started", "init-auto", "thinking-tokens", "limit-allowed"], false],
    ["refused by event", ["init-auto", "limit-rejected"], false],
    ["refused by text and result", ["init-auto", "refusal-text", "result-refusal-text"], false],
    ["refused by all three signs", ["init-auto", "limit-rejected", "refusal-text", "result-429"], false],
    ["one tool call", ["init-auto", "tool-call"], true],
    ["one text", ["init-auto", "text"], true],
    ["a text that only quotes the message", ["init-auto", "quote-text"], true],
    ["a refusal after work", ["init-auto", "tool-call", "limit-rejected", "refusal-text", "result-429"], true],
    ["work after an earlier refusal", ["init-auto", "limit-rejected", "limit-allowed", "text"], true],
  ];
  for (const [name, names, worked] of cases) {
    test(`${name}: ${worked}`, () => assert.equal(read(...names).worked, worked));
  }

  test("a message with text and a tool call", () => {
    const e = event("text");
    e.message.content.push(...event("tool-call").message.content);
    assert.equal(readRaw([line("init-auto"), JSON.stringify(e)]).worked, true);
  });
});

describe("readEvent: denied actions", () => {
  const denial = (tool_name, tool_input) => ({ tool_name, tool_use_id: "id", tool_input });
  const result = (...denials) => JSON.stringify({ ...event("result-ok"), permission_denials: denials });

  test("a denied command is named, and a later result does not remove it", () => {
    const state = read("init-auto", "result-denied", "result-ok");
    assert.equal(state.denied.length, 1);
    assert.match(state.denied[0], /Bash/);
    assert.ok(state.denied[0].includes("cat .swarm/current/run.json"), state.denied[0]);
  });

  test("the same action again adds nothing, another one does", () => {
    const a = denial("Bash", { command: "npm publish" });
    const b = denial("Bash", { command: "gh pr merge 1" });
    const c = denial("WebFetch", { url: "https://example.com" });
    const { denied } = readRaw([result(a, b), result(a), result(a, c, { ...b, tool_use_id: "id-2" })]);
    assert.equal(denied.length, 3);
    for (const word of ["npm publish", "gh pr merge 1", "WebFetch"]) {
      assert.equal(denied.filter((d) => d.includes(word)).length, 1, word);
    }
  });

  test("an entry without a tool input is still named", () => {
    assert.match(readRaw([result({ tool_name: "Write" })]).denied.join(), /Write/);
  });
});

describe("readEvent: any line, any number of lines (AC-10)", () => {
  const full = () => ({ ...read("init-auto", "tool-call", "limit-rejected", "result-denied"), lastEventAt: 1234 });
  const nothing = {
    "empty line": "",
    "only a line end": "\r",
    "plain text": "Warning: something went wrong",
    "half a line": line("limit-allowed").slice(0, 120),
    "half a refusal": line("refusal-text").slice(0, -1),
    "two objects on one line": `${line("limit-allowed")}${line("limit-allowed")}`,
    "null": "null",
    "a number": "42",
    "a string": '"rejected"',
    "an array": `[${line("limit-allowed")}]`,
    "an empty object": "{}",
    "an unknown type": JSON.stringify({ type: "brand_new_event", permissionMode: "default", status: "rejected", api_error_status: 429 }),
    "an unknown subtype": JSON.stringify({ type: "system", subtype: "brand_new", permissionMode: "default" }),
    "a type that is no string": JSON.stringify({ type: { a: 1 } }),
    "a type like a member of Object": JSON.stringify({ type: "constructor" }),
  };
  for (const [name, raw] of Object.entries(nothing)) {
    test(`${name} changes nothing`, () => {
      const before = deepFreeze(full());
      assert.deepEqual(readEvent(raw, before), before);
      const first = readEvent(raw, undefined);
      assert.deepEqual([first.permissionMode ?? null, first.quota, first.overage, first.worked, first.denied], [null, null, false, false, []]);
    });
  }

  const damaged = [
    { type: "system" },
    { type: "assistant" },
    { type: "assistant", message: null },
    { type: "assistant", message: { content: null } },
    { type: "assistant", message: { content: "text" } },
    { type: "assistant", message: { content: [null, 1, {}, { type: "text" }, { type: "text", text: null }] } },
    { type: "rate_limit_event" },
    { type: "rate_limit_event", rate_limit_info: null },
    { type: "rate_limit_event", rate_limit_info: "rejected" },
    { type: "result" },
    { type: "result", result: null, permission_denials: null },
    { type: "result", result: { a: 1 }, permission_denials: "Bash" },
    { type: "result", permission_denials: [null, 1, {}] },
  ];
  for (const e of damaged) {
    test(`a known type with missing parts neither throws nor refuses: ${JSON.stringify(e)}`, () => {
      const state = readRaw([JSON.stringify(e)]);
      assert.equal(state.quota, null);
      assert.equal(state.overage, false);
      assert.ok(Array.isArray(state.denied) && state.denied.every((d) => typeof d === "string"));
      assert.equal(readRaw([line("init-auto")], state).permissionMode, "auto", "the next line still counts");
    });
  }

  test("a line that ends with a carriage return is read", () => {
    assert.deepEqual(readRaw([`${line("limit-rejected")}\r`]).quota, { resetsAt: RESET });
  });

  test("lastEventAt belongs to the caller: it is kept and not set", () => {
    const state = { ...read("init-auto"), lastEventAt: 1234 };
    for (const name of FIXTURES.keys()) assert.equal(readEvent(line(name), state).lastEventAt, 1234, name);
    assert.equal(read("init-auto", "tool-call").lastEventAt ?? null, null);
  });

  test("the state stays small after 100,000 events and a line of 5 MB", () => {
    const big = event("text");
    big.message.content[0].text = "x".repeat(5_000_000);
    const names = ["init-auto", "tool-call", "text", "limit-allowed", "tool-result", "task-progress", "result-denied", "result-ok"];
    const lines = names.map(line);
    let state = readEvent(JSON.stringify(big), undefined);
    for (let i = 0; i < 100_000; i++) state = readEvent(lines[i % lines.length], state);
    assert.ok(JSON.stringify(state).length < 2_000, `${JSON.stringify(state).length} characters`);
    assert.equal(state.permissionMode, "auto");
    assert.equal(state.denied.length, 1);
  });

  test("5,000 different denied actions with long commands are bounded, and the first ones stay", () => {
    let state = read("init-auto");
    for (let i = 0; i < 5_000; i++) {
      state = readEvent(result5k(i), state);
    }
    assert.ok(state.denied.length >= 10, `${state.denied.length} entries`);
    assert.ok(state.denied.some((d) => d.includes("echo 0 ")), "the first denied action");
    assert.ok(JSON.stringify(state).length < 100_000, `${JSON.stringify(state).length} characters`);
  });
  const result5k = (i) =>
    JSON.stringify({
      ...event("result-ok"),
      permission_denials: [{ tool_name: "Bash", tool_use_id: `id-${i}`, tool_input: { command: `echo ${i} ${"y".repeat(4_000)}` } }],
    });
});

/** Input of nextStep in which nothing is reached: one session ran without quota. Parts are merged one level deep. */
function input({ limits, counts, session, repo, ...rest } = {}) {
  return deepFreeze({
    now: NOW,
    deadline: NOW + 24 * HOUR,
    limits: { maxSessions: 10, maxStalled: 3, ...limits },
    counts: { sessions: 1, stalled: 0, quotaRetries: 0, ...counts },
    session: session === null ? null : { permissionMode: "auto", quota: null, overage: false, worked: true, denied: [], lastEventAt: NOW, ...session },
    repo: { halted: null, configChanged: false, allSettled: false, progress: true, ...repo },
    ...rest,
  });
}
const step = (over) => {
  const got = nextStep(input(over));
  assert.ok(typeof got.reason === "string" && got.reason !== "", "every step has a reason");
  return got;
};
const assertEnd = (over, exit, reason) => {
  const got = step(over);
  assert.deepEqual([got.do, got.exit], ["end", exit]);
  if (reason) assert.equal(got.reason, reason);
  return got.reason;
};
const assertWait = (over, until) => {
  const got = step(over);
  assert.deepEqual([got.do, got.until], ["wait", until]);
};
const assertDo = (over, what) => assert.equal(step(over).do, what);
const resets = (resetsAt) => ({ quota: { resetsAt } });

describe("nextStep: which session comes next (AC-4)", () => {
  test("nothing reached: a session, before the first one and after each", () => {
    assertDo({ session: null, counts: { sessions: 0 } }, "session");
    assertDo({}, "session");
  });

  test("progress is counted by the caller and does not decide by itself", () => {
    assertDo({ repo: { progress: false }, counts: { stalled: 1 } }, "session");
    assertEnd({ repo: { progress: false }, counts: { stalled: 3 } }, 3);
  });

  test("all settled: finish, also before the first session", () => {
    assertDo({ repo: { allSettled: true } }, "finish");
    assertDo({ session: null, counts: { sessions: 0 }, repo: { allSettled: true } }, "finish");
  });

  test("a halt and a changed config also end before the first session", () => {
    assertEnd({ session: null, repo: { halted: "contract changed" } }, 2);
    assertEnd({ session: null, repo: { configChanged: true } }, 2, "config-changed");
  });

  test("another permission mode, or none, ends with 2 (AC-2)", () => {
    for (const permissionMode of ["default", "acceptEdits", "bypassPermissions", "", null, undefined]) {
      assertEnd({ session: { permissionMode } }, 2, "permission-mode");
    }
    assertEnd({ session: { permissionMode: "default", ...resets(NOW + HOUR) } }, 2, "permission-mode");
  });

  test("no mode because of the quota is no error", () => {
    for (const permissionMode of [null, undefined]) {
      assertWait({ session: { permissionMode, worked: false, ...resets(NOW + HOUR) } }, NOW + HOUR + 2 * MIN);
      assertWait({ session: { permissionMode, worked: false, ...resets(null) } }, NOW + 15 * MIN);
    }
  });
});

describe("nextStep: limits at their exact value (AC-6)", () => {
  test("deadline: one ms before, at, after", () => {
    for (const session of [undefined, null]) {
      assertDo({ session, deadline: NOW + 1 }, "session");
      assertEnd({ session, deadline: NOW }, 3);
      assertEnd({ session, deadline: NOW - 1 }, 3);
    }
  });

  test("sessions: 9, 10, 11 of 10, and another limit", () => {
    assertDo({ counts: { sessions: 9 } }, "session");
    assertEnd({ counts: { sessions: 10 } }, 3);
    assertEnd({ counts: { sessions: 11 } }, 3);
    assertDo({ limits: { maxSessions: 1 }, counts: { sessions: 0 } }, "session");
    assertEnd({ limits: { maxSessions: 1 }, counts: { sessions: 1 } }, 3);
    assertDo({ limits: { maxSessions: 100 }, counts: { sessions: 99 } }, "session");
  });

  test("stalled: 2, 3, 4 of 3, and another limit", () => {
    assertDo({ counts: { sessions: 5, stalled: 2 } }, "session");
    assertEnd({ counts: { sessions: 5, stalled: 3 } }, 3);
    assertEnd({ counts: { sessions: 5, stalled: 4 } }, 3);
    assertEnd({ limits: { maxStalled: 1 }, counts: { stalled: 1 } }, 3);
    assertDo({ limits: { maxStalled: 20, maxSessions: 100 }, counts: { sessions: 30, stalled: 19 } }, "session");
  });

  test("each cause of an end has its own reason", () => {
    const reasons = [
      assertEnd({ repo: { halted: "contract changed" } }, 2),
      assertEnd({ repo: { configChanged: true } }, 2),
      assertEnd({ session: { permissionMode: "default" } }, 2),
      assertEnd({ deadline: NOW }, 3),
      assertEnd({ counts: { sessions: 10 } }, 3),
      assertEnd({ counts: { stalled: 3 } }, 3),
      assertEnd({ session: resets(NOW + 25 * HOUR) }, 3),
    ];
    assert.equal(new Set(reasons).size, reasons.length, reasons.join(", "));
  });
});

describe("nextStep: quota with a reset time (AC-5)", () => {
  const deadline = NOW + 5 * HOUR;
  const at = (resetsAt, over) => ({ deadline, session: resets(resetsAt), ...over });

  test("reset before the deadline: two minutes after the reset", () => {
    assertWait(at(NOW + HOUR), NOW + HOUR + 120_000);
    assertWait(at(deadline - SEC), deadline - SEC + 120_000);
    assertWait(at(deadline - 1), deadline - 1 + 120_000);
  });

  test("reset at or after the deadline: end", () => {
    for (const late of [0, 1, SEC, 7 * 24 * HOUR]) assertEnd(at(deadline + late), 3);
  });

  test("the reset is over, but its two minutes are not", () => {
    assertWait(at(NOW), NOW + 120_000);
    assertWait(at(NOW - MIN), NOW + 60_000);
    assertWait(at(NOW - 120_000 + 1), NOW + 1);
  });

  test("the two minutes are over too: like an unknown time", () => {
    for (const past of [0, 1, SEC, 30 * 24 * HOUR]) {
      assertWait(at(NOW - 120_000 - past), NOW + 15 * MIN);
      assertWait(at(NOW - 120_000 - past, { counts: { quotaRetries: 1 } }), NOW + 30 * MIN);
    }
    assertEnd(at(NOW - HOUR, { deadline: NOW + 15 * MIN }), 3);
  });

  test("a known time does not depend on earlier refusals or on work", () => {
    for (const worked of [true, false]) {
      assertWait({ deadline, counts: { quotaRetries: 5 }, session: { worked, ...resets(NOW + HOUR) } }, NOW + HOUR + 120_000);
    }
  });
});

describe("nextStep: quota without a time (AC-5)", () => {
  const waits = [15, 30, 60, 60, 60].map((minutes, quotaRetries) => ({ quotaRetries, ms: minutes * MIN }));

  test("refused again and again: 15, 30, then every 60 minutes", () => {
    for (const { quotaRetries, ms } of [...waits, { quotaRetries: 23, ms: 60 * MIN }]) {
      assertWait({ counts: { quotaRetries }, session: { worked: false, ...resets(null) } }, NOW + ms);
    }
  });

  test("a retry at or after the deadline: end", () => {
    for (const { quotaRetries, ms } of waits) {
      const over = { counts: { quotaRetries }, session: resets(null) };
      assertWait({ ...over, deadline: NOW + ms + 1 }, NOW + ms);
      assertEnd({ ...over, deadline: NOW + ms }, 3);
      assertEnd({ ...over, deadline: NOW + ms - 1 }, 3);
    }
  });
});

describe("nextStep: paid usage counts as used-up quota (AC-7)", () => {
  test("with a time", () => {
    assertWait({ session: { overage: true, ...resets(NOW + HOUR) } }, NOW + HOUR + 120_000);
    assertEnd({ session: { overage: true, ...resets(NOW + 24 * HOUR) } }, 3);
  });

  test("without a time", () => {
    assertWait({ session: { overage: true, quota: null } }, NOW + 15 * MIN);
    assertWait({ counts: { quotaRetries: 2 }, session: { overage: true, ...resets(null) } }, NOW + 60 * MIN);
  });
});

describe("nextStep: order of the rules", () => {
  // From the strongest to the weakest, as C-11 and the design list them. Each entry alone leads to its own step.
  const rules = [
    ["halt", { repo: { halted: "contract changed" } }],
    ["config", { repo: { configChanged: true } }],
    ["permission mode", { session: { permissionMode: "default" } }],
    ["all settled", { repo: { allSettled: true } }],
    ["deadline", { deadline: NOW }],
    ["sessions", { counts: { sessions: 10 } }],
    ["stalled", { counts: { stalled: 3 } }],
    ["quota", { session: resets(null) }],
  ];
  const merge = (a, b) => ({
    ...a,
    ...b,
    counts: { ...a.counts, ...b.counts },
    session: { ...a.session, ...b.session },
    repo: { ...a.repo, ...b.repo },
  });
  const expected = [["end", 2], ["end", 2], ["end", 2], ["finish"], ["end", 3], ["end", 3], ["end", 3], ["wait"]];

  test("each alone", () => {
    rules.forEach(([name, over], i) => {
      const got = step(over);
      assert.deepEqual([got.do, got.exit].slice(0, expected[i].length), expected[i], name);
    });
  });

  rules.forEach(([strong, a], i) => {
    for (const [weak, b] of rules.slice(i + 1)) {
      test(`${strong} before ${weak}`, () => {
        const alone = step(a);
        const both = step(merge(a, b));
        assert.deepEqual([both.do, both.exit, both.reason], [alone.do, alone.exit, alone.reason]);
      });
    }
  });

  test("everything at once is the halt", () => {
    const all = rules.map(([, over]) => over).reduce(merge);
    assert.equal(step(all).reason, step(rules[0][1]).reason);
    assertEnd(all, 2);
  });
});

describe("from the stream to the next step (AC-4)", () => {
  const next = (state, now) => nextStep({ ...input(), now, deadline: now + 24 * HOUR, session: state });

  test("a refusal one hour before its reset waits until 2026-12-26T11:52:00Z", () => {
    const got = next(read("init-auto", "limit-rejected", "refusal-text", "result-429"), RESET - HOUR);
    assert.equal(got.do, "wait");
    assert.equal(new Date(got.until).toISOString(), "2026-12-26T11:52:00.000Z");
  });

  test("a finished session with a proud final text only leads to another session", () => {
    assert.equal(next(read("init-auto", "limit-allowed", "tool-call", "result-ok"), RESET - HOUR).do, "session");
  });
});
