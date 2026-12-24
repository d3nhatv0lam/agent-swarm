import assert from "node:assert/strict";
import { test } from "node:test";
import { pushDecision } from "../src/push-guard.mjs";
import { makeRepo, run, tempDir } from "./helpers.mjs";

const config = { defaultBranch: "develop", publish: { protectedBranches: ["release/*", "v1.0"] } };

/** The verdict of `git push <words>`, or null when the push may go on. */
function push(repo, words, settings = config) {
  const decision = pushDecision(["git", "push", ...words], { repo, config: settings });
  if (decision === null) return null;
  assert.deepEqual(Object.keys(decision).sort(), ["reason", "verdict"]);
  assert.match(decision.reason, /\S/);
  return decision.verdict;
}

test("other commands are not judged", (t) => {
  const repo = makeRepo(tempDir(t), { branch: "main" });
  for (const argv of [["git", "status"], ["git", "commit", "-m", "push"], ["npm", "test"], ["npm", "push"], ["git", "-C", "push", "status"]]) {
    assert.equal(pushDecision(argv, { repo, config }), null, argv.join(" "));
  }
});

test("a push without a branch name takes the branch that is checked out", (t) => {
  const dir = tempDir(t);
  for (const [branch, verdict] of [
    ["feat/work", null],
    ["release", null],
    ["main", "deny"],
    ["master", "deny"],
    ["develop", "deny"],
    ["release/1.0", "deny"]
  ]) {
    const repo = makeRepo(dir, { branch });
    assert.equal(push(repo, []), verdict, `git push on ${branch}`);
    assert.equal(push(repo, ["origin"]), verdict, `git push origin on ${branch}`);
    assert.equal(push(repo, ["main"]), verdict, `git push to a remote named main on ${branch}`);
  }
});

test("a named target counts, not the branch that is checked out", (t) => {
  const dir = tempDir(t);
  const repo = makeRepo(dir);
  for (const [words, verdict] of [
    [["feat/a"], null],
    [["feat/a", "feat/b"], null],
    [["feat/a:feat/b"], null],
    [["refs/heads/feat/a"], null],
    [["feat/a:refs/heads/feat/b"], null],
    [["main:feat/b"], null],
    [["release/1.0:feat/b"], null],
    [["release/1.0/fix"], null],
    [["v1x0"], null],
    [["main"], "deny"],
    [["master"], "deny"],
    [["develop"], "deny"],
    [["v1.0"], "deny"],
    [["release/1.0"], "deny"],
    [["feat/a:main"], "deny"],
    [["feat/a:release/1.0"], "deny"],
    [["feat/a:refs/heads/main"], "deny"],
    [[":main"], "deny"],
    [["+main"], "deny"],
    [["feat/a", "release/1.0"], "deny"],
    [["release/1.0", "feat/a"], "deny"]
  ]) {
    assert.equal(push(repo, ["origin", ...words]), verdict, words.join(" "));
  }
  assert.equal(push(makeRepo(dir, { branch: "main" }), ["origin", "feat/a"]), null);
});

test("main and master are protected without any config", (t) => {
  const repo = makeRepo(tempDir(t));
  for (const settings of [{}, { publish: {} }, { publish: { protectedBranches: [] } }]) {
    assert.equal(push(repo, ["origin", "main"], settings), "deny");
    assert.equal(push(repo, ["origin", "master"], settings), "deny");
    assert.equal(push(repo, ["origin", "release/1.0"], settings), null);
  }
});

test("an entry of the protected branches is a name or a pattern", (t) => {
  const repo = makeRepo(tempDir(t));
  for (const [pattern, branch, verdict] of [
    ["release/*", "release/1.0", "deny"],
    ["release/*", "my/release/1.0", null],
    ["release/**", "release/1.0/fix", "deny"],
    ["**/stable", "app/web/stable", "deny"],
    ["v?", "v1", "deny"],
    ["v?", "v10", null],
    ["v?", "v", null],
    ["v?1", "v/1", null]
  ]) {
    assert.equal(push(repo, ["origin", branch], { publish: { protectedBranches: ["other", pattern] } }), verdict, `${pattern} and ${branch}`);
  }
});

test("a target that is not a plain branch name is denied", (t) => {
  const repo = makeRepo(tempDir(t));
  for (const target of ["HEAD", "@", "@{u}", "heads/main", "heads/feat/a", "refs/tags/v1", "refs/for/feat/a", "", "feat/a~1", "feat/a^", "feat/a..feat/b", "feat/*", "feat/?", "feat/[ab]", "feat a", "feat\\a"]) {
    assert.equal(push(repo, ["origin", target]), "deny", target);
    assert.equal(push(repo, ["origin", `feat/a:${target}`]), "deny", `feat/a:${target}`);
    assert.equal(push(repo, ["origin", "feat/a", target]), "deny", `feat/a ${target}`);
  }
});

test("a push with an option of git before it is denied", (t) => {
  const repo = makeRepo(tempDir(t));
  for (const options of [["-C", "dir"], ["-c", "a.b=c"], ["--git-dir", "dir"], ["--work-tree", "dir"], ["--namespace", "name"], ["--config-env", "a.b=C"], ["--attr-source", "HEAD"], ["--git-dir=dir"], ["--no-pager"], ["-P", "-C", "dir"]]) {
    assert.equal(pushDecision(["git", ...options, "push", "origin", "feat/a"], { repo, config })?.verdict, "deny", options.join(" "));
  }
});

test("a push that cannot be read is denied", (t) => {
  const repo = makeRepo(tempDir(t));
  for (const words of [["--all"], ["--mirror"], ["--force", "origin", "feat/a"], ["-u", "origin", "feat/a"], ["origin", "feat/a", "--tags"], ["origin", "a:b:c"], ["origin", "refs/heads/*"]]) {
    assert.equal(push(repo, words), "deny", words.join(" "));
  }
  assert.equal(pushDecision(["git", "-C", "../other", "push", "origin", "feat/a"], { repo, config })?.verdict, "deny");

  run(repo, "checkout", "-q", "--detach");
  assert.equal(push(repo, []), "deny");
  assert.equal(push(repo, ["origin"]), "deny");
});

test("a tag with the name of the branch does not hide it", (t) => {
  const repo = makeRepo(tempDir(t), { branch: "main" });
  run(repo, "tag", "main");
  assert.equal(push(repo, []), "deny");
});

test("without an answer from git there is no verdict", (t) => {
  assert.throws(() => push(tempDir(t), []), { code: "E_GIT" });
});
