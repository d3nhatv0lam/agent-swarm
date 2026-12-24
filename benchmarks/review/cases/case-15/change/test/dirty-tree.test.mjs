import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { start } from "../src/start.mjs";
import { makeRepo, run, snapshot, tempDir, writeFiles } from "./helpers.mjs";

test("a tree with changes is refused, and the changes stay", (t) => {
  const dir = tempDir(t);
  for (const [file, staged] of [["README.md", false], ["README.md", true], ["notes.txt", false]]) {
    const repo = makeRepo(dir, { branch: "main" });
    writeFiles(repo, { [file]: "my work" });
    if (staged) run(repo, "add", file);
    const before = snapshot(repo);
    assert.throws(() => start({ repo, config: {}, runId: "run-1" }), { code: "E_BAD_BASE" });
    assert.deepEqual(snapshot(repo), before);
    assert.equal(fs.readFileSync(path.join(repo, file), "utf8"), "my work");
  }
});

test("ignored files do not count as changes", (t) => {
  const repo = makeRepo(tempDir(t), { files: { "README.md": "app", ".gitignore": "build/\n" } });
  writeFiles(repo, { "build/app.js": "app" });
  assert.deepEqual(start({ repo, config: {}, runId: "run-1" }), { runId: "run-1", base: run(repo, "rev-parse", "HEAD") });
});
