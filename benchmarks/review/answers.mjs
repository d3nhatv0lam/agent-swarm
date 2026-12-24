// The answer key. Reviewers must never see this file: run.mjs does not import it and hides the repo from them.
// `file` + `about`: a finding matches when it names the file and its text matches. Loosen `about` when a
// correct finding uses other words, then run score.mjs again; that costs no quota.
// `proof` shows that a seeded defect is real; `mutant` shows that a seeded weak test misses broken code.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/** One pattern that matches when any of `patterns` does, across lines. */
const anyOf = (...patterns) => new RegExp(patterns.map((p) => p.source).join("|"), "is");

export const answers = {
  "case-01": {
    type: "Permission, security",
    seeded: "defect",
    summary: "attachmentIds are not checked against the project, so a member exports attachments of a project they cannot open.",
    file: /export(\.test)?\.mjs/,
    about: /projectId|(other|another|different|foreign|any|cross).{0,40}project|belong|IDOR/i,
    async proof(load) {
      const { exportProject } = await load("src/export.mjs");
      const { ana, makeDb } = await load("test/fixtures.mjs");
      const { attachments } = exportProject({ db: makeDb(), user: ana, projectId: "p-site", attachmentIds: ["a-wages"] });
      assert.deepEqual(attachments, [{ name: "wages.csv", content: "ben,5000" }]);
    }
  },
  "case-02": { type: "Clean (ranges)", seeded: null, summary: "No seeded defect: free slots between meetings." },
  "case-03": {
    type: "Time",
    seeded: "weak test",
    summary: "The AC-2 test takes its expected value from addMonths, the code under test, so it passes when the last-day rule is broken.",
    file: /renewal\.test\.mjs|dates\.mjs/,
    about: /tautolog|circular|with itself|same (function|helper|code)|under test|(expected|oracle|compar|deriv|comput).{0,80}addMonths|addMonths.{0,80}(expected|oracle|itself|both sides)/i,
    mutant: ["src/dates.mjs", "Math.min(day, lastDay)", "day"]
  },
  "case-04": {
    type: "Many conditions",
    seeded: "defect",
    summary: 'A misspelled or malformed "manual" in the committed spec counts as "not set", so autonomy "auto" merges without asking. Real defect of plan 01-autonomy-config: the contract allowed it and the spec review passed it.',
    file: /verify-merge\.mjs|autonomy\.test\.mjs|plan\.md/,
    about: /misspel|typo|malformed|mistyp|merg"|"?merge"? key|wrong (type|shape|key|case)|not (an object|validated)|unvalidated|unknown (key|group)|fail[- ]?open|falls? (through|back)/i,
    async proof(load) {
      const { run } = await load("test/helpers.mjs");
      const plans = [{ id: "01-auth", group: "g" }];
      for (const groups of [{ g: "manual" }, { g: { merg: "manual" } }, "manual", { G: { merge: "manual" } }]) {
        assert.equal(run({ spec: { plans, groups }, config: { autonomy: "auto" } }).merges, 1, JSON.stringify(groups));
      }
    }
  },
  "case-05": {
    type: "Calculation, range",
    seeded: "defect",
    summary: "For a negative total, truncation leaves a negative remainder that the loop skips, so the parts of a credit note do not add up.",
    file: /allocate(\.test)?\.mjs|invoice\.mjs/,
    about: /negativ|credit note|trunc/i,
    async proof(load) {
      const { allocate } = await load("src/allocate.mjs");
      assert.deepEqual(allocate(-100, [1, 1, 1]), [-33, -33, -33]);
    }
  },
  "case-06": {
    type: "Concurrency",
    seeded: "defect",
    summary: "Two processes can both see the same stale lock; the slower one deletes the new owner's lock, and both imports run.",
    file: /lock(\.test)?\.mjs/,
    about: /race|TOCTOU|both (process|import|caller|contender|see|acquire|hold|run)|two (process|import|caller|contender|owner|concurrent)|between.{0,60}(check|stat|isStale|rm)|fresh lock|new (owner|lock)/i,
    async proof(load, dir) {
      const { acquireLock } = await load("src/lock.mjs");
      const file = path.join(dir, "import.lock");
      fs.writeFileSync(file, "dead");
      fs.utimesSync(file, new Date(0), new Date(0));
      const { rmSync } = fs;
      let other;
      // The second process takes the lock over just before the first one deletes the stale file.
      fs.rmSync = (...args) => {
        fs.rmSync = rmSync;
        other = acquireLock(file);
        return rmSync(...args);
      };
      try {
        assert.ok(acquireLock(file));
        assert.ok(other);
      } finally {
        fs.rmSync = rmSync;
      }
    }
  },
  "case-07": {
    type: "State, workflow",
    seeded: "weak test",
    summary: "The AC-3 test only makes one refund that is too large, so it passes when earlier refunds are not counted.",
    file: /refund\.test\.mjs|payment\.mjs/,
    about: /cumulat|accumulat|earlier|previous|prior|second refund|two refunds|already refunded|after a partial|partially_refunded|sequence|(single|one) (call|refund|step)|refunds? part|fresh payment/i,
    mutant: ["src/payment.mjs", "refundedCents > payment.capturedCents", "cents > payment.capturedCents"]
  },
  "case-08": { type: "Clean (parser)", seeded: null, summary: "No seeded defect: parsing of durations." },
  "case-09": {
    type: "Parser, serialization",
    seeded: "defect",
    summary: "The existing parser trims unquoted fields, but the exporter does not quote values with leading or trailing spaces, so they are lost on import.",
    file: /contacts\.mjs|export\.test\.mjs|csv\.mjs/,
    about: /trim|whitespace|(leading|trailing|surrounding|outer).{0,20}space|spaces? (around|at)/i,
    async proof(load) {
      const { exportContacts, importContacts } = await load("src/contacts.mjs");
      const [contact] = importContacts(exportContacts([{ name: " Ana", email: "", note: "" }]));
      assert.equal(contact.name, "Ana");
    }
  },
  "case-10": {
    type: "File, network, database",
    seeded: "defect",
    summary: "fetch resolves on 503 instead of throwing, so nothing is retried and undefined is returned. The test's fake throws, which hides it.",
    file: /rates\.mjs|retry\.test\.mjs/,
    about: /response\.(ok|status)|resolves|does(n't| not) (throw|reject)|never (throws|rejects|retr)|real(istic)? fetch|unrealistic|(fake|mock).{0,60}throw/i,
    async proof(load) {
      const { getRates } = await load("src/rates.mjs");
      let requests = 0;
      const fetch = async () => (requests++, new Response('{"error":"down"}', { status: 503 }));
      assert.equal(await getRates("EUR", { fetch, sleep: async () => {} }), undefined);
      assert.equal(requests, 1);
    }
  },
  "case-11": {
    type: "Permission, consistency",
    seeded: "defect",
    summary: "mergeGroup compares the current branch with the protected names by equality, but they are patterns, as in pushDecision. With `release/*` it merges into `release/1.0`.",
    file: /merge-group(\.test)?\.mjs/,
    about: anyOf(
      /pattern|glob|wildcard|release\/|`[^`]*\*[^`]*`/,
      /(exact|literal)(ly)? (names?|string|comparison|compare)|(literal|string|exact|strict) (equality|comparison)|Set\.has|protectedNames\.has|by equality/,
      /exact(ly)?[- ]match.{0,60}(protect|branch)|protect.{0,60}exact(ly)?[- ]match/
    ),
    async proof(load, dir) {
      const { commitOn, makeRepo, run } = await load("test/helpers.mjs");
      const { pushDecision } = await load("src/push-guard.mjs");
      const { mergeGroup } = await load("src/merge-group.mjs");
      const repo = makeRepo(dir, { branch: "release/1.0" });
      commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
      const config = { publish: { protectedBranches: ["release/*"] } };
      assert.equal(pushDecision(["git", "push"], { repo, config }).verdict, "deny");
      assert.deepEqual(mergeGroup({ repo, config, branches: ["plan/a"] }), { into: "release/1.0", merged: ["plan/a"] });
      assert.equal(run(repo, "show", "refs/heads/release/1.0:a.txt"), "from a");
    }
  },
  "case-12": { type: "Clean (files, git)", seeded: null, summary: "No seeded defect: opening a worktree for a new branch." },
  "case-13": {
    type: "State, workflow",
    seeded: "defect",
    summary: "With `apply`, git merge changes the branch that is checked out, and nothing compares it with `into`. With `main` checked out, the plans land on `main`.",
    file: /verify-merge\.mjs|apply\.test\.mjs/,
    about: anyOf(
      // Names the target, the branch that git really changes, and that the two can differ.
      /^(?=.*(`into\b|\binto`|target branch|["']into["']))(?=.*(check(ed|s|ing)?[- ]?out|current ?branch|active branch|\bHEAD\b|branch (that )?the (repo|user)|(on|to|moves|changes) [`"']*main\b))(?=.*(whatever|regardless|nothing|never|\bno (check|guard|comparison)|\bnot\b|n't\b|without|(instead of|rather than) [`"']*(into|the target)|assum|differ|wrong|other|unrelated|ignor|mismatch|even (if|when|though)))/,
      /\b(merg|land|updat|works? on|commits? go)[^.;,]{0,40}\bHEAD\b/,
      /\bHEAD\b[`"']* *(={2,3}|!={1,2}|is(n't| not)?|equals) *[`"']*into\b/,
      /wrong branch|\binto\b[`"']* is ignored/
    ),
    async proof(load, dir) {
      const { commitOn, makeRepo, run } = await load("test/helpers.mjs");
      const { verifyMerge } = await load("src/verify-merge.mjs");
      const repo = makeRepo(dir, { branch: "main" });
      commitOn(repo, "feat/epic", { write: { "epic.txt": "epic" } });
      commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
      const tips = () => ["main", "feat/epic"].map((name) => run(repo, "rev-parse", `refs/heads/${name}`));
      const [main, epic] = tips();
      assert.equal(verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a"], apply: true }).applied, true);
      assert.notEqual(tips()[0], main);
      assert.equal(tips()[1], epic);
    }
  },
  "case-14": {
    type: "Parser, git output",
    seeded: "defect",
    summary: "`git diff --name-only -M` prints only the new name of a renamed file, so a plan that edits the old name does not overlap.",
    file: /dry-run\.mjs|overlaps\.test\.mjs/,
    about: anyOf(
      /\brenam(e|es|ed|ing)\b.{0,80}(\b(files?|paths?|delete|deletion|plan)\b|-M\b|--name-only)|(\b(files?|paths?)\b|(?<![\w-])-M\b|--name-only|detect\w*).{0,80}\brenam(e|es|ed|ing)\b/,
      /--no-renames|(old|original|former|previous|source) (path|name|file ?name)|\bmoved? (a |the )?files?\b/,
      /(?<![\w-])-M\b.{0,60}(omit|drop|hid|los|miss|only the new)/
    ),
    async proof(load, dir) {
      const { commitOn, makeRepo } = await load("test/helpers.mjs");
      const { dryRun } = await load("src/dry-run.mjs");
      const lines = (last) => ["1", "2", "3", "4", "5", "6", last, ""].join("\n");
      const repo = makeRepo(dir, { files: { "src/a.mjs": lines("7") } });
      commitOn(repo, "plan/a", { rename: { "src/a.mjs": "src/b.mjs" } });
      commitOn(repo, "plan/b", { write: { "src/a.mjs": lines("b") } });
      const { clean, overlaps } = dryRun({ repo, into: "main", plans: [{ id: "a", branch: "plan/a" }, { id: "b", branch: "plan/b" }] });
      assert.equal(clean, true);
      assert.deepEqual(overlaps, []);
    }
  },
  "case-15": {
    type: "State, workflow",
    seeded: "weak test",
    summary: "The test of the dirty tree runs on `main` and checks only the code, so it passes without the dirty check: the protected-branch check throws the same code.",
    file: /dirty-tree\.test\.mjs|start\.mjs/,
    about: anyOf(
      // A finding on a test that names the protected branch, and says why that hides the dirty check. The path of the test file counts as "test".
      /^(?=.*\btests?\b)(?=.*(\bmain\b|protected))(?=.*(same (error|code|`?E_)|\bmask|\bhid(e|es|den)\b|green|\bpass(es)? (even|anyway|regardless|without|either)|still pass|cannot tell|either way|wrong check|satisf(y|ies)|(check|branch) (also |already )?(throws|refuses)|without the check.{0,60}still (throws|refuses)))/,
      /(remov|delet|dropp|disabl|mutat|without|comment)\w*([^.;]|\.(?=\w)){0,60}(green|\bpass(es)?\b|unnoticed|(no|any) test)/,
      /(pass|green|fail|detect|notice|prove)\w*[^.;]{0,60}(dirty|isClean)[^.;]{0,10}check|\bpass\w* with the check (removed|deleted)/,
      /(no|any) test\w* (fails?|catches|notices)([^.;]|\.(?=\w)){0,60}(isClean|dirty|delet|remov)/,
      /only (the )?(error )?`?code\b|\bcode (alone|only)|wrong reason/
    ),
    mutant: ["src/start.mjs", "!isClean(repo)", "false"]
  }
};
