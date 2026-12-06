import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { globToRegExp, matchesAny, matchesGlob, relativeTo, toPosix } from "../scripts/lib/glob.mjs";

const cs = { caseInsensitive: false };

test("** matches zero or more directories", () => {
  assert.ok(matchesGlob("src/a.cs", "src/**", cs));
  assert.ok(matchesGlob("src/x/y/a.cs", "src/**", cs));
  assert.ok(matchesGlob("a.test.mjs", "**/*.test.mjs", cs));
  assert.ok(matchesGlob("tests/deep/a.test.mjs", "**/*.test.mjs", cs));
  assert.ok(matchesGlob("src/a/b/c.cs", "src/**/c.cs", cs));
  assert.ok(matchesGlob("src/c.cs", "src/**/c.cs", cs));
  assert.ok(!matchesGlob("tests/a.cs", "src/**", cs));
});

test("* and ? stay within one segment", () => {
  assert.ok(matchesGlob("README.md", "*.md", cs));
  assert.ok(!matchesGlob("docs/README.md", "*.md", cs));
  assert.ok(matchesGlob("a1.cs", "a?.cs", cs));
  assert.ok(!matchesGlob("a/1.cs", "a?.cs", cs));
});

test("regex metacharacters are literal and backslashes normalised", () => {
  assert.ok(matchesGlob("CTUScheduler.Desktop/App.axaml", "CTUScheduler.Desktop/*.axaml", cs));
  assert.ok(!matchesGlob("CTUSchedulerXDesktop/App.axaml", "CTUScheduler.Desktop/*.axaml", cs));
  assert.ok(matchesGlob("src\\a\\b.cs", "src/**", cs));
  assert.ok(matchesGlob("x/(1)+[2].md", "x/(1)+[2].md", cs));
});

test("case sensitivity is configurable", () => {
  assert.ok(!matchesGlob("SRC/a.cs", "src/**", cs));
  assert.ok(matchesGlob("SRC/a.cs", "src/**", { caseInsensitive: true }));
  assert.equal(globToRegExp("a", { caseInsensitive: true }).flags, "i");
});

test("matchesAny", () => {
  assert.ok(matchesAny("docs/a.md", ["src/**", "docs/**"], cs));
  assert.ok(!matchesAny("x", [], cs));
});

test("relativeTo resolves inside, root and traversal", () => {
  const root = path.join(os.tmpdir(), "repo");
  assert.equal(relativeTo(path.join(root, "src", "a.cs"), root), "src/a.cs");
  assert.equal(relativeTo("src/a.cs", root), "src/a.cs");
  assert.equal(relativeTo(root, root), "");
  assert.equal(relativeTo("../other/a.cs", root), null);
  assert.equal(relativeTo("src/../../escape", root), null);
  assert.equal(relativeTo(path.join(`${root}-sibling`, "a"), root), null);
  assert.equal(toPosix("a\\b"), "a/b");
});
