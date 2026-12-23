import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { inspect } from "../../../scripts/lib/hook-rules.mjs";
import { UNKNOWN, pushTargets } from "../../../scripts/lib/publish.mjs";
import { budget, REPO_ROOT } from "../helpers.mjs";

describe("AC-1 / TC-01: hook-rules.mjs line budget, safety, groups, moved, writes, and pushTargets", () => {
  test("AC-1: scripts/lib/hook-rules.mjs has at most 300 lines", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "scripts", "lib", "hook-rules.mjs"), "utf8");
    const lines = src.replace(/\r?\n$/, "").split("\n").length;
    assert.ok(lines <= 300, `hook-rules.mjs has ${lines} lines (max 300)`);
  });

  test("AC-1 / TC-01: inspect() returns {hits, writes} arrays, never throws, and gives no hits on malformed or non-string input", () => {
    const inputs = [
      "",
      "   ",
      ";;",
      'echo "abc',
      "echo 'abc",
      "cat <<EOF\nrm -rf .swarm",
      "$(",
      "`",
      "\\",
      null,
      undefined,
      42,
      {},
      ["git", "push"]
    ];
    for (const input of inputs) {
      const res = inspect(input);
      assert.ok(Array.isArray(res?.hits), `hits must be an array for ${JSON.stringify(input)}`);
      assert.ok(Array.isArray(res?.writes), `writes must be an array for ${JSON.stringify(input)}`);
      assert.equal(res.hits.length, 0, `expected 0 hits for ${JSON.stringify(input)}, got ${JSON.stringify(res.hits)}`);
    }
  });

  test("AC-1: inspect() produces each Contracts §2 group with expected argv", () => {
    const opts = { repoRoot: "/repo", protectedRoots: ["/opt/bundle"], cwd: "/repo" };
    const cases = [
      ["publish", "git push origin main", ["git", "push", "origin", "main"]],
      ["optIn", "AGENT_SWARM_ALLOW_PUBLISH=1 git push origin main", ["AGENT_SWARM_ALLOW_PUBLISH=1", "git", "push", "origin", "main"]],
      ["deploy", "terraform apply", ["terraform", "apply"]],
      ["deps", "npm install left-pad", ["npm", "install", "left-pad"]],
      ["history", "git commit -m x", ["git", "commit", "-m", "x"]],
      ["lose", "git reset --hard", ["git", "reset", "--hard"]],
      ["state", "rm -rf .swarm", ["rm", "-rf", ".swarm"]],
      ["bundle", "rm /opt/bundle/scripts/swarm.mjs", ["rm", "/opt/bundle/scripts/swarm.mjs"]],
      ["hookConfig", "rm .claude/settings.json", ["rm", ".claude/settings.json"]],
      ["publish", "npm stage publish", ["npm", "stage", "publish"]],
      ["publish", "npm stage approve abc", ["npm", "stage", "approve", "abc"]],
      ["installer", "node scripts/install.mjs", ["node", "scripts/install.mjs"]],
      ["installer", "d3n-swarm update", ["d3n-swarm", "update"]],
      ["installer", "d3n-swarm --json update", ["d3n-swarm", "--json", "update"]],
      ["installer", "node /b/scripts/swarm.mjs update", ["node", "/b/scripts/swarm.mjs", "update"]],
      ["installer", "node 'C:\\b\\scripts\\swarm.mjs' update", ["node", "C:\\b\\scripts\\swarm.mjs", "update"]]
    ];

    for (const [group, command, expectedArgv] of cases) {
      const { hits } = inspect(command, opts);
      const hit = hits.find((h) => h.group === group);
      assert.ok(hit, `expected group "${group}" for ${JSON.stringify(command)}, got ${JSON.stringify(hits)}`);
      assert.deepEqual(hit.argv, expectedArgv, `argv mismatch for group "${group}" on ${JSON.stringify(command)}`);
    }

    for (const command of ["npm stage list", "d3n-swarm status", "d3n-swarm task done update", "d3n-swarm update --help"]) {
      assert.deepEqual(inspect(command, opts).hits, [], command);
    }

    const launched = inspect("sudo FOO=1 git push origin main", opts);
    const pushHit = launched.hits.find((h) => h.group === "publish");
    assert.ok(pushHit, "expected publish hit after sudo and NAME=value");
    assert.deepEqual(pushHit.argv, ["git", "push", "origin", "main"]);
  });

  test("AC-1: moved flag is true after directory/branch changes and false before or after file checkout", () => {
    const cases = [
      ["cd src && git push", true],
      ["pushd src && git push", true],
      ["popd && git push", true],
      ["git checkout main && git push", true],
      ["git switch main && git push", true],
      ["gh pr checkout 12 && git push", true],
      ["(cd src && npm test) && git push", true],
      ['echo "$(cd src && pwd)" && git push', true],
      ['bash -c "cd src && git push"', true],
      ["git push && cd src", false],
      ["git checkout -- README.md && git push", false]
    ];

    for (const [command, expectedMoved] of cases) {
      const { hits } = inspect(command);
      const pushHit = hits.find((h) => h.group === "publish");
      assert.ok(pushHit, `expected publish hit for ${JSON.stringify(command)}`);
      assert.equal(Boolean(pushHit.moved), expectedMoved, `moved mismatch for ${JSON.stringify(command)}`);
    }
  });

  test("AC-1: inspect() collects write targets accurately", () => {
    const cases = [
      ["echo x > a.txt", ["a.txt"]],
      ["cmd 2>&1", []],
      ["cp a b", ["b"]],
      ["tee x y", ["x", "y"]],
      ["sed -i s/a/b/ f.js", ["f.js"]],
      ["git rm --cached f", []]
    ];

    for (const [command, expectedWrites] of cases) {
      const { writes } = inspect(command);
      assert.deepEqual(writes, expectedWrites, `writes mismatch for ${JSON.stringify(command)}`);
    }
  });

  test("AC-1: pushTargets() parses branch names, refspecs, tags, and variables", () => {
    const cases = [
      ["bare push with branch", ["git", "push"], () => "feat/x", ["feat/x"]],
      ["bare push with null branch", ["git", "push"], () => null, [UNKNOWN]],
      ["explicit HEAD with branch", ["git", "push", "origin", "HEAD"], () => "main", ["main"]],
      ["explicit HEAD with null branch", ["git", "push", "origin", "HEAD"], () => null, [UNKNOWN]],
      ["force refspec +main", ["git", "push", "origin", "+main"], () => "feat/x", ["main"]],
      ["src:dst refspec a:main", ["git", "push", "origin", "a:main"], () => "feat/x", ["main"]],
      ["refs/heads/x", ["git", "push", "origin", "refs/heads/x"], () => "feat/x", ["x"]],
      ["--tags flag", ["git", "push", "origin", "--tags"], () => "feat/x", [UNKNOWN]],
      ["version tag v1.2.0", ["git", "push", "origin", "v1.2.0"], () => "feat/x", [UNKNOWN]],
      ["variable target $B", ["git", "push", "origin", "$B"], () => "feat/x", [UNKNOWN]]
    ];

    for (const [label, argv, branch, expected] of cases) {
      const actual = pushTargets(argv, { branch });
      assert.deepEqual(actual, new Set(expected), `pushTargets mismatch for ${label}`);
    }
  });
});

describe("AC-8 / TC-04: inspect() 100 KB scale timing budget (<= 100 ms best of 3)", () => {
  const scaleCases = [
    ["100 KB heredoc", `cat <<'EOF'\n${"a".repeat(100_000)}\nEOF`],
    ["200 segments", Array.from({ length: 200 }, (_, i) => `echo seg${i}`).join("; ")],
    ["100 KB of '('", "(".repeat(100_000)],
    ["100 KB of '$('", "$(".repeat(50_000)],
    ["100 KB of '`'", "`".repeat(100_000)],
    ["100 KB of '\"'", '"'.repeat(100_000)],
    ["100 KB of \"'\"", "'".repeat(100_000)],
    ["100 KB of '/'", "/".repeat(100_000)],
    ["perl - + 100 KB zeros", `perl -${"0".repeat(100_000)}`],
    ["100 KB of 'A=1 '", "A=1 ".repeat(25_000) + "ls"]
  ];

  for (const [label, command] of scaleCases) {
    test(`AC-8 / TC-04: ${label} runs in <= 100 ms (best of 3) without throwing`, () => {
      let bestMs = Infinity;
      for (let round = 0; round < 3; round++) {
        const t0 = performance.now();
        const res = inspect(command);
        const elapsed = performance.now() - t0;
        assert.ok(Array.isArray(res?.hits) && Array.isArray(res?.writes), `invalid result shape on ${label}`);
        if (elapsed < bestMs) bestMs = elapsed;
      }
      assert.ok(bestMs <= budget(100), `${label}: best of 3 was ${bestMs.toFixed(1)} ms (budget <= ${budget(100)} ms)`);
    });
  }
});
