import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_ITEMS, promoteBundle, resolveInstallDest, runCli } from "../scripts/self-update.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repoRoot, "scripts", "self-update.mjs");

function realTempDir(t, prefix) {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync.native(raw);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function makeBundleRepo(t, { withGit = false, dirty = false, status = null, mutate = null } = {}) {
  const root = realTempDir(t, "swarm-selfupd-src-");
  writeTree(root, {
    "plugin.json": JSON.stringify({ name: "agent-swarm", version: "2.1.0" }, null, 2),
    "hooks.json": JSON.stringify({ "swarm-tool-governance": { enabled: true } }, null, 2),
    "models.json": JSON.stringify({ schema: "d3n-swarm/models@1" }, null, 2),
    "agents/code-agent.md": "---\nname: code-agent\n---\n# Code\n",
    "rules/AGENTS.md": "# Rules\n",
    "scripts/swarm.mjs": "export const ok = true;\n",
    "spec/SWARM_SPEC.md": "# Spec\n",
    "skills/d3n-plan-intake/SKILL.md": "---\nname: d3n-plan-intake\ndescription: demo\n---\n",
    ".gitignore": ".swarm/\n.agents/plugins/agent-swarm/\n",
    "tests/sample.test.mjs": "// excluded from bundle\n",
    "pilot-task/brief.md": "# excluded from bundle\n",
    "docs/plans/demo.md": "# excluded from bundle\n",
    "README.md": "# excluded from bundle\n"
  });
  if (status === "ACTIVE") {
    writeTree(root, {
      ".swarm/current/run.json": "{}\n"
    });
  }
  if (typeof mutate === "function") {
    mutate(root);
  }
  if (withGit) {
    const init = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(init.status, 0, init.stderr);
    const add = spawnSync("git", ["add", "."], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(add.status, 0, add.stderr);
    const commit = spawnSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "seed"],
      { cwd: root, encoding: "utf8", windowsHide: true }
    );
    assert.equal(commit.status, 0, commit.stderr);
    if (dirty) {
      fs.writeFileSync(path.join(root, "README.md"), "# dirty working tree\n");
    }
  }
  return root;
}

function captureSelfUpdateCli(args, opts = {}) {
  let stdout = "";
  let stderr = "";
  const code = runCli(args, {
    stdout: { write: (s) => { stdout += String(s); } },
    stderr: { write: (s) => { stderr += String(s); } },
    ...opts
  });
  return { status: code, stdout, stderr };
}

function runSubprocess(args) {
  return spawnSync(process.execPath, ["--throw-deprecation", cli, ...args], {
    encoding: "utf8",
    windowsHide: true
  });
}

function makeSentinelDest(t) {
  const parent = realTempDir(t, "swarm-selfupd-sent-");
  const dest = path.join(parent, "dest");
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "sentinel.txt"), "untouched");
  return { parent, dest };
}

function assertSentinelUntouched(dest, parent) {
  assert.deepEqual(fs.readdirSync(dest), ["sentinel.txt"]);
  assert.equal(fs.readFileSync(path.join(dest, "sentinel.txt"), "utf8"), "untouched");
  assert.deepEqual(
    fs.readdirSync(parent).filter((n) => n.startsWith("dest.stage.") || n.startsWith("dest.prev.")),
    []
  );
}

test("TC-04: BUNDLE_ITEMS and promoteBundle / CLI --dest --skip-tests --json copy strictly 8 items + .installed-meta.json, record git provenance, and replace cleanly", (t) => {
  assert.equal(BUNDLE_ITEMS.length, 8);
  assert.equal(Object.isFrozen(BUNDLE_ITEMS), true);
  assert.deepEqual(BUNDLE_ITEMS, [
    "plugin.json",
    "hooks.json",
    "models.json",
    "agents",
    "rules",
    "scripts",
    "spec",
    "skills"
  ]);

  const cleanGitRepo = makeBundleRepo(t, { withGit: true, dirty: false, status: "CLOSED" });
  const destParent = realTempDir(t, "swarm-selfupd-dst-");
  const destDir = path.join(destParent, "installed-bundle");

  // 1) Subprocess CLI with --skip-tests --json on clean git repo.
  const sub = runSubprocess(["--repo", cleanGitRepo, "--dest", destDir, "--skip-tests", "--json"]);
  assert.equal(sub.status, 0, sub.stderr);
  const json = JSON.parse(sub.stdout);
  assert.equal(json.ok, true);
  assert.equal(json.dryRun, false);
  assert.equal(json.target, "custom");
  assert.equal(json.repoRoot, cleanGitRepo);
  assert.equal(json.dest, destDir);
  assert.equal(json.version, "2.1.0");
  assert.match(json.gitCommit, /^[0-9a-f]{40}$/);
  assert.equal(json.gitDirty, false);
  assert.equal(json.testsRan, false);
  assert.equal(json.items.length, 8);
  assert.deepEqual(json.items, [...BUNDLE_ITEMS]);
  assert.equal(json.error, null);

  assert.deepEqual(fs.readdirSync(destDir).sort(), [...BUNDLE_ITEMS, ".installed-meta.json"].sort());
  for (const excluded of [".git", ".swarm", "tests", "pilot-task", "docs", "README.md"]) {
    assert.equal(fs.existsSync(path.join(destDir, excluded)), false, `${excluded} must not be copied`);
  }

  const meta = JSON.parse(fs.readFileSync(path.join(destDir, ".installed-meta.json"), "utf8"));
  assert.equal(meta.name, "agent-swarm");
  assert.equal(meta.version, "2.1.0");
  assert.equal(meta.gitCommit, json.gitCommit);
  assert.equal(meta.gitDirty, false);
  assert.equal(meta.sourceRepo, cleanGitRepo);
  assert.equal(meta.target, "custom");
  assert.equal(Number.isNaN(Date.parse(meta.installedAt)), false);

  // 2) Dirty git repo + injected passing runTests stub.
  const dirtyGitRepo = makeBundleRepo(t, { withGit: true, dirty: true });
  const dirtyDest = path.join(destParent, "dirty-bundle");
  let testCalls = 0;
  const dirtyRes = promoteBundle({
    repoRoot: dirtyGitRepo,
    dest: dirtyDest,
    runTests: (rootArg) => {
      testCalls++;
      assert.equal(rootArg, dirtyGitRepo);
      return { ok: true, status: 0, output: "ok" };
    }
  });
  assert.equal(testCalls, 1);
  assert.equal(dirtyRes.ok, true);
  assert.equal(dirtyRes.testsRan, true);
  assert.match(dirtyRes.gitCommit, /^[0-9a-f]{40}$/);
  assert.equal(dirtyRes.gitDirty, true);

  // 3) Non-git copy records gitCommit: null and gitDirty: false.
  const nonGitRepo = makeBundleRepo(t, { withGit: false });
  const nonGitDest = path.join(destParent, "nongit-bundle");
  const nonGitRes = promoteBundle({ repoRoot: nonGitRepo, dest: nonGitDest, skipTests: true });
  assert.equal(nonGitRes.ok, true);
  assert.equal(nonGitRes.gitCommit, null);
  assert.equal(nonGitRes.gitDirty, false);

  // 4) Re-run cleanly replaces existing destination with zero leftover .stage.* or .prev.* directories.
  fs.writeFileSync(path.join(destDir, "stale-old-file.txt"), "remove me");
  fs.writeFileSync(
    path.join(cleanGitRepo, "plugin.json"),
    JSON.stringify({ name: "agent-swarm", version: "2.1.1" }, null, 2)
  );
  const rerun = runSubprocess(["--repo", cleanGitRepo, "--dest", destDir, "--skip-tests", "--json"]);
  assert.equal(rerun.status, 0, rerun.stderr);
  const rerunJson = JSON.parse(rerun.stdout);
  assert.equal(rerunJson.version, "2.1.1");
  assert.equal(rerunJson.gitDirty, true);
  assert.equal(fs.existsSync(path.join(destDir, "stale-old-file.txt")), false);
  assert.deepEqual(
    fs.readdirSync(destParent).filter((n) => /\.stage\.|\.prev\./.test(n)),
    []
  );
});

test("TC-05: self-update.mjs --dry-run --json exits 0 with dryRun: true, testsRan: false without creating or modifying dest", (t) => {
  const src = makeBundleRepo(t, { withGit: true });
  const parent = realTempDir(t, "swarm-selfupd-dry-");
  const missingDest = path.join(parent, "never-created");

  const sub = runSubprocess(["--repo", src, "--dest", missingDest, "--dry-run", "--json"]);
  assert.equal(sub.status, 0, sub.stderr);
  const out = JSON.parse(sub.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.dryRun, true);
  assert.equal(out.testsRan, false);
  assert.equal(out.version, "2.1.0");
  assert.deepEqual(out.items, [...BUNDLE_ITEMS]);
  assert.equal(fs.existsSync(missingDest), false);
  assert.deepEqual(fs.readdirSync(parent), []);

  const existingDest = path.join(parent, "existing");
  fs.mkdirSync(existingDest, { recursive: true });
  fs.writeFileSync(path.join(existingDest, "keep.txt"), "preserve");
  const dryDirect = promoteBundle({
    repoRoot: src,
    dest: existingDest,
    dryRun: true,
    runTests: () => {
      throw new Error("runTests must not execute during dryRun");
    }
  });
  assert.equal(dryDirect.ok, true);
  assert.equal(dryDirect.dryRun, true);
  assert.equal(dryDirect.testsRan, false);
  assert.deepEqual(fs.readdirSync(existingDest), ["keep.txt"]);
  assert.equal(fs.readFileSync(path.join(existingDest, "keep.txt"), "utf8"), "preserve");
});

test("TC-06: self-update.mjs exits 2 without mutating dest on ACTIVE swarm, dest boundary violations (incl. junction/symlink), bad manifests, escaping/dangling symlinks, or failing runTests", (t) => {
  // 1) Active swarm lock (Gate 2)
  const activeRepo = makeBundleRepo(t, { status: "ACTIVE" });
  const { parent: pActive, dest: dActive } = makeSentinelDest(t);
  const activeSub = runSubprocess(["--repo", activeRepo, "--dest", dActive, "--skip-tests", "--json"]);
  assert.equal(activeSub.status, 2);
  const activeJson = JSON.parse(activeSub.stdout);
  assert.equal(activeJson.ok, false);
  assert.match(activeJson.error, /\.swarm\/current|active/i);
  assertSentinelUntouched(dActive, pActive);

  // 2) Destination boundary violations (Gate 1): repoRoot, ancestor of repoRoot, <repoRoot>/scripts, custom inside repoRoot
  const cleanRepo = makeBundleRepo(t, { status: "CLOSED" });
  for (const badDest of [
    cleanRepo,
    path.dirname(cleanRepo),
    path.join(cleanRepo, "scripts"),
    path.join(cleanRepo, ".agents", "plugins", "other")
  ]) {
    const r = runSubprocess(["--repo", cleanRepo, "--dest", badDest, "--skip-tests", "--json"]);
    assert.equal(r.status, 2, `badDest=${badDest}`);
    assert.equal(JSON.parse(r.stdout).ok, false);
  }
  assert.equal(fs.existsSync(path.join(cleanRepo, "scripts", ".installed-meta.json")), false);

  // Windows directory junction --dest pointing into repoRoot
  const juncParent = realTempDir(t, "swarm-selfupd-junc-");
  const juncDest = path.join(juncParent, "link-to-scripts");
  let hasDestJunction = false;
  try {
    fs.symlinkSync(path.join(cleanRepo, "scripts"), juncDest, "junction");
    hasDestJunction = true;
  } catch {}
  if (hasDestJunction) {
    const jr = promoteBundle({ repoRoot: cleanRepo, dest: juncDest, skipTests: true });
    assert.equal(jr.ok, false);
    assert.equal(fs.existsSync(path.join(cleanRepo, "scripts", ".installed-meta.json")), false);
  }

  // Directory symlink --dest pointing into repoRoot (skip gracefully if OS denies symlink privilege)
  const symDest = path.join(juncParent, "sym-to-scripts");
  let hasDestSymlink = false;
  try {
    fs.symlinkSync(path.join(cleanRepo, "scripts"), symDest, "dir");
    hasDestSymlink = true;
  } catch (err) {
    if (!["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) throw err;
  }
  if (hasDestSymlink) {
    const sr = promoteBundle({ repoRoot: cleanRepo, dest: symDest, skipTests: true });
    assert.equal(sr.ok, false);
    assert.equal(fs.existsSync(path.join(cleanRepo, "scripts", ".installed-meta.json")), false);
  }

  // 3) Missing BUNDLE_ITEMS and missing / malformed / non-object JSON manifests (Gate 3)
  const manifestMutations = [
    ["missing skills directory", (r) => fs.rmSync(path.join(r, "skills"), { recursive: true, force: true })],
    ["missing plugin.json", (r) => fs.rmSync(path.join(r, "plugin.json"))],
    ["malformed plugin.json", (r) => fs.writeFileSync(path.join(r, "plugin.json"), "{broken")],
    ["array models.json", (r) => fs.writeFileSync(path.join(r, "models.json"), "[]")],
    ["plugin.json missing version", (r) => fs.writeFileSync(path.join(r, "plugin.json"), JSON.stringify({ name: "agent-swarm" }))]
  ];
  for (const [label, mutator] of manifestMutations) {
    const brokenRepo = makeBundleRepo(t, { mutate: mutator });
    const { parent: mp, dest: md } = makeSentinelDest(t);
    const res = promoteBundle({ repoRoot: brokenRepo, dest: md, skipTests: true });
    assert.equal(res.ok, false, label);
    assertSentinelUntouched(md, mp);
  }

  // 4) Escaping junction / escaping file symlink / dangling symlink inside BUNDLE_ITEMS (Gate 3)
  const outsideDir = realTempDir(t, "swarm-selfupd-outside-");
  const outsideFile = path.join(outsideDir, "secret.txt");
  fs.writeFileSync(outsideFile, "secret");

  const escJunctionRepo = makeBundleRepo(t);
  let hasInnerJunction = false;
  try {
    fs.symlinkSync(outsideDir, path.join(escJunctionRepo, "scripts", "escape-junc"), "junction");
    hasInnerJunction = true;
  } catch {}
  if (hasInnerJunction) {
    const { parent: jp, dest: jd } = makeSentinelDest(t);
    const res = promoteBundle({ repoRoot: escJunctionRepo, dest: jd, skipTests: true });
    assert.equal(res.ok, false, "escaping junction inside BUNDLE_ITEMS must fail");
    assertSentinelUntouched(jd, jp);
  }

  const escSymlinkRepo = makeBundleRepo(t);
  let hasInnerSymlink = false;
  try {
    fs.symlinkSync(outsideFile, path.join(escSymlinkRepo, "scripts", "escape.mjs"));
    hasInnerSymlink = true;
  } catch (err) {
    if (!["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) throw err;
  }
  if (hasInnerSymlink) {
    const { parent: sp, dest: sd } = makeSentinelDest(t);
    const res = promoteBundle({ repoRoot: escSymlinkRepo, dest: sd, skipTests: true });
    assert.equal(res.ok, false, "escaping symlink inside BUNDLE_ITEMS must fail");
    assertSentinelUntouched(sd, sp);
  }

  const danglingRepo = makeBundleRepo(t);
  let hasDangling = false;
  try {
    fs.symlinkSync(path.join(danglingRepo, "scripts", "missing-target.mjs"), path.join(danglingRepo, "scripts", "dangling.mjs"));
    hasDangling = true;
  } catch (err) {
    if (!["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) throw err;
  }
  if (hasDangling) {
    const { parent: dp, dest: dd } = makeSentinelDest(t);
    const res = promoteBundle({ repoRoot: danglingRepo, dest: dd, skipTests: true });
    assert.equal(res.ok, false, "dangling symlink inside BUNDLE_ITEMS must fail");
    assertSentinelUntouched(dd, dp);
  }

  // In-repo symlinks/junctions inside BUNDLE_ITEMS targeting non-bundle repo dirs (.swarm / tests) must fail
  const innerNonBundleJuncRepo = makeBundleRepo(t, { status: "CLOSED" });
  fs.mkdirSync(path.join(innerNonBundleJuncRepo, ".swarm"), { recursive: true });
  let hasNonBundleJunc = false;
  try {
    fs.symlinkSync(path.join(innerNonBundleJuncRepo, ".swarm"), path.join(innerNonBundleJuncRepo, "scripts", "swarm-junc"), "junction");
    hasNonBundleJunc = true;
  } catch (err) {
    if (!["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) throw err;
  }
  if (hasNonBundleJunc) {
    const { parent: nbp, dest: nbd } = makeSentinelDest(t);
    const res = promoteBundle({ repoRoot: innerNonBundleJuncRepo, dest: nbd, skipTests: true });
    assert.equal(res.ok, false, "junction inside BUNDLE_ITEMS targeting ../.swarm must fail");
    assert.match(res.error, /BUNDLE_ITEMS/i);
    assert.equal(runSubprocess(["--repo", innerNonBundleJuncRepo, "--dest", nbd, "--skip-tests", "--json"]).status, 2);
    assertSentinelUntouched(nbd, nbp);
  }

  const innerNonBundleSymRepo = makeBundleRepo(t, { status: "CLOSED" });
  let hasNonBundleSym = false;
  try {
    fs.symlinkSync(path.join("..", "tests", "sample.test.mjs"), path.join(innerNonBundleSymRepo, "scripts", "leak-test.mjs"));
    hasNonBundleSym = true;
  } catch (err) {
    if (!["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) throw err;
  }
  if (hasNonBundleSym) {
    const { parent: nsp, dest: nsd } = makeSentinelDest(t);
    const res = promoteBundle({ repoRoot: innerNonBundleSymRepo, dest: nsd, skipTests: true });
    assert.equal(res.ok, false, "symlink inside BUNDLE_ITEMS targeting ../tests must fail");
    assert.match(res.error, /BUNDLE_ITEMS/i);
    assert.equal(runSubprocess(["--repo", innerNonBundleSymRepo, "--dest", nsd, "--skip-tests", "--json"]).status, 2);
    assertSentinelUntouched(nsd, nsp);
  }

  // 5) Failing runTests stub (Gate 4) -> exit 2 without touching destination
  const { parent: tp, dest: td } = makeSentinelDest(t);
  const failedCli = captureSelfUpdateCli(["--repo", cleanRepo, "--dest", td, "--json"], {
    runTests: () => ({ ok: false, status: 1, output: "1 test failed" })
  });
  assert.equal(failedCli.status, 2);
  const failedJson = JSON.parse(failedCli.stdout);
  assert.equal(failedJson.ok, false);
  assert.equal(failedJson.testsRan, true);
  assertSentinelUntouched(td, tp);
});

test("TC-07: resolveInstallDest and self-update CLI resolve --target global and --dest, and exit 1 on unknown flags or invalid --target", (t) => {
  const src = makeBundleRepo(t, { withGit: true });
  const fakeHome = realTempDir(t, "swarm-selfupd-home-");
  const customDir = path.join(fakeHome, "custom-dest");

  assert.deepEqual(resolveInstallDest({ target: "global", homeDir: fakeHome }), {
    target: "global",
    dest: path.join(fakeHome, ".gemini", "config", "plugins", "agent-swarm")
  });
  assert.deepEqual(resolveInstallDest({ target: "global", dest: customDir, homeDir: fakeHome }), {
    target: "custom",
    dest: path.resolve(customDir)
  });
  assert.throws(() => resolveInstallDest({ target: "bogus" }), /Invalid --target/);
  assert.throws(() => resolveInstallDest({ dest: "   " }), /Invalid empty --dest/);

  const globalRes = captureSelfUpdateCli(["--repo", src, "--target", "global", "--json"], {
    homeDir: fakeHome,
    runTests: () => ({ ok: true, status: 0, output: "" })
  });
  assert.equal(globalRes.status, 0, globalRes.stderr);
  const globalJson = JSON.parse(globalRes.stdout);
  assert.equal(globalJson.target, "global");
  assert.equal(globalJson.dest, path.join(fakeHome, ".gemini", "config", "plugins", "agent-swarm"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(globalJson.dest, ".installed-meta.json"), "utf8")).target, "global");

  const inRepoDest = path.join(src, ".agents", "plugins", "agent-swarm");
  const inRepoSub = runSubprocess(["--repo", src, "--dest", inRepoDest, "--skip-tests", "--json"]);
  assert.equal(inRepoSub.status, 0, inRepoSub.stderr);
  const inRepoJson = JSON.parse(inRepoSub.stdout);
  assert.equal(inRepoJson.target, "custom");
  assert.equal(inRepoJson.dest, inRepoDest);
  assert.equal(JSON.parse(fs.readFileSync(path.join(inRepoDest, ".installed-meta.json"), "utf8")).target, "custom");

  for (const invalidArgs of [
    ["--repo", src, "--bogus", "--skip-tests"],
    ["--repo", src, "positional-arg", "--skip-tests"],
    ["--repo", src, "--target", "bogus", "--skip-tests"],
    ["--repo"],
    ["--target"],
    ["--dest"],
    ["--repo", "--skip-tests"],
    ["--repo", path.join(src, "does-not-exist"), "--skip-tests"]
  ]) {
    const direct = captureSelfUpdateCli(invalidArgs, { homeDir: fakeHome });
    assert.equal(direct.status, 1, `runCli ${invalidArgs.join(" ")}`);
    assert.ok(direct.stderr.length > 0, `runCli stderr ${invalidArgs.join(" ")}`);

    const sub = runSubprocess(invalidArgs);
    assert.equal(sub.status, 1, `subprocess ${invalidArgs.join(" ")}`);
    assert.ok(sub.stderr.length > 0, `subprocess stderr ${invalidArgs.join(" ")}`);
  }
});

test("AC-5 / TC-07 (installer runs): --target local without --dest exits 1, writes nothing and names agent-swarm --local", (t) => {
  const src = makeBundleRepo(t);
  const home = realTempDir(t, "swarm-selfupd-nolocal-");
  const before = fs.readdirSync(src).sort();
  for (const extra of [[], ["--json"], ["--dry-run"], ["--dry-run", "--json"]]) {
    const args = ["--repo", src, "--target", "local", "--skip-tests", ...extra];
    const sub = runSubprocess(args);
    for (const res of [captureSelfUpdateCli(args, { homeDir: home }), sub]) {
      assert.equal(res.status, 1, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      assert.match(`${res.stdout}${res.stderr}`, /agent-swarm --local/);
    }
  }
  assert.throws(() => resolveInstallDest({ target: "local", homeDir: home }), /agent-swarm --local/);
  assert.deepEqual(fs.readdirSync(src).sort(), before);
  assert.equal(fs.existsSync(path.join(src, ".agents")), false);
  assert.deepEqual(fs.readdirSync(home), []);

  // The nearest accepted call: the same target with a --dest.
  const dest = path.join(home, "bundle");
  assert.deepEqual(resolveInstallDest({ target: "local", dest, homeDir: home }), { target: "custom", dest });
  const custom = captureSelfUpdateCli(["--repo", src, "--target", "local", "--dest", dest, "--skip-tests", "--json"], { homeDir: home });
  assert.equal(custom.status, 0, custom.stderr);
  assert.deepEqual([JSON.parse(custom.stdout).target, JSON.parse(custom.stdout).dest], ["custom", dest]);
  assert.equal(fs.existsSync(path.join(dest, "scripts", "swarm.mjs")), true);

  const usage = captureSelfUpdateCli(["--bogus"], { homeDir: home });
  assert.match(usage.stderr, /^Usage: self-update .*--target /);
  assert.doesNotMatch(usage.stderr, /\blocal\b/, "the usage text must not offer local");
});

test("Windows live-watched destination fallback: promoteBundle succeeds when open fs.watch handles block directory rename", (t) => {
  const src = makeBundleRepo(t, { withGit: true });
  const parent = realTempDir(t, "swarm-selfupd-watch-");
  const watchedDest = path.join(parent, "agent-swarm");

  const initial = promoteBundle({ repoRoot: src, dest: watchedDest, skipTests: true });
  assert.equal(initial.ok, true, initial.error ?? "");
  fs.writeFileSync(path.join(watchedDest, "stale-watched-file.txt"), "remove me");

  const rootWatcher = fs.watch(watchedDest);
  const subWatcher = fs.watch(path.join(watchedDest, "agents"));
  t.after(() => {
    rootWatcher.close();
    subWatcher.close();
  });

  fs.writeFileSync(path.join(src, "plugin.json"), JSON.stringify({ name: "agent-swarm", version: "2.1.2" }, null, 2));
  const updated = promoteBundle({ repoRoot: src, dest: watchedDest, skipTests: true });
  assert.equal(updated.ok, true, updated.error ?? "");
  assert.equal(updated.version, "2.1.2");
  assert.equal(fs.existsSync(path.join(watchedDest, "stale-watched-file.txt")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(watchedDest, "plugin.json"), "utf8")).version, "2.1.2");
  assert.deepEqual(
    fs.readdirSync(parent).filter((n) => /\.stage\.|\.prev\./.test(n)),
    []
  );
});
