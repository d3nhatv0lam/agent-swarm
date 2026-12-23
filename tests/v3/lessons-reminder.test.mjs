/** The lessons count and distill reminder of `close` (docs/specs/2026-12-23-plan-quality, plan 04: TC-01 to TC-07). */
import { before, after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { run as runClose } from "../../scripts/lib/cmd/close.mjs";
import { REPO_ROOT, makeCmdCtx, makeTempDir, makeTestFirstRepo, runSwarmCli, seedClosable } from "./helpers.mjs";

const DISTILL = path.join(REPO_ROOT, "spec", "DISTILL.md");
const lessonLines = (n) => Array.from({ length: n }, (_, i) => `- lesson ${i + 1}`);
const lessonsText = (n) => `# Lessons\n\n${lessonLines(n).join("\n")}\n`;
const lessonsFile = (root) => path.join(root, "docs", "LESSONS.md");
const runFile = (root) => path.join(root, ".swarm", "current", "run.json");

describe("close: lessons reminder", () => {
  // One closable run; each case closes its own copy.
  const cleanups = [];
  const suite = { after: (fn) => cleanups.push(fn) };
  let seed, token, handoverRel, copies;
  let n = 0;

  before(() => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(suite);
    const res = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(res.status, 0, res.stdout || res.stderr);
    token = res.json.token;
    seedClosable(repoRoot, token);
    seed = repoRoot;
    handoverRel = `${planRelDir}/handover.md`;
    copies = makeTempDir(suite);
  });
  after(() => cleanups.forEach((fn) => fn()));

  /** A fresh closable repo. `lessons` is the text of docs/LESSONS.md, or null for no file. */
  const repo = (lessons = null) => {
    const root = path.join(copies, String(n++));
    fs.cpSync(seed, root, { recursive: true });
    if (lessons !== null) {
      fs.mkdirSync(path.dirname(lessonsFile(root)), { recursive: true });
      fs.writeFileSync(lessonsFile(root), lessons);
    }
    return root;
  };
  const close = (root, ...flags) => runSwarmCli(["close", "--token", token, ...flags], { cwd: root });

  /** The successful JSON result: `count` lessons, and `distill` exactly when `reminded`. */
  const assertResult = (json, count, reminded, label) => {
    assert.equal(json.lessons, count, label);
    assert.equal("distill" in json, reminded, `${label}: distill`);
    if (reminded) assert.equal(json.distill, DISTILL, label);
    assert.equal(json.handover, handoverRel, label);
    assert.equal(json.autonomy, "manual", label);
  };
  const closeOk = (root) => {
    const res = close(root, "--json");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    return res.json;
  };

  test("AC-1, AC-2 (TC-01): 0, 39, 40 and 41 lessons; distill from 40 up", () => {
    for (const [count, reminded] of [[0, false], [39, false], [40, true], [41, true]]) {
      assertResult(closeOk(repo(lessonsText(count))), count, reminded, `${count} lessons`);
    }
  });

  test("AC-1 (TC-02): only lines that start with '- ' count, also with CRLF", () => {
    const noise = ["# - title", "## Section", "  - indented", "\t- tab", "", "* star", "+ plus", "-nospace", "---", "1. numbered", "text - inline"];
    const mixed = [...noise, ...lessonLines(39), ...noise];
    for (const [name, text] of [["LF", `${mixed.join("\n")}\n`], ["CRLF", `${mixed.join("\r\n")}\r\n`]]) {
      assertResult(closeOk(repo(text)), 39, false, name);
    }
  });

  test("AC-1 (TC-02): duplicates, no final newline, invalid bytes and a large file", () => {
    const cases = [
      ["40 equal lines", "- same\n".repeat(40), 40],
      ["no final newline", lessonLines(40).join("\n"), 40],
      ["invalid UTF-8", Buffer.concat([Buffer.from("- "), Buffer.from([0xff, 0xfe, 0x00]), Buffer.from("\n- two\n")]), 2],
      ["20000 lessons", lessonsText(20000), 20000]
    ];
    for (const [name, text, count] of cases) assertResult(closeOk(repo(text)), count, count >= 40, name);
  });

  test("AC-3 (TC-03): a missing file, a directory and a symlink count 0", () => {
    const outside = path.join(copies, "outside-lessons.md");
    fs.writeFileSync(outside, lessonsText(40));
    const directory = repo();
    fs.mkdirSync(lessonsFile(directory), { recursive: true });
    const symlink = repo();
    fs.mkdirSync(path.dirname(lessonsFile(symlink)), { recursive: true });
    fs.symlinkSync(outside, lessonsFile(symlink));
    const dangling = repo();
    fs.mkdirSync(path.dirname(lessonsFile(dangling)), { recursive: true });
    fs.symlinkSync(path.join(copies, "nowhere"), lessonsFile(dangling));
    // seedClosable's handover already has `Lessons: none — fixture`, so the lessons gate passes.
    for (const [name, root] of [["missing", repo()], ["directory", directory], ["symlink", symlink], ["dangling symlink", dangling]]) {
      const res = close(root, "--json");
      assert.equal(res.status, 0, `${name}: ${res.stdout || res.stderr}`);
      assertResult(res.json, 0, false, name);
    }
  });

  test("AC-3 (TC-03): a read that throws EACCES counts 0 and the run is archived", async () => {
    const root = repo(lessonsText(40));
    let thrown = 0;
    const deny = (real) => (file, ...rest) => {
      if (typeof file === "string" && path.resolve(file) === lessonsFile(root)) {
        thrown++;
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return real(file, ...rest);
    };
    const res = await runClose(["--token", token], makeCmdCtx(root, { fs: { readFileSync: deny(fs.readFileSync), openSync: deny(fs.openSync) } }));
    assert.ok(thrown > 0, "the injected fault was never reached");
    assert.equal(res.exitCode, 0, JSON.stringify(res.result));
    assertResult(res.result, 0, false, "EACCES");
    assert.equal(fs.existsSync(runFile(root)), false);
    assert.match(fs.readFileSync(path.join(root, handoverRel), "utf8"), /^Outcome: closed\n/);
  });

  test("AC-2, AC-4 (TC-04): distill points into the bundle that runs, installed elsewhere", () => {
    const bundle = path.join(makeTempDir(suite), "installed bundle");
    for (const item of JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).files) {
      fs.cpSync(path.join(REPO_ROOT, item), path.join(bundle, item), { recursive: true });
    }
    const res = spawnSync(process.execPath, [path.join(bundle, "scripts", "swarm.mjs"), "close", "--token", token, "--json"], {
      cwd: repo(lessonsText(40)),
      encoding: "utf8"
    });
    assert.equal(res.status, 0, res.stdout || res.stderr);
    const { distill } = JSON.parse(res.stdout);
    assert.equal(distill, path.join(bundle, "spec", "DISTILL.md"));
    assert.equal(fs.readFileSync(distill, "utf8"), fs.readFileSync(DISTILL, "utf8"));
  });

  test("AC-2 (TC-05): a refused close prints neither field and keeps its error output", () => {
    const refuse = (lessons, ...flags) => {
      const root = repo(lessons);
      const res = runSwarmCli(["close", "--token", "wrong", ...flags], { cwd: root });
      assert.notEqual(res.status, 0);
      assert.ok(fs.existsSync(runFile(root)), "the run stays open");
      return res;
    };
    const json = refuse(lessonsText(40), "--json");
    assert.equal(json.json.code, "E_NOT_OWNER");
    for (const key of ["lessons", "distill"]) assert.equal(key in json.json, false, key);
    const text = refuse(lessonsText(40));
    const bare = refuse(null);
    assert.match(text.stdout + text.stderr, /E_NOT_OWNER/);
    assert.doesNotMatch(text.stdout + text.stderr, /lessons:|distill/i);
    assert.deepEqual([text.status, text.stdout, text.stderr], [bare.status, bare.stdout, bare.stderr]);
  });

  test("AC-2 (TC-06): plain text gets the lessons line after autonomy from 40 up only", () => {
    const head = ["archived: (.+)", `handover: ${handoverRel}`, "autonomy: manual"];
    const under = close(repo(lessonsText(39)));
    assert.equal(under.status, 0, under.stdout || under.stderr);
    assert.match(under.stdout, new RegExp(`^${head.join("\\n")}\\n$`));
    const over = close(repo(lessonsText(40)));
    assert.equal(over.status, 0, over.stdout || over.stderr);
    const lines = over.stdout.split("\n");
    assert.match(lines.slice(0, 3).join("\n"), new RegExp(`^${head.join("\\n")}$`));
    assert.deepEqual(lines.slice(3), [`lessons: 40, time to distill them: ${DISTILL}`, ""]);
  });
});

describe("distilling procedure and prompts", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
  /** Body of the `## <title>` section; the text before the first heading for "". */
  const section = (title) => {
    const parts = read("spec/DISTILL.md").split(/^## /m);
    const found = title === "" ? parts[0] : parts.find((p) => p.startsWith(`${title}\n`));
    assert.ok(found, `spec/DISTILL.md has no section ${title}`);
    return found;
  };

  test("AC-4 (TC-07): the bundle ships spec/", () => {
    assert.ok(JSON.parse(read("package.json")).files.includes("spec"));
  });

  test("AC-4 (TC-07): never during a run and never automatically", () => {
    assert.match(section(""), /Never run this while a swarm run exists/);
    assert.match(section(""), /and never automatically/);
  });

  test("AC-4 (TC-07): one row per lesson, five actions, approval before any edit", () => {
    const propose = section("1. Propose");
    assert.match(propose, /one row per lesson/);
    assert.match(propose, /^`lesson \| action \| target \| reason`$/m);
    assert.deepEqual([...propose.matchAll(/^\| `(\w+)` \| \S.*\|$/gm)].map((m) => m[1]), ["check", "prompt", "merge", "remove", "keep"]);
    assert.match(propose, /Edit no file before the human approves the table/);
  });

  test("AC-4 (TC-07): installed bundle and large checks", () => {
    const propose = section("1. Propose");
    assert.match(propose, /^In a repo where the bundle is installed.*that repo's tests, its `AGENTS\.md` or its own skills/m);
    assert.match(propose, /^A check too large.*goes to the repo's backlog, and its lesson stays/m);
  });

  test("AC-4 (TC-07): a checked lesson goes only after the check was seen failing; branch, PR and 40 left", () => {
    const apply = section("2. Apply");
    assert.match(apply, /^\d\. .*only the approved rows.*With `check`, remove the lesson only after the check exists and was seen failing/m);
    assert.match(apply, /^\d\. Work on a branch/m);
    assert.match(apply, /^\d\. End in a PR/m);
    assert.match(apply, /^If 40 or more lessons remain, tell the user/m);
  });

  test("AC-4 (TC-07): a stopped distilling resumes at Apply without proposing again", () => {
    const intro = section("");
    const resume = intro.split("\n").find((line) => line.startsWith("If `docs/lessons-distill.md` exists"));
    assert.ok(resume, "resume paragraph stands before the first heading");
    assert.match(resume, /an earlier session stopped after the approval/);
    assert.match(resume, /Do not propose again/);
    assert.match(resume, /go to section 2 /);
    assert.match(resume, /apply only the rows that are not done yet/);
    assert.deepEqual(read("spec/DISTILL.md").match(/^## .*$/gm), ["## 1. Propose", "## 2. Apply"]);
  });

  test("AC-4 (TC-07): the approved table is saved, tracked, reviewed and removed with the PR", () => {
    const propose = section("1. Propose");
    assert.match(propose, /^\| `prompt` \|.*The lesson is removed only after that line exists \|$/m);
    assert.match(propose, /^In a repo where the bundle is installed.*the role and skill files that it exported into the repo are overwritten by the next install/m);
    const apply = section("2. Apply");
    assert.match(apply, /^1\. .*Before any other edit, save the approved table as `docs\/lessons-distill\.md`/m);
    assert.match(apply, /^1\. .*`docs\/lessons-distill\.md` and commit it\./m);
    assert.match(apply, /^2\. .*mark each row `done` in that file/m);
    assert.match(apply, /^2\. .*in the same commit as its edit/m);
    assert.match(apply, /^4\. .*reviewed independently, with the table:/m);
    assert.match(apply, /^4\. .*every removed lesson must have an approved row/m);
    assert.match(apply, /^4\. .*an approved row whose action removes it/m);
    assert.match(apply, /^5\. .*with the table in its description/m);
    assert.match(apply, /^5\. .*delete `docs\/lessons-distill\.md` in the last commit/m);
    assert.match(apply, /^5\. .*The human decides on push and merge/m);
  });

  test("INV-07 (TC-07): spec/DISTILL.md names no model", () => {
    const { weights, reviewer } = JSON.parse(read("models.json"));
    const names = [...Object.values(weights).flat(), ...reviewer]
      .flatMap((e) => e.model.replace(/^\w+:/, "").split(/[^a-z]+/i))
      .filter((w) => w.length > 2 && !["claude", "default"].includes(w));
    const banned = new Set([...names, "opus", "sonnet", "haiku", "gemini", "gpt"]);
    for (const name of banned) assert.doesNotMatch(read("spec/DISTILL.md"), new RegExp(`\\b${name}\\b`, "i"), name);
  });

  for (const rel of ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"]) {
    test(`AC-5 (TC-07): the close step of ${rel} passes the reminder on and forbids starting`, () => {
      const steps = read(rel).split("\n").filter((line) => line.includes("d3n-swarm close --token"));
      assert.equal(steps.length, 1, "one close step");
      assert.match(steps[0], /If `close` returns `distill`/);
      assert.match(steps[0], /pass the reminder[^.;]* on to the human/);
      assert.match(steps[0], /never start distilling/);
    });
  }
});
