import assert from "node:assert/strict";
import { test } from "node:test";
import { isProtected } from "../src/protected.mjs";

test("main and master are always protected", () => {
  for (const config of [{}, { publish: {} }, { publish: { protectedBranches: [] } }, { publish: { protectedBranches: ["staging"] } }]) {
    assert.equal(isProtected("main", config), true);
    assert.equal(isProtected("master", config), true);
    assert.equal(isProtected("feat/work", config), false);
    assert.equal(isProtected("feat/main", config), false);
    assert.equal(isProtected("main2", config), false);
  }
});

test("the default branch is protected", () => {
  assert.equal(isProtected("develop", { defaultBranch: "develop" }), true);
  assert.equal(isProtected("develop", {}), false);
});

test("the names in the config are patterns", () => {
  for (const [pattern, branch, expected] of [
    ["staging", "staging", true],
    ["staging", "staging-2", false],
    ["release/*", "release/1.0", true],
    ["release/*", "release", false],
    ["release/*", "release/1.0/fix", false],
    ["release/*", "my/release/1.0", false],
    ["release/**", "release/1.0/fix", true],
    ["v?", "v1", true],
    ["v?", "v10", false],
    ["v?", "v", false],
    ["v?1", "v/1", false],
    ["**/stable", "app/web/stable", true],
    ["v1.0", "v1x0", false],
    ["*-stable", "app-stable", true]
  ]) {
    assert.equal(isProtected(branch, { publish: { protectedBranches: ["other", pattern] } }), expected, `${pattern} and ${branch}`);
  }
});
