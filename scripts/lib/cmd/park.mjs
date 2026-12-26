/**
 * `d3n-swarm park`: with `autonomy: "full"`, puts a stuck plan aside. Its files go to a branch and the tree back to HEAD
 * (docs/specs/2026-12-25-autonomy-full/contracts.md, C-07). A repeated call finishes what a killed one began.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contractName, ensureBaseline, hashText, isFull, readBaseline, specRelOf, updateBaseline, writeHalt } from "../baseline.mjs";
import { readReviewVerdict } from "../evidence.mjs";
import { changedPaths, git, head } from "../git.mjs";
import { resolveRealPath } from "../glob.mjs";
import { specDirOf } from "../perm.mjs";
import { isClosed, parkedOutcome } from "../plancheck.mjs";
import { runArgv } from "../proc.mjs";
import { archiveRun, resolveRun, writeFileAtomicSync, writeRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags, readJsonCapped } from "./common.mjs";
import { loadActive, snapshotPlan } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const GITLINK = "160000";
const MAX_NAMED = 10;

export async function run(args = [], ctx = {}) {
  const { cwd = process.cwd(), now = () => new Date(), bundleRoot = DEFAULT_BUNDLE_ROOT, env = process.env, fs: fsOverride, sleep, spawn } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, {
      value: ["--reason", "--token"],
      bool: ["--json", "--needs-human"],
      allowEmpty: ["--token"],
      maxPositionals: 1
    });
    const paths = resolveRun(cwd, gitOpts);
    const { config } = readConfig(paths, { bundleRoot, fs: fsImpl });
    const c = { paths, bundleRoot, env, fs: fsImpl, gitOpts, now, sleep, config };
    const reason = flags.reason?.trim();
    const result = positionals[0]
      ? await parkWithoutRun(c, path.resolve(cwd, positionals[0]), reason)
      : await parkRun(c, { token: flags.token, reason, needsHuman: flags["needs-human"] });
    return { exitCode: 0, result: envelope(result) };
  } catch (err) {
    if (err instanceof SwarmError) return { exitCode: exitFor(err.code), result: envelope(err) };
    throw err;
  }
}

function requireFull(config) {
  if (isFull(config)) return;
  const text = 'park works only with autonomy "full"';
  fail("E_HUMAN_REQUIRED", { hint: `${text}; stop and tell the user instead` }, text);
}

function requireReason(reason) {
  if (!reason) fail("E_USAGE", { missing: "--reason" }, "Missing required --reason <text> flag");
}

const badState = (details, message) => fail("E_BAD_TASK_STATE", { ...details, hint: message }, message);

async function parkWithoutRun(c, planDir, reason) {
  const { paths } = c;
  requireFull(c.config);
  requireReason(reason);
  const real = resolveRealPath(planDir);
  const specDir = path.dirname(path.dirname(real));
  if (path.basename(path.dirname(real)) !== "plans" || !c.fs.existsSync(real) || !c.fs.statSync(real).isDirectory()) {
    fail("E_USAGE", { planDir }, `Not a plan folder: ${planDir}`);
  }
  const planId = path.basename(real);
  const plan = { planId, specDir, planRel: `${specRelOf(c, specDir)}/plans/${planId}` };
  if (c.fs.existsSync(paths.currentDir)) {
    fail("E_RUN_EXISTS", { currentDir: paths.currentDir, hint: "this checkout has a run: park it with d3n-swarm park --reason <text> --token <token>, or close it first" }, "A run exists in this checkout");
  }
  if (isClosed(specDir, planId, c.fs)) badState({ planId }, `plan "${planId}" is closed, so there is nothing to park`);
  const plansRel = path.posix.dirname(plan.planRel);
  const open = changedPaths(paths.repoRoot, head(paths.repoRoot, c.gitOpts), c.gitOpts).filter(
    (p) => p.startsWith(`${plansRel}/`) && /^[^/]+\/handover\.md$/.test(p.slice(plansRel.length + 1)) && !p.startsWith(`${plan.planRel}/`)
  );
  if (open.length > 0) {
    // `settle` commits one plan at a time and halts when it finds two
    badState({ open }, `the handover of another plan is not committed (${named(open)}): run d3n-swarm settle ${path.posix.dirname(plansRel)} first`);
  }

  await ensureBaseline(c, specDir);
  if (!parkedOutcome(specDir, planId, c.fs)) writeHandover(c, plan, [`Reason: ${reason}`, "", "The plan never ran, so there is no branch."]);
  const { parked } = await updateBaseline(c, specDir, (baseline) => {
    baseline.parked[planId] ??= { branch: null, reason };
  });
  return { parked: planId, branch: parked[planId].branch, handover: `${plan.planRel}/handover.md`, archived: null, warnings: [] };
}

async function parkRun(c, { token, reason, needsHuman }) {
  const { paths, bundleRoot } = c;
  const { run: found, snapshot } = loadActive(paths, token, { bundleRoot, fs: c.fs, allowParking: true });
  requireFull(c.config);
  if (!found.parking) {
    requireReason(reason);
    const running = found.tasks.filter((t) => t.state === "running").map((t) => t.id);
    if (running.length > 0) badState({ running }, `tasks are running: ${running.join(", ")}; wait for them or run d3n-swarm task fail first`);
    if (!found.escalated && !needsHuman) {
      badState({}, "the run was not escalated: run d3n-swarm escalate first, or pass --needs-human when only a human can help");
    }
  }
  const plan = {
    planId: found.planId,
    specDir: path.join(paths.repoRoot, specDirOf(found)),
    planRel: found.planDir,
    branch: `swarm-parked/${found.specId}/${found.runId}`
  };
  readBaseline(c, plan.specDir); // a damaged one must refuse before anything changes

  const tmp = c.fs.mkdtempSync(path.join(os.tmpdir(), "d3n-park-"));
  try {
    const w = workOf(c, plan, tmp);
    const saved = await saveFiles(c, w, plan, found, { reason, needsHuman });
    await restoreFiles(c, w, plan, saved);
    const warnings = await leaveHandover(c, plan, saved, await movedFiles(w, saved));
    await recordParked(c, plan, saved, snapshot);
    const archived = archiveRun(paths, {
      outcome: "parked",
      specId: saved.specId,
      runId: saved.runId,
      expectedRev: saved.rev,
      renameSync: c.fs.renameSync,
      now: c.now,
      bundleRoot
    });
    return { parked: plan.planId, branch: plan.branch, handover: `${plan.planRel}/handover.md`, archived, warnings };
  } finally {
    c.fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The git calls of one park. `tmp` holds the temporary index; every failed call is a halt. */
function workOf(c, plan, tmp) {
  const { repoRoot } = c.paths;
  const indexFile = path.join(tmp, "index");
  const base = head(repoRoot, c.gitOpts);
  const env = { ...process.env, LC_ALL: "C" }; // `tree` reads a warning

  const halt = async (reason) => {
    const stored = await writeHalt(c, plan.specDir, `park ${plan.planId}: ${reason}`);
    fail("E_SPEC_HALTED", stored, `park stopped: ${reason}`);
  };
  const call = (args, opts) => git(repoRoot, args, { ...c.gitOpts, env, ...opts });
  const errorOf = (res) => {
    const lines = String(res.stderr ?? "").split("\n").filter((l) => /^(error|fatal|warning: could not open directory)/.test(l));
    return (lines.join("; ") || String(res.error?.message ?? res.stderr ?? "").trim() || `exit code ${res.status}`).slice(0, 2000);
  };
  const out = async (what, args, opts) => {
    const res = call(args, opts);
    if (res.error || res.status !== 0) await halt(`${what}: ${errorOf(res)}`);
    return String(res.stdout);
  };

  return {
    base,
    halt,
    call,
    errorOf,
    out,
    indexFile,
    /** Writes the present files to the temporary index and returns its tree. `.swarm` stays as in HEAD. */
    async tree() {
      const what = "the files cannot be saved";
      await out(what, ["read-tree", base], { indexFile });
      const res = call(["add", "-A"], { indexFile });
      // git leaves out a folder that it cannot read and still answers 0
      if (res.error || res.status !== 0 || /^warning: could not open directory/m.test(res.stderr)) await halt(`${what}: ${errorOf(res)}`);
      await out(what, ["reset", "-q", base, "--", path.basename(c.paths.swarmDir)], { indexFile }); // git add refuses to exclude an ignored folder
      return (await out(what, ["write-tree"], { indexFile })).trim();
    },
    /** What differs from `a` to `b`: a map from path to `{ from, to }`, the modes; `000000` means missing. */
    async diff(a, b) {
      const parts = (await out("the files cannot be compared", ["diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", a, b])).split("\0");
      const changed = new Map();
      for (let i = 0; i + 1 < parts.length; i += 2) changed.set(parts[i + 1], { from: parts[i].slice(1, 7), to: parts[i].slice(8, 14) });
      return changed;
    }
  };
}

const named = (list) => list.slice(0, MAX_NAMED).join(", ") + (list.length > MAX_NAMED ? ` and ${list.length - MAX_NAMED} more` : "");

/** Steps 1 to 3: one commit with every changed file. Returns the run with `parking`. */
async function saveFiles(c, w, plan, found, { reason, needsHuman }) {
  const { paths, bundleRoot } = c;
  const ref = `refs/heads/${plan.branch}`;
  const tipRes = w.call(["rev-parse", "--verify", "--quiet", ref]);
  const tip = tipRes.status === 0 ? tipRes.stdout.trim() : null;
  let run = found;
  if (tip !== null && tip !== run.parking?.commit) await w.halt(`the branch ${plan.branch} already exists and holds something else; rename it`);
  if (tip !== null) return run;

  if (!run.parking) {
    const tree = await w.tree();
    const nested = [...(await w.diff(w.base, tree))].filter(([, { from, to }]) => to === GITLINK && from !== GITLINK).map(([p]) => p);
    if (nested.length > 0) await w.halt(`the files cannot be saved: a nested git repository in ${named(nested)}`);
    const commit = (await w.out("the files cannot be saved", ["commit-tree", tree, "-p", w.base, "-m", `chore: files of the parked run ${run.runId}`])).trim();
    ({ run } = writeRun(paths, { ...run, parking: { at: c.now().toISOString(), reason, needsHuman, commit } }, run.rev, { bundleRoot }));
  }

  const stopParking = () => {
    const { parking: _parking, ...rest } = run;
    writeRun(paths, rest, run.rev, { bundleRoot });
  };
  const { commit } = run.parking;
  const created = w.call(["update-ref", ref, commit, ""]); // "": only when it does not exist
  if (created.error || created.status !== 0) {
    stopParking();
    await w.halt(`the branch ${plan.branch} cannot be created: ${w.errorOf(created)}`);
  }
  const differs = [...(await w.diff(commit, await w.tree())).keys()];
  if (differs.length > 0) {
    // The branch goes first: left alone after a kill, it would block every later park.
    await w.out(`the branch ${plan.branch} cannot be deleted`, ["update-ref", "-d", ref, commit]);
    stopParking();
    badState({ changed: differs.slice(0, MAX_NAMED) }, `files changed while they were saved: ${named(differs)}; nothing was restored, so make sure that nobody writes and run park again`);
  }
  return run;
}

/** Step 4: the saved paths go back to HEAD, first in the index. Nothing that is in no commit is overwritten or deleted. */
async function restoreFiles(c, w, plan, run) {
  const { repoRoot } = c.paths;
  const { commit } = run.parking;
  const now = await w.tree();
  const unsaved = await w.diff(commit, now);
  const pending = await w.diff(w.base, now);
  const strange = [...unsaved.keys()].filter((p) => pending.has(p));

  const handover = `${plan.planRel}/handover.md`;
  const written = strange.includes(handover) && parkedOutcome(plan.specDir, plan.planId, c.fs); // by step 5 of an earlier call
  if (written) {
    strange.splice(strange.indexOf(handover), 1);
    pending.delete(handover);
  }
  if (strange.length > 0) await w.halt(`changed since they were saved in ${plan.branch}, so not restored: ${named(strange)}`);
  // The handover comes after the restore, so this happens only when someone brought files back.
  if (written && pending.size > 0) await w.halt(`changed after the restore: ${named([...pending.keys()])}`);
  const blocker = await ignoredInTheWay(c, w, [...pending].filter(([, { from }]) => from !== "000000").map(([p]) => p));
  if (blocker) await w.halt(`an ignored file, which is in no commit, is where a file of HEAD must go: ${blocker}`);

  const saved = [...(await w.diff(w.base, commit)).keys()];
  if (saved.length > 0) {
    const list = path.join(path.dirname(w.indexFile), "paths");
    c.fs.writeFileSync(list, saved.join("\0"));
    await w.out("the index cannot be restored", ["--literal-pathspecs", "reset", "-q", `--pathspec-from-file=${list}`, "--pathspec-file-nul", w.base]);
  }
  // The temporary index knows the state of every file, so git itself refuses one that changed in the meantime.
  if (pending.size > 0) await w.out("the files cannot be restored", ["read-tree", "-m", "-u", now, w.base], { indexFile: w.indexFile });
}

/** git overwrites ignored files without asking. Returns one that is where a path of `targets` belongs, else null. */
async function ignoredInTheWay(c, w, targets) {
  if (targets.length === 0) return null;
  const { repoRoot } = c.paths;
  const known = new Set((await w.out("the files cannot be listed", ["ls-files", "-z"], { indexFile: w.indexFile })).split("\0"));
  const statOf = (rel) => {
    try {
      return c.fs.lstatSync(path.join(repoRoot, rel));
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
      throw err;
    }
  };
  const unknownIn = (rel) => {
    for (const e of c.fs.readdirSync(path.join(repoRoot, rel), { withFileTypes: true })) {
      const child = `${rel}/${e.name}`;
      const hit = e.isDirectory() ? unknownIn(child) : known.has(child) ? null : child;
      if (hit) return hit;
    }
    return null;
  };
  for (const target of targets) {
    if (statOf(target)?.isDirectory()) {
      const hit = unknownIn(target);
      if (hit) return hit;
    }
    for (let dir = path.posix.dirname(target); dir !== "."; dir = path.posix.dirname(dir)) {
      const st = statOf(dir);
      if (st?.isDirectory()) break;
      if (st && !known.has(dir)) return dir;
    }
  }
  return null;
}

/** Writes handover.md and keeps the text of a draft that is still there. */
function writeHandover(c, { planRel }, lines) {
  const file = path.join(c.paths.repoRoot, planRel, "handover.md");
  let draft = null;
  try {
    draft = c.fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  const text = [`Outcome: parked`, ...lines, ...(draft === null ? [] : ["", "## Draft from before parking", "", draft])].join("\n");
  // In .swarm, so that a kill leaves no stray file in the tree.
  const tmp = path.join(c.paths.swarmDir, "parked-handover.md");
  c.fs.mkdirSync(c.paths.swarmDir, { recursive: true });
  writeFileAtomicSync(tmp, `${text.trimEnd()}\n`);
  c.fs.renameSync(tmp, file);
}

/** The saved files that git ignores by the rules of HEAD: the run had changed .gitignore. Works only after the restore. */
async function movedFiles(w, run) {
  const added = [...(await w.diff(w.base, run.parking.commit))].filter(([, { from }]) => from === "000000").map(([p]) => p);
  if (added.length === 0) return [];
  const res = w.call(["check-ignore", "--no-index", "-z", "--stdin"], { input: added.join("\0") });
  if (res.error || res.status > 1) await w.halt(`the ignored files cannot be listed: ${w.errorOf(res)}`); // 1: none
  return res.stdout.split("\0").filter(Boolean).map((p) => p.replace(/\p{Cc}+/gu, " "));
}

/** The `Findings:` of every review without a PASS. */
function openFindings(c) {
  const { currentDir } = c.paths;
  return ["spec", "quality", "ui", "security", "amend"].flatMap((kind) => {
    const review = readReviewVerdict(c.fs, currentDir, kind);
    if (!review || review.verdict === "PASS") return [];
    const lines = c.fs.readFileSync(path.join(currentDir, "reviews", `${kind}.md`), "utf8").split(/\r?\n/);
    const from = lines.findIndex((l) => /^Findings:/.test(l)) + 1;
    const length = lines.slice(from).findIndex((l) => /^([A-Z]\w*:|#)/.test(l));
    const findings = from === 0 ? [] : lines.slice(from, length === -1 ? undefined : from + length).filter((l) => l.trim());
    return [`### ${kind} (${review.verdict})`, "", ...(findings.length > 0 ? findings : ["None listed."]), ""];
  });
}

/** Step 5. Returns the warnings. `moved` are the files of `movedFiles`. */
async function leaveHandover(c, plan, run, moved) {
  const { paths, config } = c;
  const id = `Run: ${run.runId}`;
  const file = path.join(plan.specDir, "plans", plan.planId, "handover.md");
  if (!parkedOutcome(plan.specDir, plan.planId, c.fs) || !c.fs.readFileSync(file, "utf8").split(/\r?\n/).includes(id)) {
    await ensureBaseline(c, plan.specDir); // autonomy became "full" during the run; it needs a clean tree
    const failed = run.tasks.flatMap((t) =>
      t.history
        .filter((h) => h.event === "fail" || h.event === "reopen")
        .map((h) => `- ${t.id}: ${[h.event, h.model, h.exit, h.at].filter(Boolean).join(", ")}${h.reason ? ` \u2014 ${h.reason.replace(/\s+/g, " ")}` : ""}`)
    );
    const findings = openFindings(c);
    writeHandover(c, plan, [
      id,
      `Base: ${run.base}`,
      `Branch: ${plan.branch}`,
      "",
      `Reason: ${run.parking.reason}`,
      ...(run.escalated ? [`Escalated: ${run.escalated.reason}`] : []),
      "",
      ...(moved.length > 0
        ? [
            "Files that git ignores at HEAD, now only in this branch:",
            ...moved.slice(0, MAX_NAMED).map((p) => `- ${p}`),
            ...(moved.length > MAX_NAMED ? [`- and ${moved.length - MAX_NAMED} more`] : []),
            ""
          ]
        : []),
      "## Failed attempts",
      "",
      ...(failed.length > 0 ? failed : ["None."]),
      "",
      "## Open findings",
      "",
      ...(findings.length > 0 ? findings : ["None."])
    ]);
  }

  const warnings = moved.length > 0 ? [{ kind: "ignored-files-moved", message: `files that git ignores at HEAD are now only in the branch ${plan.branch}: ${named(moved)}` }] : [];
  const { bootstrap, bootstrapTimeoutSec = 300 } = config.worktree ?? {};
  if (!bootstrap?.length || !run.tasks.some((t) => t.packages?.length > 0)) return warnings;
  let problem;
  try {
    const { exit, timedOut } = await runArgv(bootstrap, { cwd: paths.repoRoot, env: c.env, timeoutMs: bootstrapTimeoutSec * 1000 });
    problem = timedOut ? "timed out" : exit !== 0 ? `ended with exit code ${exit}` : null;
  } catch (err) {
    problem = err.message;
  }
  if (problem) warnings.push({ kind: "bootstrap-failed", message: `worktree.bootstrap ${problem}; the installed packages may be those of the parked plan` });
  return warnings;
}

/** Step 6, in one write. */
async function recordParked(c, plan, run, snapshot) {
  const { planId, specDir } = plan;
  const restored = head(c.paths.repoRoot, c.gitOpts) === run.base; // else HEAD holds text that nobody approved
  const contracts = [snapshotPlan(snapshot), readJsonCapped(c.fs, path.join(specDir, "plans", planId, "plan.json"))].flatMap((p) => (Array.isArray(p?.contracts) ? p.contracts : []));
  const names = [`plans/${planId}/plan.json`, `plans/${planId}/plan.md`, ...contracts.map(contractName)];
  await updateBaseline(c, specDir, (baseline) => {
    baseline.parked[planId] = { branch: plan.branch, reason: run.parking.reason };
    baseline.amendments = baseline.amendments.filter((a) => a.planId !== planId);
    if (!restored) return;
    for (const name of names) {
      const file = path.join(specDir, name);
      if (c.fs.existsSync(file)) baseline.files[name] = hashText(c.fs.readFileSync(file, "utf8"));
      else delete baseline.files[name]; // only the amended plan had it
    }
  });
}
