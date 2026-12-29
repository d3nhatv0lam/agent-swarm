// Spec 2026-12-23-autonomy, plan 02: the hands-off flow reaches every harness and doc (C-03..C-05, TC-01..TC-07).
// TC-08 (80-line skill limit) is an existing test.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { loadSchemas, validate } from "../../scripts/lib/schema.mjs";
import { REPO_ROOT, makeTempDir } from "./helpers.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");

/** Text under the first heading that matches, up to the next heading of the same or a higher level. */
function section(text, heading) {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => /^#+ /.test(l) && heading.test(l));
  assert.notEqual(from, -1, `missing heading ${heading}`);
  const level = lines[from].match(/^#+/)[0].length;
  const to = lines.findIndex((l, i) => i > from && new RegExp(`^#{1,${level}} `).test(l));
  return lines.slice(from + 1, to === -1 ? undefined : to).join("\n");
}

/** The only line matching `selector`; a deleted or duplicated step fails here. */
function line(text, selector) {
  const hits = text.split("\n").filter((l) => selector.test(l));
  assert.equal(hits.length, 1, `expected exactly one line matching ${selector}, got ${hits.length}`);
  return hits[0];
}

const has = (text, patterns) => {
  for (const p of patterns) assert.match(text, p);
};

const AFTER = /After Close/;
const after = (text) => section(text, AFTER);
/** The bullet list of C-05: the "Stop" paragraph and the bullets that follow it. */
function stops(text) {
  const m = after(text).match(/^\**Stop rules[^\n]*\n(?:- [^\n]*(?:\n|$))+/m);
  assert.ok(m !== null, "missing the stop rules list");
  return m[0];
}

const COMMIT = /^1\. \*\*Commit/;
const SPECDIR = /^\s*- Given a spec directory/;
const GROUP = /^3\. \*\*Parallel group/;
const OPEN = /^\s+- .*spec worktree open/;
const MERGE = /^\s+- .*verify-merge <specDir>/;
const FINAL = /^5\. \*\*Final check/;
const PRCHECK = /^6\. \*\*Check for a PR/;
const PUSH = /^7\. \*\*Push/;
const PR = /^8\. \*\*PR/;
const RESUME = /^\*\*Resume/;
const MERGED = /^\*\*Merged group/;

// [name, line selector inside "After Close", patterns]
const C04 = [
  ["AC-1 manual hands over with no commit, push or PR", /^- \*\*`manual`/, [/no commit, push or PR/i, /to the human/i, /explicitly approves/i]],
  ["AC-1 missing autonomy from an older close means manual", /`close` returns `autonomy`/, [/missing/i, /older CLI/i, /as `manual`/]],
  ["AC-2 trigger: auto, orchestrator only, no run", /^- \*\*`auto`/, [/only the orchestrator/i, /no run exists/i, /never commit or push/i]],
  ["AC-2 commit: add -A, unstage .swarm, once per plan with id", COMMIT, [/right after `close`/, /git add -A.*git reset -q -- \.swarm.*git commit/, /once per plan/, /Conventional Commits/, /plan id/]],
  ["AC-2 commit: no --no-verify, no exclude pathspec, clean tree", COMMIT, [/never use `--no-verify`/i, /exclude pathspec/, /nothing outside `\.swarm\/`/]],
  ["AC-2 continue: plan directory runs alone, group stops after commit", /^\s*- Given a plan directory/, [/do not start other plans/i, /parallel group, stop after the commit/]],
  ["AC-2 continue: spec directory takes the next READY plan", SPECDIR, [/spec status <specDir>.*primary checkout/, /next `READY` plan/]],
  ["AC-2 group: worktree list instead of spec status", GROUP, [/spec worktree list <specDir> --group <g>.*instead of `spec status`/, /still shows .*`READY`/]],
  ["AC-2 group: open only when empty, run and commit in its worktree", OPEN, [/only when that list is empty/, /branches already exist, stop and ask the human; never delete the branches/, /run and commit each plan only in its own worktree/i]],
  ["AC-2 group: verify-merge --apply from primary, no manual git merge", MERGE, [/`closed` and not `dirty`/, /--apply` from the primary checkout/, /never replace it with a manual `git merge`/i]],
  ["AC-2 group: worktrees kept and listed", /^\s+- Keep the group's worktrees/, [/list them in the report/, /human removes them/]],
  ["AC-2 group lessons added after the merge in one commit", /^4\. \*\*Group lessons/, [/after the merge/, /handover\.md/, /docs\/LESSONS\.md` in one commit/, /back to step 2/]],
  ["AC-2 final check: last commit, config test, plan tests, npm test", FINAL, [/on the last commit/i, /`verify\.test` from `\.swarm\/config\.json`/, /each different `verify\.test` of the plans/, /`npm test` when no plan has one/]],
  ["AC-2 PR check: open and draft, ready PR stops", PRCHECK, [/before the push/, /--state open/, /isDraft/, /not a draft is a stop/]],
  ["AC-2 push: named branch, never forced", PUSH, [/`git push -u origin <branch>`/, /never force/i]],
  ["AC-2 PR: update draft with a comment, else create a draft", PR, [/updates an open draft PR/, /comment/, /hands-off/, /gh pr create --draft/, /--base <defaultBranch>` only when the config sets/, /started from another protected branch, .*use that one as `--base`/]],
  ["AC-2 PR body says hands-off", PR, [/PR body says .*hands-off \(`autonomy: auto`\)/]],
  ["AC-2 report", /^9\. \*\*Report/, [/commits/, /test result/, /PR link/, /`autonomy: auto`/]],
  ["AC-2 resume: all CLOSED, clean, auto", RESUME, [/plans are all `CLOSED`/, /tree is clean/, /`"auto"`/, /step 4 if .*lessons are missing from `docs\/LESSONS\.md`/, /steps 5 to 9/]],
  ["AC-3 resume: closed plan never committed asks the human", RESUME, [/never committed, ask the human/]],
  ["AC-2 exit: every plan CLOSED goes to step 5", SPECDIR, [/When every plan is `CLOSED`, go to step 5/]],
  ["AC-3 exit: none READY but some not CLOSED stops", SPECDIR, [/If none is `READY` but some are not `CLOSED`, stop/]],
  ["AC-2 exit: plan directory without a group goes to step 5", /^\s*- Given a plan directory/, [/otherwise go to step 5/]],
  ["AC-3 exit: one plan stuck merges nothing", MERGE, [/If one plan is stuck, .*merge nothing/]],
  ["AC-2 exit: final check first collects missing group lessons", FINAL, [/Final check:\*\* if the lessons of a merged group are missing from `docs\/LESSONS\.md`, do step 4 first/]],
  ["AC-2 exit: group lessons go back to step 2", /^4\. \*\*Group lessons/, [/go back to step 2/]],
  ["AC-2 resume: closed, clean, unmerged group goes to the merge", RESUME, [/config is `"auto"` and a spec directory was given: if `spec worktree list` shows every plan of a group as `closed` and not `dirty`, but `spec status` in the primary checkout does not show them as `CLOSED`, continue at step 3 with the merge/]],
  ["AC-2 resume: partly closed group runs the others first", RESUME, [/only some plans of the group are `closed`, run the others first, each in its own worktree/]],
  ["AC-3 resume: dirty worktree without a run asks the human", RESUME, [/group worktree that is `dirty` while no run exists in it falls under this rule, even if the list does not show the plan as `closed`/]],
  ["merged group: a refused start repeats verify-merge, failing tests stop, the record stays", MERGED, [/`E_MERGE_UNVERIFIED` when the tests after a group merge failed or never finished/, /If they refuse, or if `git for-each-ref refs\/swarm` lists a record for this branch at step 5, run `verify-merge --apply` for that group again; it repeats the tests/, /If they fail, stop\./, /Never delete the record/]]
];

const C05 = [
  ["stop, push nothing more, keep work, report reason and next command", /stop, push nothing more, keep the local work, and report the reason and the next command/i],
  ["retry cap", /retry cap is reached/],
  ["review stays INCONCLUSIVE", /review stays `INCONCLUSIVE`/],
  ["amendment needs a human", /amendment needs a human/],
  ["close refuses", /`close` refuses and the normal fix loop cannot solve it/],
  ["commit fails", /the commit fails/],
  ["tree dirty after the commit", /tree is dirty after it/],
  ["verify-merge refuses", /`verify-merge` refuses/],
  ["tests fail after merge or final check", /tests fail after the merge or in the final check/],
  ["ready PR: stop before push, state unchanged", /open PR that is not a draft.*before the push.*do not change the PR's state/],
  ["push rejected", /push is rejected/],
  ["hook asks or denies", /hook asks or denies/],
  ["no remote", /there is no remote/],
  ["gh missing or logged out", /`gh` is missing or not logged in/],
  ["drafts unsupported, never a ready PR", /draft PRs are not supported\. Never open a ready PR/]
];

// Where each prompt states the group rule before `start`: [worktree rule line, plan-directory line]
const BEFORE_START = {
  "agents/orchestrator.md": [/Start the run: `d3n-swarm start/, /Start the run: `d3n-swarm start/],
  "skills/agent-swarm/SKILL.md": [/^2\. For a spec directory/, /^3\. For a plan directory/]
};

for (const file of ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"]) {
  describe(`TC-02 ${file}`, () => {
    const text = read(file);
    for (const [name, selector, patterns] of C04) {
      test(name, () => has(line(after(text), selector), patterns));
    }
    for (const [name, pattern] of C05) {
      test(`AC-3 stop: ${name}`, () => assert.match(stops(text), pattern));
    }
    test("AC-2 before the first plan: read autonomy, check remote and gh, warn", () => {
      has(line(text, /^\d\. Before the first plan/), [/`autonomy` from `\.swarm\/config\.json`/, /remote/, /`gh auth status`/, /tell the human now that the flow will stop before the push/]);
    });
    test("AC-2 group plan keeps its lessons in handover.md until the merge, with manual too", () => {
      has(line(text, /^- \*\*`manual`/), [/tell the human that the lessons in each `handover\.md` go into `docs\/LESSONS\.md` after the group merge/]);
      has(line(text, /^2\. Write .*handover\.md/), [/in a parallel group, whatever `autonomy` says, keeps its lessons in `handover\.md` only/, /`Lessons: none — collected after the group merge`/]);
    });
    test("AC-2 before start: group worktrees listed first, opened only when none, no closed plan rerun", () => {
      has(line(text, BEFORE_START[file][0]), [
        /first run `d3n-swarm spec worktree list <specDir> --group <g>`/,
        /because `spec status` shows these plans as `READY` until the merge/,
        /spec worktree open[^`]*` only when that list is empty\. If it refuses because the plan branches already exist, stop and ask the human; never delete the branches/,
        /Start each plan in its own worktree/,
        /do not run a plan again that the list shows as `closed`/
      ]);
    });
    test("AC-2 before start: a plan directory with a group runs in its worktree, never the primary checkout", () => {
      has(line(text, BEFORE_START[file][1]), [
        file.endsWith("SKILL.md")
          ? /gives the plan a `group`, follow the worktree rule of step 2 and run it in its own worktree, never in the primary checkout/
          : /For a plan with a `group` in `spec\.json`, whether you were given the spec directory or only the plan directory.*own worktree, never in the primary checkout/
      ]);
    });
    test("AC-2 order: commit, continue, final check, PR check, push, PR", () => {
      const body = after(text).split("\n");
      const at = [COMMIT, /^2\. \*\*Continue/, FINAL, PRCHECK, PUSH, PR].map((s) => body.findIndex((l) => s.test(l)));
      assert.ok(!at.includes(-1), `missing step: ${at}`);
      assert.deepEqual(at, [...at].sort((a, b) => a - b));
    });
    test("AC-4 gate: no commit or push during a run; gh pr merge, release, deploy, protected push stay banned", () => {
      has(line(text, /^4\. \*\*(Human gate|Law #5)/), [
        /Never run `git commit` or `git push`, or change history, during a run/,
        /After `close`, follow section 4/,
        /Whatever `autonomy` says, never run `gh pr merge`, create a release, publish, deploy, or push to a protected branch/
      ]);
    });
  });
}

test("AC-2 orchestrator: after a group merge only the config test, or npm test, is run", () => {
  has(line(read("agents/orchestrator.md"), /^4\. For multi-plan parallel/), [
    /After the merge, both run only `verify\.test` from `\.swarm\/config\.json`, or `npm test` when it is not set, never the plans' own `verify\.test`/
  ]);
});

test("TC-02 'After Close' is the same in the orchestrator and the skill", () => {
  assert.equal(after(read("skills/agent-swarm/SKILL.md")).trim(), after(read("agents/orchestrator.md")).trim());
});

const RULE_BAN = /No Commits During Run & No Auto-Deploy:\*\* Never run `git commit` or `git push` during a run, whatever `autonomy` says\. After `close`,.*explicit human approval, or, as the orchestrator, when `autonomy` is `"auto"` or `"full"`\. Never run `gh pr merge`.*`autonomy` never covers these/;
const PROMPT_BAN = /Never run `git commit` or `git push`, or change history, during a run/;
const PROMPT_AUTO = /\*\*`auto`:\*\* follow the steps below\. Only the orchestrator acts/;
const PROMPT_FULL = /^(?![\s\S]*<bundle>\/spec\/AUTONOMY_FULL\.md)[\s\S]*`"full"`[^\n]*\/spec\/AUTONOMY_FULL\.md/; // a real path: the export replaces <bundle>
const PROMPT = [PROMPT_BAN, PROMPT_AUTO, PROMPT_FULL];

const EXPORTS = {
  claude: [[".claude/agents/orchestrator.md", PROMPT], [".claude/skills/agent-swarm/SKILL.md", PROMPT]],
  codex: [[".codex/agents/orchestrator.toml", PROMPT], [".agents/skills/agent-swarm/SKILL.md", PROMPT]],
  generic: [["AGENTS.md", [RULE_BAN]], [".agent-swarm/agent-swarm.md", PROMPT], [".agent-swarm/roles/orchestrator.md", PROMPT]]
};

for (const [target, files] of Object.entries(EXPORTS)) {
  test(`TC-01 AC-4 ${target} export carries the autonomy rule and keeps the ban during a run`, (t) => {
    const outDir = makeTempDir(t);
    exportAdapters({ target, outDir });
    for (const [rel, patterns] of files) has(fs.readFileSync(path.join(outDir, rel), "utf8"), patterns);
  });
}

test("AC-4 rules/AGENTS.md laws 4 and 5", () => {
  const rules = read("rules/AGENTS.md");
  has(line(rules, /^4\. \*\*No Commits/), [
    /during a run, whatever `autonomy` says/,
    /After `close`, the human commits, unless .*`autonomy: "auto"` or `"full"`,? or the human explicitly approves; then only the orchestrator may commit, push the feature branch and open a draft PR/
  ]);
  has(line(rules, /^5\. \*\*No Auto-Deploy/), [/push` \(to protected branches\), `gh pr merge`/, /(Neither `autonomy: "auto"` nor `"full"` is|`autonomy: "auto"` (or|and) `"full"` (is|are) not) that confirmation/]);
});

const constitution = JSON.parse(read("scripts/schemas/constitution.json"));
const rule = (id) => constitution.rules.find((r) => r.id === id).rule;

test("AC-4 R-010 and R-011 allow the flow only after close, with approval or auto", () => {
  has(rule("R-010"), [/while a run exists/, /After close, .*feature-branch push or draft PR .*human's approval or `autonomy: "auto"` or `"full"` \(orchestrator only/, /`autonomy` never covers a merge, release, publish, deploy or protected push/]);
  has(rule("R-011"), [/never commit or rewrite history during a run/, /whatever `autonomy` says/, /After close an agent commits only with the human's approval, or as the orchestrator when `autonomy` is "auto" or "full"/]);
});

// Taken from `git show HEAD:scripts/schemas/constitution.json` before this plan. R-043 to R-046: C-02 of docs/specs/2026-12-25-autonomy-full.
const PINNED = `R-001 FG E_NO_EVIDENCE cli:close
R-004 FG E_TEST_GLOB_IN_BUILDER cli:plan check|cli:start
R-005 FG E_REVIEW_INVALID cli:close|cli:task reopen
R-006 FG E_AMEND_NEEDS_HUMAN cli:plan amend
R-008 FG E_TASKS_OPEN cli:review start|cli:close
R-009 FG E_NO_LESSONS cli:close
R-010 IRR E_PUBLISH_BLOCKED hook:shell
R-011 IRR E_HEAD_MOVED hook:shell|cli:task done|cli:close
R-012 IRR E_HUMAN_REQUIRED cli:pause|cli:abort|cli:takeover
R-013 IRR E_ARCHIVE_FAILED cli:close|cli:abort
R-020 PRIV E_OUT_OF_SCOPE hook:write|hook:shell|cli:task done|cli:close
R-021 PRIV E_STATE_WRITE hook:write|hook:shell
R-022 PRIV E_BUNDLE_WRITE hook:write|hook:shell|cli:start
R-023 PRIV E_MODEL_NOT_ALLOWED cli:task start|cli:review start
R-024 PRIV E_MODEL_DIVERSITY cli:review start
R-025 PRIV E_NOT_OWNER cli:*mutating
R-026 PRIV E_ROLE_UNKNOWN hook:*
R-030 CORR E_STATE_CORRUPT cli:*|hook:*
R-031 CORR E_RUN_EXISTS cli:start
R-032 CORR E_PLAN_CHANGED cli:task start|cli:task done|cli:verify|cli:review start|cli:close
R-033 CORR E_PLAN_INVALID cli:start|cli:plan check
R-034 CORR E_BAD_BASE cli:start
R-035 CORR E_PAUSED cli:*mutating
R-036 CORR E_BAD_TASK_STATE cli:task *
R-040 STUCK E_ATTEMPTS_EXHAUSTED cli:task start|cli:task reopen|cli:review start
R-041 STUCK - cli:abort|cli:status
R-042 STUCK - cli:resume
R-043 STUCK E_BASELINE_CHANGED cli:start|cli:settle|cli:finish
R-044 STUCK E_SPEC_HALTED cli:start|cli:settle|cli:finish
R-045 STUCK E_PLAN_PARKED cli:start
R-046 STUCK E_UNATTENDED_BLOCKED cli:finish|cli:auto`;

test("TC-05 rule ids, classes, codes and enforce lists are unchanged", () => {
  assert.deepEqual(constitution.rules.map((r) => `${r.id} ${r.class} ${r.code} ${r.enforce.join("|")}`), PINNED.split("\n"));
});

test("TC-03 no worker or reviewer prompt mentions autonomy; the git ban stays", () => {
  const others = fs.readdirSync(path.join(REPO_ROOT, "agents")).filter((f) => f !== "orchestrator.md");
  assert.equal(others.length, 7);
  for (const f of others) assert.doesNotMatch(read(`agents/${f}`), /autonomy/i, f);
  for (const role of ["code-agent", "test-agent", "spec-reviewer", "quality-reviewer"]) {
    assert.match(read(`agents/${role}.md`), /Never [^\n]*`git commit`[^\n]*`git push`/, role);
  }
});

test("TC-04 AC-5 plan intake leaves groups.<name>.merge out when the user chooses no policy", () => {
  has(line(read("skills/d3n-plan-intake/SKILL.md"), /groups\.<name>\.merge/), [
    /when the user chooses no policy, leave `groups\.<name>\.merge` out/,
    /`autonomy` in `\.swarm\/config\.json` decides \(default `"manual"`\)/
  ]);
});

const readme = read("README.md");
const handsOff = () => section(readme, /Hands-off runs/);

test("TC-06 AC-6 README config example with autonomy is valid", () => {
  const block = [...readme.matchAll(/^```json\n([\s\S]*?)^```/gm)].map((m) => m[1]).find((b) => b.includes("d3n-swarm/config@1"));
  const config = JSON.parse(block);
  assert.equal(config.autonomy, "manual");
  const schemas = loadSchemas();
  assert.deepEqual(validate(schemas["config.schema.json"], config, { schemas }).errors, []);
});

test("TC-06 AC-6 README explains both values and the risks", () => {
  has(handsOff(), [
    /\*\*`"manual"`\*\* \(default/,
    /\*\*`"auto"`\*\*/,
    /Code you have not read leaves your machine/,
    /Antigravity with `--dangerously-skip-permissions`.*turn `auto` on without you seeing/,
    /tried live on Claude Code only/,
    /Not tried yet: Antigravity and Codex CLI/
  ]);
});

test("TC-06 AC-6 README says what auto never does", () => {
  const never = handsOff().split(/\*\*What `auto` never does/)[1].split(/\*\*It stops/)[0];
  has(never, [/while a run exists/, /Merge a PR/, /release/, /publish/, /deploy/, /protected branch/, /Force-push/, /--no-verify/, /ready PR/, /review.*retry cap/]);
});

test("TC-06 AC-6 README says when it stops", () => {
  const list = handsOff().split(/\*\*It stops and reports/)[1].split(/\*\*Risks/)[0];
  has(list, [/retry cap/, /INCONCLUSIVE/, /amendment/, /`close`/, /commit fails/, /dirty/, /`verify-merge` refuses/, /tests fail/, /ready for review/, /push is rejected/, /hook asks or denies/, /no remote/, /`gh`/, /draft PRs/]);
});

test("0.4.3: both prompts name every protected branch, the way out, and what a duplicate plan id does", () => {
  for (const file of ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"]) {
    has(line(read(file), /lean working tree on a branch that is not protected/), [/`main`, `master`, `defaultBranch`/, /`publish\.protectedBranches`/, /create a feature branch from it with `git switch -c <name>`/]);
    has(line(read(file), /If that spec is missing/), [/lists a plan twice/, /the policy is `manual`/]);
  }
  assert.match(read("spec/SWARM_SPEC.md"), /lists a plan id twice/);
});

test("README: an invalid spec or unused group name gives manual; a plan's group typo cannot be detected", () => {
  has(line(readme, /^1\. If that file/), [/does not match the schema/, /misspelled name that no plan uses/, /policy is `manual`/]);
  assert.match(readme, /A typo in a plan's own `group` cannot be detected/);
});

test("TC-07 AC-7 CHANGELOG 0.3.0", () => {
  const release = section(read("CHANGELOG.md"), /\[0\.3\.0\]/);
  has(release, [
    /`autonomy`: `"manual"` \(default\) or `"auto"`/,
    /^- \*\*On Antigravity with `--dangerously-skip-permissions`.*\*\*$/m,
    /tried live \(small plans and a fake `gh`, on Claude Code only\)/,
    /does not match the schema, or `groups` has a name that no plan uses/
  ]);
});

test("TC-07 AC-7 SWARM_SPEC", () => {
  const spec = read("spec/SWARM_SPEC.md");
  has(line(spec, /^6\. \*\*Close/), [/result includes `autonomy`/]);
  has(spec, [/\*\*After close \(`autonomy`\):\*\*/, /`groups\.<name>\.merge` wins, and without it the config's `autonomy` applies/]);
});

test("TC-07 AC-7 BACKLOG drops the planned switch and lists what stays open", () => {
  const item = section(read("docs/BACKLOG.md"), /^## Autonomy$/);
  assert.doesNotMatch(item, /switch for hands-off runs|direction agreed/);
  has(item, [/Live checks not done/, /No spending limit/, /No PR follow-up/]);
});

test("AC-6 README lists the never-committed stop and the verify.test need for group merges", () => {
  const list = handsOff().split(/\*\*It stops and reports/)[1].split(/\*\*Risks/)[0];
  has(line(list, /^- a new session/), [/closed but never committed/, /dirty group worktree with no run/, /asks you/]);
  has(line(readme, /^After a group merge/), [
    /runs only `verify\.test` from `\.swarm\/config\.json`, or `npm test` when it is not set/,
    /without `npm test` must set `verify\.test` in the config to merge groups/
  ]);
});

test("AC-7 SWARM_SPEC lists the never-committed stop", () => {
  has(line(read("spec/SWARM_SPEC.md"), /^\s+- It stops on/), [/closed plan never committed, or a dirty group worktree with no run, asks the human/]);
});
