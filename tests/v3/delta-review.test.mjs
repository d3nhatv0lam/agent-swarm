import { describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "../../scripts/lib/errors.mjs";
import { contentFp } from "../../scripts/lib/git.mjs";
import { amend } from "../../scripts/lib/cmd/amend.mjs";
import { start as reviewStart } from "../../scripts/lib/cmd/review.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import { REPO_ROOT, gitRun, loadModels, makeCmdCtx, makeMockIo, makeTempDir, makeTestFirstRepo, runSwarmCli, seedClosable } from "./helpers.mjs";

const IS_WIN = process.platform === "win32";

const PASS = "Verdict: PASS\nEvidence:\n- src/app.js:1\n";
const FAIL = "Verdict: FAIL\nReason: bug\nFindings:\n- [Important] src/app.js:1 — wrong value\nEvidence:\n- src/app.js:1\n";

/** A run with all tasks done and both required reviews started once with an evidenced PASS. */
function setup(t, { maxReviewStarts = 10 } = {}) {
  const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { retries: { maxReviewStarts } } });
  const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  const token = started.json.token;
  seedClosable(repoRoot, token);
  const paths = resolveRun(repoRoot);
  const model = readRun(paths).run.reviews.spec.model;
  const inReviews = (name) => path.join(paths.currentDir, "reviews", name);
  const start = (kind = "spec", ...args) =>
    runSwarmCli(["review", "start", kind, "--model", model, ...args, "--token", token, "--json"], { cwd: repoRoot });
  return {
    repoRoot,
    planRelDir,
    token,
    paths,
    runJson: paths.runFile,
    inReviews,
    start,
    scope: (...args) => {
      const res = start(...args);
      assert.equal(res.status, 0, res.stdout || res.stderr);
      return res.json.scope;
    },
    verdict: (kind, text) => fs.writeFileSync(inReviews(`${kind}.md`), text, "utf8"),
    file: (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(repoRoot, rel)), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, rel), text, "utf8");
    },
    remove: (rel) => fs.rmSync(path.join(repoRoot, rel))
  };
}

const full = (reason) => ({ mode: "full", reason });
const delta = (kind, changed) => ({ mode: "delta", changed, previous: `.swarm/current/reviews/${kind}.prev.md` });

describe("Delta review: scope", () => {
  test("AC-1 / TC-01, TC-03, TC-14: a restart lists what changed since the last review of that kind", (t) => {
    const r = setup(t);
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 10;\n");
    assert.deepEqual(r.scope("spec"), delta("spec", ["src/app.js"]));
    assert.equal(fs.readFileSync(r.inReviews("spec.prev.md"), "utf8"), FAIL);
    assert.equal(fs.readFileSync(r.inReviews("spec.md"), "utf8"), "");

    // Second delta: only changes since the first one, and the first delta's verdict.
    const second = FAIL.replace("wrong value", "still wrong");
    r.verdict("spec", second);
    r.file("src/b.js", "export const b = 1;\n");
    assert.deepEqual(r.scope("spec"), delta("spec", ["src/b.js"]));
    assert.equal(fs.readFileSync(r.inReviews("spec.prev.md"), "utf8"), second);

    // quality passed before both edits; its own snapshot still shows both.
    assert.deepEqual(r.scope("quality"), delta("quality", ["src/app.js", "src/b.js"]));
    assert.equal(fs.readFileSync(r.inReviews("quality.prev.md"), "utf8"), PASS);
  });

  test("AC-1 / TC-02, TC-11: added, deleted and renamed paths are listed as they are, sorted; excluded paths are not", (t) => {
    const r = setup(t);
    r.file("src/old name.js", "export const moved = 1;\n");
    r.file("src/gone.js", "export const gone = 1;\n");
    r.file("src/same.js", "export const same = 1;\n");
    r.scope("spec");
    r.verdict("spec", FAIL);

    fs.renameSync(path.join(r.repoRoot, "src/old name.js"), path.join(r.repoRoot, "src/tệp mới.js"));
    r.remove("src/gone.js");
    r.file("src/__proto__", "x\n");
    r.file("docs/LESSONS.md", "# Lessons\n");
    r.file(path.join(r.planRelDir, "handover.md"), "## Pitfalls & Lessons\n- edited\n");
    assert.deepEqual(
      r.scope("spec"),
      delta("spec", ["src/__proto__", "src/gone.js", "src/old name.js", "src/tệp mới.js"])
    );

    r.verdict("spec", FAIL);
    r.file("src/__proto__", "y\n");
    assert.deepEqual(r.scope("spec"), delta("spec", ["src/__proto__"]));
  });

  test("AC-2, AC-3 / TC-04, TC-12, TC-13: full scope names the first matching reason", (t) => {
    const r = setup(t);
    assert.deepEqual(r.scope("security", "--full"), full("requested"), "--full wins over first");
    assert.deepEqual(r.scope("ui"), full("first"));

    for (const [name, text] of [
      ["cleared", ""],
      ["inconclusive", "Verdict: INCONCLUSIVE\nReason: no browser\n"],
      ["invalid", "Verdict: SKIPPED\n"]
    ]) {
      r.verdict("spec", text);
      r.file("src/app.js", `export const version = "${name}";\n`);
      assert.deepEqual(r.scope("spec"), full("inconclusive"), name);
    }
    for (const bare of ["PASS", "FAIL"]) {
      r.verdict("spec", `Verdict: ${bare}\n`);
      r.file("src/app.js", `export const version = "bare ${bare}";\n`);
      assert.deepEqual(r.scope("spec"), full("no-evidence"), bare);
    }

    assert.deepEqual(r.scope("quality"), delta("quality", ["src/app.js"]));
    assert.ok(fs.existsSync(r.inReviews("quality.prev.md")));
    for (const text of [PASS, FAIL]) {
      r.verdict("quality", text);
      assert.deepEqual(r.scope("quality"), full("no-changes"));
      assert.equal(fs.existsSync(r.inReviews("quality.prev.md")), false, "a full review leaves no old verdict behind");
    }

    r.verdict("quality", FAIL);
    r.file("src/app.js", "export const version = 11;\n");
    assert.deepEqual(r.scope("quality", "--full"), full("requested"));
    r.verdict("quality", FAIL);
    r.file("src/app.js", "export const version = 12;\n");
    assert.deepEqual(r.scope("quality"), delta("quality", ["src/app.js"]), "a full review also stores a snapshot");
  });

  test("AC-2 / TC-05: a snapshot that does not match the recorded review is not used", (t) => {
    const r = setup(t);
    const file = r.inReviews("spec.files.json");
    const { run } = readRun(r.paths);
    const good = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(good), ["contentFp", "files"]);
    assert.equal(good.contentFp, run.reviews.spec.contentFp);
    assert.equal(
      good.files["src/app.js"],
      crypto.createHash("sha256").update(fs.readFileSync(path.join(r.repoRoot, "src/app.js"))).digest("hex")
    );

    const cases = {
      missing: () => fs.rmSync(file),
      "broken JSON": () => fs.writeFileSync(file, "{"),
      null: () => fs.writeFileSync(file, "null"),
      "no files": (s) => fs.writeFileSync(file, JSON.stringify({ contentFp: s.contentFp })),
      "files is null": (s) => fs.writeFileSync(file, JSON.stringify({ ...s, files: null })),
      "files is a list": (s) => fs.writeFileSync(file, JSON.stringify({ ...s, files: ["src/app.js"] })),
      "other contentFp": (s) => fs.writeFileSync(file, JSON.stringify({ ...s, contentFp: `sha256:${"0".repeat(64)}` })),
      "a file entry is gone": (s) => {
        delete s.files["src/app.js"];
        fs.writeFileSync(file, JSON.stringify(s));
      },
      oversized: (s) => fs.writeFileSync(file, JSON.stringify(s) + " ".repeat(MAX_FILE_BYTES)),
      symlink: (s) => {
        const other = path.join(r.paths.currentDir, "scratch", "s.json");
        fs.mkdirSync(path.dirname(other), { recursive: true });
        fs.writeFileSync(other, JSON.stringify(s));
        fs.rmSync(file);
        fs.symlinkSync(other, file);
      }
    };
    // Reuse one start: put run.json, the verdict and the snapshot back before every case.
    const runJson = fs.readFileSync(r.runJson);
    const snapshot = fs.readFileSync(file);
    r.file("src/app.js", "export const version = 20;\n");
    for (const [name, damage] of Object.entries(cases)) {
      fs.writeFileSync(r.runJson, runJson);
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, snapshot);
      r.verdict("spec", FAIL);
      damage(JSON.parse(snapshot));
      assert.deepEqual(r.scope("spec"), full("no-snapshot"), name);
      assert.equal(fs.lstatSync(file).isFile(), true, `${name}: a new snapshot replaces it`);
    }
  });

  test("AC-2 / TC-05: too many files for a snapshot means every review stays full", { skip: IS_WIN && "the names are longer than Windows allows" }, (t) => {
    const r = setup(t);
    r.verdict("spec", FAIL);
    const dir = `src/${"d".repeat(200)}`;
    for (let i = 0; i < 4000; i++) r.file(`${dir}/${i}`, "x");
    assert.equal(r.scope("spec").mode, "delta");
    assert.equal(fs.existsSync(r.inReviews("spec.files.json")), false);
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 30;\n");
    assert.deepEqual(r.scope("spec"), full("no-snapshot"));
  });

  test("AC-2 / TC-06: a start that stopped before run.json was written makes the next one full", (t) => {
    const r = setup(t);
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 40;\n");
    const runJson = fs.readFileSync(r.runJson);
    const stopped = () => {
      r.scope("spec");
      fs.writeFileSync(r.runJson, runJson);
    };
    stopped();
    assert.deepEqual(r.scope("spec"), full("inconclusive"), "stopped after the verdict was cleared");

    fs.writeFileSync(r.runJson, runJson);
    stopped();
    r.verdict("spec", FAIL);
    assert.deepEqual(r.scope("spec"), full("no-snapshot"), "stopped before the verdict was cleared");
  });

  test("AC-5 / TC-06: a start that fails while clearing the old PASS does not bind it to the new code", async (t) => {
    const r = setup(t);
    const before = readRun(r.paths).run.reviews.spec;
    r.file("src/app.js", "export const version = 41;\n");
    const args = ["spec", "--model", before.model, "--token", r.token];
    const writeFileSync = (file, ...rest) => {
      if (file === r.inReviews("spec.md")) throw new Error("disk full");
      return fs.writeFileSync(file, ...rest);
    };
    await assert.rejects(reviewStart(args, { cwd: r.repoRoot, fs: { writeFileSync } }), /disk full/);
    assert.deepEqual(readRun(r.paths).run.reviews.spec, before);
    assert.equal(fs.readFileSync(r.inReviews("spec.md"), "utf8"), PASS);
  });

  test("AC-1: a second start that loses the race keeps the previous verdict of the first", async (t) => {
    const r = setup(t);
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 42;\n");
    const { model } = readRun(r.paths).run.reviews.spec;
    let winner;
    const mkdirSync = (...rest) => {
      // The other start runs in full after this one read run.json and before it writes anything.
      winner ??= r.scope("spec");
      return fs.mkdirSync(...rest);
    };
    const res = await reviewStart(["spec", "--model", model, "--token", r.token], { cwd: r.repoRoot, fs: { mkdirSync } });
    assert.equal(res.result.code, "E_STALE_REV");
    assert.deepEqual(winner, delta("spec", ["src/app.js"]));
    assert.equal(fs.readFileSync(r.inReviews("spec.prev.md"), "utf8"), FAIL);
  });

  test("AC-2 / TC-07: after an amendment the next review is a first review", (t) => {
    const r = setup(t);
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 50;\n");
    fs.appendFileSync(path.join(r.repoRoot, r.planRelDir, "plan.md"), "\nA clarification.\n");
    const amended = runSwarmCli(["plan", "amend", "--reason", "clarify", "--token", r.token, "--json"], { cwd: r.repoRoot });
    assert.equal(amended.status, 0, amended.stdout || amended.stderr);
    assert.deepEqual(r.scope("spec"), full("first"));
  });

  test("only a human resets the review count: an amend by the agent keeps it, also with a new task", async (t) => {
    const r = setup(t, { maxReviewStarts: 2 });
    const planFile = path.join(r.repoRoot, r.planRelDir, "plan.json");
    const cli = (...args) => runSwarmCli([...args, "--token", r.token, "--json"], { cwd: r.repoRoot });
    r.scope("spec");
    assert.equal(r.start("spec").json.code, "E_ATTEMPTS_EXHAUSTED");
    const run = readRun(r.paths).run;
    run.tasks.find((x) => x.id === "t-1").reopens = 2;
    writeRun(r.paths, run, run.rev);
    const reopens = () => readRun(r.paths).run.tasks.find((x) => x.id === "t-1").reopens;

    const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
    plan.tasks.push({ id: "t-extra", role: "docs-agent", globs: ["docs-out/**"], weight: "light", deps: [], acs: ["AC-1"] });
    fs.writeFileSync(planFile, JSON.stringify(plan));
    const amended = cli("plan", "amend", "--reason", "one more task");
    assert.equal(amended.status, 0, amended.stdout || amended.stderr);
    assert.equal(amended.json.human, false);
    const { model } = loadModels(REPO_ROOT).weights.light[0];
    assert.equal(cli("task", "start", "t-extra", "--model", model).status, 0);
    r.file("docs-out/a.md", "# A\n");
    assert.equal(cli("task", "done", "t-extra").status, 0);

    assert.equal(reopens(), 2);
    const refused = r.start("spec");
    assert.equal(refused.json.code, "E_ATTEMPTS_EXHAUSTED", refused.stdout);
    assert.equal(refused.json.details.attempts, 2);
    r.verdict("quality", PASS);
    const closed = cli("close");
    assert.ok(
      closed.json.details.failures.some((f) => f.kind === "quality" && f.reason === "STALE"),
      "a verdict for the old plan does not count"
    );

    // No token and a terminal: the human confirms, also when nothing in the plan is risky.
    const byHuman = (answer) =>
      amend(["--reason", "try again"], makeCmdCtx(r.repoRoot, { io: makeMockIo([answer]) }));
    assert.equal((await byHuman("no")).result.code, "E_AMEND_NEEDS_HUMAN");
    assert.equal(r.start("spec").json.code, "E_ATTEMPTS_EXHAUSTED");
    const confirmed = await byHuman("01-demo");
    assert.equal(confirmed.result.human, true, JSON.stringify(confirmed));
    assert.equal(reopens(), 0);
    const again = r.start("spec");
    assert.equal(again.status, 0, again.stdout);
    assert.equal(again.json.attempts, 1);
    assert.deepEqual(again.json.scope, full("first"));
  });

  test("a human who only resets the counts keeps the reviews, so the next one covers what changed", async (t) => {
    const r = setup(t, { maxReviewStarts: 1 });
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 51;\n");
    assert.equal(r.start("spec").json.code, "E_ATTEMPTS_EXHAUSTED");
    const run = readRun(r.paths).run;
    run.reviews.spec.interrupted = 1;
    writeRun(r.paths, run, run.rev);
    let question = "";
    const mock = makeMockIo(["01-demo"]);
    const io = { ...mock, isTTY: true, readLine: (prompt) => { question += prompt; return mock.readLine(prompt); }, write: (text) => { question += text; } };
    const res = await amend(["--reason", "try again"], makeCmdCtx(r.repoRoot, { io }));
    assert.equal(res.result.human, true, JSON.stringify(res));
    assert.match(question, /It keeps the reviews and resets the review and reopen counts/);
    const { attempts, interrupted } = readRun(r.paths).run.reviews.spec;
    assert.deepEqual([attempts, interrupted], [0, undefined]);
    const again = r.start("spec");
    assert.equal(again.json.attempts, 1, again.stdout);
    assert.deepEqual(again.json.scope, delta("spec", ["src/app.js"]));
  });

  test("a review that was interrupted before the reset counts as the first attempt after it", async (t) => {
    const r = setup(t);
    const configFile = resolveRun(r.repoRoot).configFile;
    const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : { schema: "d3n-swarm/config@1" };
    fs.writeFileSync(configFile, JSON.stringify({ ...config, autonomy: "full" }));
    r.scope("spec"); // empties the verdict
    const run = readRun(r.paths).run;
    run.owner.since = new Date(Date.parse(run.reviews.spec.startedAt) + 1000).toISOString(); // resumed after that start
    writeRun(r.paths, run, run.rev);
    const res = await amend(["--reason", "try again"], makeCmdCtx(r.repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(res.result.human, true, JSON.stringify(res));
    assert.equal(r.start("spec").json.attempts, 1);
    assert.equal(readRun(r.paths).run.reviews.spec.interrupted, undefined);
  });

  test("a human who confirms a changed plan clears the reviews", async (t) => {
    const r = setup(t);
    r.verdict("spec", FAIL);
    fs.appendFileSync(path.join(r.repoRoot, r.planRelDir, "plan.md"), "\nA clarification.\n");
    const res = await amend(["--reason", "clarify"], makeCmdCtx(r.repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(res.result.human, true, JSON.stringify(res));
    assert.deepEqual(readRun(r.paths).run.reviews, {});
  });

  test("without --json, the output still shows the scope, the dispatch and what each warning says", (t) => {
    const r = setup(t);
    const text = (...args) => {
      const res = runSwarmCli(args, { cwd: r.repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      return res.stdout;
    };
    const NAME = IS_WIN ? "src/new line.js" : "src/new\nline.js";
    r.verdict("spec", FAIL);
    r.file(NAME, "export {};\n");
    const { model } = readRun(r.paths).run.reviews.spec;
    const out = text("review", "start", "spec", "--model", model, "--token", r.token);
    assert.deepEqual(JSON.parse(/^scope: (.*)$/m.exec(out)[1]), delta("spec", [NAME]));
    assert.equal(JSON.parse(/^dispatch: (.*)$/m.exec(out)[1]).harness, model.split(":")[0]);

    text("task", "reopen", "t-1", "--token", r.token);
    const started = text("task", "start", "t-1", "--model", readRun(r.paths).run.tasks[1].model, "--token", r.token);
    assert.ok(JSON.parse(/^dispatch: (.*)$/m.exec(started)[1]).harness);

    const plan = JSON.parse(fs.readFileSync(path.join(r.repoRoot, r.planRelDir, "plan.json"), "utf8"));
    plan.acs.push({ id: "AC-9", ears: "THE SYSTEM SHALL warn." });
    r.file(path.join(r.planRelDir, "plan.json"), JSON.stringify(plan));
    assert.match(text("plan", "check", r.planRelDir), /^warnings: 1\nwarning: ac-untested acs=\["AC-9"\]$/m);
  });

  test("AC-5 / TC-09: the start cap and the stale rule still apply", (t) => {
    const r = setup(t, { maxReviewStarts: 3 });
    r.file("src/app.js", "export const version = 60;\n");
    const closed = runSwarmCli(["close", "--token", r.token, "--json"], { cwd: r.repoRoot });
    assert.equal(closed.status, 2);
    assert.deepEqual(
      closed.json.details.failures.filter((f) => f.code === "E_REVIEW_INVALID").map((f) => [f.kind, f.reason]),
      [["spec", "STALE"], ["quality", "STALE"]]
    );

    assert.equal(r.scope("spec").mode, "delta");
    r.verdict("spec", FAIL);
    r.file("src/app.js", "export const version = 61;\n");
    assert.equal(r.scope("spec").mode, "delta");
    r.verdict("spec", FAIL);
    const kept = ["spec.md", "spec.prev.md", "spec.files.json"].map((n) => fs.readFileSync(r.inReviews(n), "utf8"));
    for (const args of [[], ["--full"]]) {
      const res = r.start("spec", ...args);
      assert.equal(res.status, 2);
      assert.equal(res.json.code, "E_ATTEMPTS_EXHAUSTED");
    }
    assert.deepEqual(["spec.md", "spec.prev.md", "spec.files.json"].map((n) => fs.readFileSync(r.inReviews(n), "utf8")), kept);
  });
});

test("AC-5 / TC-08: contentFp of a fixed tree is the value recorded before the snapshot was added", { skip: IS_WIN && "Windows stores the link target with a backslash" }, (t) => {
  const dir = makeTempDir(t);
  gitRun(dir, ["init", "-q"]);
  for (const [rel, text] of [
    ["src/a.js", "a\n"],
    ["src/tệp có dấu.txt", "hai \n"],
    ["10", "1"],
    ["9", "2"],
    ["__proto__", "p"],
    ["skip/x", "x"]
  ]) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  fs.symlinkSync("src/a.js", path.join(dir, "link"));
  assert.equal(contentFp(dir, { excludeDirs: ["skip"] }), "sha256:1ddd6395edbac55109b9812c44fd41456778948085460348af047dc73ff2d98d");
});

test("AC-6, AC-8 / TC-10, TC-16: reviewers read only their own earlier verdict and write neither file", (t) => {
  const r = setup(t);
  const verdict = (role, tool_name, tool_input) =>
    decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", agent_id: "r", agent_type: role, cwd: r.repoRoot, tool_name, tool_input }), {
      env: { CLAUDE_PROJECT_DIR: r.repoRoot },
      bundleRoot: REPO_ROOT
    }).verdict;
  const dir = ".swarm/current/reviews";

  for (const [role, own, other] of [
    ["spec-reviewer", "spec", "quality"],
    ["quality-reviewer", "quality", "spec"]
  ]) {
    for (const command of [
      `cat ${dir}/${own}.prev.md`,
      `cat ./${dir}/${own}.prev.md`,
      `rtk read ${dir}/${own}.prev.md`,
      `cat ${dir}/${own}.prev.md .swarm/current/run.json`,
      "cat .swarm/current/run.json"
    ]) {
      assert.equal(verdict(role, "Bash", { command }), "pass", `${role}: ${command}`);
    }
    for (const command of [
      `cat ${dir}/${other}.prev.md`,
      `cat ${dir}/${own}.files.json`,
      `cat ${dir}/${own}xprev.md`,
      `rtk read ${dir}/${own}.files.json`
    ]) {
      assert.equal(verdict(role, "Bash", { command }), "deny", `${role}: ${command}`);
    }
  }

  for (const [role, kind] of [["spec-reviewer", "spec"], ["quality-reviewer", "quality"], ["security-agent", "security"], ["ui-agent", "ui"]]) {
    assert.equal(verdict(role, "Write", { file_path: path.join(r.repoRoot, dir, `${kind}.md`), content: PASS }), "pass", role);
    for (const name of [`${kind}.prev.md`, `${kind}.files.json`]) {
      assert.equal(verdict(role, "Write", { file_path: path.join(r.repoRoot, dir, name), content: "x" }), "deny", `${role}: Write ${name}`);
      assert.equal(verdict(role, "Bash", { command: `echo x > ${dir}/${name}` }), "deny", `${role}: shell ${name}`);
    }
  }
});
