/**
 * CLI handlers for `d3n-swarm spec worktree open|list|verify-merge|clean` (Tier 2).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertNotHalted, ensureBaseline, isFull, readBaseline, updateBaseline, writeHalt } from "../baseline.mjs";
import { git, isClean } from "../git.mjs";
import { relativeTo, toPosix } from "../glob.mjs";
import { LESSONS_FILE, addLessons } from "../group-lessons.mjs";
import { confirmHuman } from "../human.mjs";
import { blockedByParked, checkSpec, isClosed, loadTestGlobs, parkedOutcome, specStatus as computeSpecStatus, validateSpecObject } from "../plancheck.mjs";
import { runArgv } from "../proc.mjs";
import { readRun, resolveRun } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";
import {
  addWorktree,
  assertMergeVerified,
  branchExists,
  clearMergeUnverified,
  currentBranch,
  defaultWorktreeRoot,
  dryRunMergeGroup,
  findMemberWorktree,
  gitOrFail,
  handoverOnBranch,
  isPlanClosedOnBranch,
  isPlanParkedOnBranch,
  isProtectedBranch,
  listWorktrees,
  markMergeUnverified,
  protectedBranchSet,
  readCommittedJson,
  removeHalfMade,
  removeWorktree,
  resolvePrimaryWorktree,
  undoGroupMerge,
  worktreeBranchFor
} from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";
import { foreignText } from "./settle.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function loadSpecAndConfig(rawSpecDir, { cwd, bundleRoot, fsImpl, gitOpts }) {
  const paths = resolveRun(cwd, gitOpts);
  const primaryRoot = resolvePrimaryWorktree(paths.repoRoot, gitOpts);
  const schemas = loadSchemas(bundleRoot);
  const cfgRes = readConfig(paths, { bundleRoot, schemas, fs: fsImpl });
  if (cfgRes.status === "invalid") {
    fail("E_PLAN_INVALID", { errors: cfgRes.errors }, "config.json failed schema validation");
  }
  const config = cfgRes.config;
  const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
  const absSpecDir = path.resolve(cwd, rawSpecDir);
  const specJsonPath = path.join(absSpecDir, "spec.json");
  if (!fsImpl.existsSync(specJsonPath)) {
    fail("E_PLAN_INVALID", { path: specJsonPath }, "spec.json not found");
  }
  const specObj = JSON.parse(fsImpl.readFileSync(specJsonPath, "utf8"));
  return { paths, primaryRoot, schemas, config, testGlobs, absSpecDir, specObj };
}

/** The context of baseline.mjs for the primary checkout; null unless autonomy is "full", when nothing here may differ from before. */
function fullContext(config, primaryRoot, { now = () => new Date(), sleep }, { bundleRoot, fsImpl, gitOpts }) {
  if (!isFull(config)) return null;
  return { paths: resolveRun(primaryRoot, gitOpts), bundleRoot, fs: fsImpl, gitOpts, now, sleep };
}

const handoverRelOf = (specRel, planId) => toPosix(path.posix.join(specRel, "plans", planId, "handover.md"));

/**
 * The plans that are parked, says the baseline or a handover here or on the branch of a member, and those that wait for
 * them: a map from id to "PARKED" or "BLOCKED". Closed plans are not in it.
 */
function stuckPlans(full, baseline, { specObj, absSpecDir, specRel, group }) {
  const { gitOpts, fs: fsImpl } = full;
  const isParked = ({ id, group: other }) =>
    Object.hasOwn(baseline?.parked ?? {}, id) ||
    parkedOutcome(absSpecDir, id, fsImpl) ||
    (other === group && isPlanParkedOnBranch(full.paths.repoRoot, worktreeBranchFor(specObj.id, id), handoverRelOf(specRel, id), gitOpts));
  const open = specObj.plans.filter((p) => !isClosed(absSpecDir, p.id, fsImpl));
  const parked = open.filter(isParked).map((p) => p.id);
  return new Map([...parked.map((id) => [id, "PARKED"]), ...blockedByParked(open, parked).map((id) => [id, "BLOCKED"])]);
}

/** Adds a member to `opening` of the baseline, or takes it out. */
const noteOpening = (full, specDir, planId, on) =>
  updateBaseline(full, specDir, (baseline) => {
    baseline.opening = baseline.opening.filter((id) => id !== planId);
    if (on) baseline.opening.push(planId);
  });

const groupCommitMessage = (group) => `chore(swarm): lessons and parked plans of group ${group}`;
const mergeMessage = (specId, planId, group) => `merge(swarm): ${specId}/${planId} (group ${group})`;

/** Brings the parked handovers and the lessons of the merged plans to the target branch, in one commit if there is anything new. */
function commitGroupFiles(full, baseline, { absSpecDir, specRel, specId, group, merged, parked }) {
  const { gitOpts, fs: fsImpl } = full;
  const { repoRoot } = full.paths;
  const changed = [];
  for (const id of parked) {
    const rel = handoverRelOf(specRel, id);
    const br = worktreeBranchFor(specId, id);
    if (parkedOutcome(absSpecDir, id, fsImpl) || !isPlanParkedOnBranch(repoRoot, br, rel, gitOpts)) continue;
    gitOrFail(repoRoot, ["--literal-pathspecs", "checkout", "-q", `refs/heads/${br}`, "--", rel], gitOpts);
    changed.push(rel);
  }

  // Lessons of an earlier, finished merge are in the file, or somebody took them out on purpose.
  const plans = merged
    .filter(({ planId }) => !baseline.ledger.some((e) => e.kind === "merge" && e.planId === planId))
    .map(({ planId, branch }) => ({ planId, handover: handoverOnBranch(repoRoot, branch, handoverRelOf(specRel, planId), gitOpts) }));
  const file = path.join(repoRoot, LESSONS_FILE);
  const before = fsImpl.existsSync(file) ? fsImpl.readFileSync(file, "utf8") : "";
  const after = addLessons(before, plans);
  if (after !== before) {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    fsImpl.writeFileSync(file, after);
    gitOrFail(repoRoot, ["add", "-f", "--", LESSONS_FILE], gitOpts);
    changed.push(LESSONS_FILE);
  }
  if (changed.length > 0) gitOrFail(repoRoot, ["--literal-pathspecs", "commit", "-q", "-m", groupCommitMessage(group), "--", ...changed], gitOpts);
}

/** The commits of `verify-merge` for this group on HEAD that the ledger lacks, also those of an earlier call that was cut off. */
function unknownGroupCommits(full, baseline, { specRel, specId, group, merged, parked }) {
  const { gitOpts } = full;
  const { repoRoot } = full.paths;
  const tips = new Map(merged.map((e) => [gitOrFail(repoRoot, ["rev-parse", "--verify", e.ref], gitOpts).trim(), e.planId]));
  const allowed = [LESSONS_FILE, ...parked.map((id) => handoverRelOf(specRel, id))];
  const known = new Set(baseline.ledger.map((e) => e.commit));
  return gitOrFail(repoRoot, ["log", "--first-parent", "--reverse", "--format=%H%x00%P%x00%s", `${baseline.startCommit}..HEAD`], gitOpts)
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\0"))
    .filter(([commit]) => !known.has(commit))
    .flatMap(([commit, parents, subject]) => {
      const [, second, ...more] = parents.split(" ");
      if (second !== undefined) {
        const planId = tips.get(second);
        return more.length === 0 && planId !== undefined && subject === mergeMessage(specId, planId, group) ? [{ commit, kind: "merge", planId }] : [];
      }
      if (subject !== groupCommitMessage(group)) return [];
      const files = gitOrFail(repoRoot, ["diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", commit], gitOpts).split("\0").filter(Boolean);
      return files.every((f) => allowed.includes(f)) ? [{ commit, kind: "merge", planId: null }] : [];
    });
}

/** The spec folder relative to the primary checkout. A linked worktree has its own copy, on its own branch, so it is refused. */
function specRelInPrimary(absSpecDir, primaryRoot, { gitOpts, fsImpl }) {
  const ask = (flag) => {
    const res = git(absSpecDir, ["rev-parse", flag], gitOpts);
    if (res.error || res.status !== 0) fail("E_USAGE", { specDir: absSpecDir }, "specDir must be inside a git repository");
    return res.stdout.trim();
  };
  const rel = ask("--show-prefix").replace(/\/$/, "");
  if (relativeTo(ask("--show-toplevel"), primaryRoot) !== "") {
    const use = path.join(primaryRoot, rel);
    if (fsImpl.existsSync(path.join(use, "spec.json"))) {
      fail("E_USAGE", { specDir: absSpecDir, use }, `specDir must be in the primary checkout: use ${use}`);
    }
    fail("E_USAGE", { specDir: absSpecDir }, `specDir must be in the primary checkout, and ${primaryRoot} does not have it: commit the spec on the branch that is checked out there`);
  }
  return rel;
}

function resolveGroupPlans(specObj, group) {
  const members = (Array.isArray(specObj?.plans) ? specObj.plans : []).filter(
    (p) => p && typeof p.id === "string" && p.group === group
  );
  if (members.length === 0) {
    fail("E_USAGE", { group }, `No plans found in spec.json for group "${group}"`);
  }
  return members;
}

export async function open(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, {
      value: ["--group", "--base", "--dir"],
      bool: ["--json"],
      maxPositionals: 1
    });
    const rawSpecDir = positionals[0];
    const group = flags.group;
    if (!rawSpecDir) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");
    if (!group) fail("E_USAGE", { missing: "--group" }, "Missing required --group <group> flag");

    const { paths, primaryRoot, schemas, config, testGlobs, absSpecDir, specObj } = loadSpecAndConfig(rawSpecDir, {
      cwd,
      bundleRoot,
      fsImpl,
      gitOpts
    });

    const specRelFromPrimary = specRelInPrimary(absSpecDir, primaryRoot, { gitOpts, fsImpl });
    const full = fullContext(config, primaryRoot, ctx, { bundleRoot, fsImpl, gitOpts });
    let baseline = full && readBaseline(full, absSpecDir);
    const parkedIds = Object.keys(baseline?.parked ?? {});

    // 1. Validate spec (including cross-plan overlap check in group)
    const specCheck = checkSpec(absSpecDir, { schemas, testGlobs, fs: fsImpl, parked: parkedIds });
    const allErrors = [...specCheck.errors, ...specCheck.plans.flatMap((p) => p.errors ?? [])];
    if (allErrors.length > 0) {
      fail("E_PLAN_INVALID", { specId: specCheck.specId, errors: specCheck.errors, plans: specCheck.plans }, "Spec check failed");
    }

    // 2. Verify primary integration worktree is clean & not on a protected branch
    const curBranch = currentBranch(primaryRoot, gitOpts);
    if (!curBranch || isProtectedBranch(curBranch, config)) {
      fail(
        "E_BAD_BASE",
        { branch: curBranch, protected: [...protectedBranchSet(config)] },
        `Integration worktree must be on a non-protected branch (currently "${curBranch ?? "detached"}")`
      );
    }
    const primaryPaths = resolveRun(primaryRoot, gitOpts);
    if (!isClean(primaryRoot, { excludeDirs: [primaryPaths.swarmDir], ...gitOpts })) {
      fail("E_BAD_BASE", { repoRoot: primaryRoot }, "Integration worktree has uncommitted changes");
    }

    // 3. Ensure every plan in group is READY (or skip CLOSED; fail if BLOCKED/INVALID/ACTIVE). With "full", skip and list the stuck ones
    const statusObj = computeSpecStatus(absSpecDir, { schemas, testGlobs, fs: fsImpl, parked: parkedIds });
    const statusById = new Map(statusObj.plans.map((p) => [p.id, p]));
    const members = resolveGroupPlans(specObj, group);
    const stuck = full ? stuckPlans(full, baseline, { specObj, absSpecDir, specRel: specRelFromPrimary, group }) : new Map();
    const skipped = members.filter((m) => stuck.has(m.id)).map((m) => ({ planId: m.id, status: stuck.get(m.id) }));
    let toOpen = [];
    for (const m of members) {
      const st = statusById.get(m.id)?.status;
      if (st === "CLOSED" || stuck.has(m.id)) continue;
      if (st !== "READY") {
        fail("E_DEPS_OPEN", { plan: m.id, status: st }, `Plan "${m.id}" in group "${group}" is ${st}, expected READY`);
      }
      toOpen.push(m);
    }
    if (toOpen.length === 0 && !full) {
      fail("E_USAGE", { group }, `All plans in group "${group}" are already CLOSED`);
    }

    const baseRef = flags.base ?? curBranch;
    const baseCommitish = flags.base ?? `refs/heads/${curBranch}`; // the bare name would mean a tag of the same name
    assertMergeVerified(primaryRoot, baseCommitish, gitOpts);
    const wtRoot = flags.dir ? path.resolve(cwd, flags.dir) : defaultWorktreeRoot(primaryRoot, config?.worktree?.dir);
    const targetOf = (id) => path.join(wtRoot, specCheck.specId, id);

    const halfMade = new Map();
    if (full) {
      const noted = new Set(baseline?.opening);
      const kept = [];
      // Look at every member before anything changes, because one of them can refuse.
      for (const m of toOpen) {
        const found = findMemberWorktree(primaryRoot, { planId: m.id, targetDir: targetOf(m.id), branchName: worktreeBranchFor(specCheck.specId, m.id), opening: noted.has(m.id), baseRef: baseCommitish, gitOpts, fsImpl });
        if (found === "kept") kept.push(m.id);
        else if (found !== "missing") halfMade.set(m.id, found);
      }
      for (const id of kept.filter((k) => noted.has(k))) await noteOpening(full, absSpecDir, id, false); // it is in use, not half made
      toOpen = toOpen.filter((m) => !kept.includes(m.id));
      if (toOpen.length > 0) baseline = await ensureBaseline(full, absSpecDir);
    }

    // 4. Create worktrees atomically (rollback all created if any fails). With "full" the finished ones stay: the next call makes only the missing ones
    const created = [];
    try {
      for (const m of toOpen) {
        const branchName = worktreeBranchFor(specCheck.specId, m.id);
        const targetDir = targetOf(m.id);
        if (full) await noteOpening(full, absSpecDir, m.id, true);
        if (halfMade.has(m.id)) removeHalfMade(primaryRoot, { ...halfMade.get(m.id), targetDir, branchName, gitOpts, fsImpl });
        const res = await addWorktree(primaryRoot, {
          targetDir,
          branchName,
          baseRef: baseCommitish,
          config,
          env,
          gitOpts,
          fsImpl
        }).catch(async (err) => {
          // When the rollback left something, the note stays, so that the next call removes it.
          if (full && !fsImpl.existsSync(targetDir) && !branchExists(primaryRoot, branchName, gitOpts)) await noteOpening(full, absSpecDir, m.id, false);
          throw err;
        });
        if (full) await noteOpening(full, absSpecDir, m.id, false);
        const planRel = toPosix(path.posix.join(specRelFromPrimary, "plans", m.id));
        created.push({
          planId: m.id,
          group,
          path: res.path,
          branch: res.branch,
          copied: res.copied,
          bootstrapRan: res.bootstrapRan,
          startCmd: `cd ${JSON.stringify(res.path)} && d3n-swarm start ${planRel} --as <harness>`
        });
      }
    } catch (err) {
      for (const item of full ? [] : created) {
        try {
          git(primaryRoot, ["worktree", "remove", "--force", item.path], gitOpts);
        } catch {}
        try {
          git(primaryRoot, ["branch", "-D", item.branch], gitOpts);
        } catch {}
      }
      throw err;
    }

    return {
      exitCode: 0,
      result: envelope({
        specId: specCheck.specId,
        group,
        base: baseRef,
        worktrees: created,
        ...(full ? { skipped } : {})
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function list(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, {
      value: ["--group"],
      bool: ["--json"],
      maxPositionals: 1
    });
    const rawSpecDir = positionals[0];
    if (!rawSpecDir) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");

    const { primaryRoot, absSpecDir, specObj } = loadSpecAndConfig(rawSpecDir, {
      cwd,
      bundleRoot,
      fsImpl,
      gitOpts
    });
    const specId = specObj.id;
    const allWts = listWorktrees(primaryRoot, gitOpts);
    const wtByBranch = new Map(allWts.filter((w) => w.branch).map((w) => [w.branch, w]));
    // Ask git, because specDir may be in a linked worktree or behind a symlink, not under primaryRoot.
    const prefix = git(absSpecDir, ["rev-parse", "--show-prefix"], gitOpts);
    if (prefix.status !== 0) fail("E_USAGE", { specDir: absSpecDir }, "specDir must be inside a git repository");
    const specRel = prefix.stdout.trim();

    const plans = (Array.isArray(specObj.plans) ? specObj.plans : []).filter(
      (p) => !flags.group || p.group === flags.group
    );

    const items = [];
    for (const p of plans) {
      const expectedBranch = worktreeBranchFor(specId, p.id);
      const wt = wtByBranch.get(expectedBranch) ?? null;
      if (!wt) continue;

      let runStatus = "idle";
      const wtPaths = resolveRun(wt.path, gitOpts);
      try {
        const { run } = readRun(wtPaths, { bundleRoot });
        runStatus = run.status;
      } catch (err) {
        if (err instanceof SwarmError && err.code === "E_STATE_CORRUPT") {
          runStatus = "corrupt";
        }
      }
      const handoverRel = toPosix(path.posix.join(specRel, "plans", p.id, "handover.md"));
      const closed = isPlanClosedOnBranch(primaryRoot, expectedBranch, handoverRel, gitOpts);
      const dirty = !isClean(wt.path, { excludeDirs: [wtPaths.swarmDir], ...gitOpts });

      items.push({
        planId: p.id,
        group: p.group ?? null,
        branch: expectedBranch,
        path: wt.path,
        runStatus,
        closed,
        dirty
      });
    }

    return {
      exitCode: 0,
      result: envelope({ specId, worktrees: items })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function verifyMerge(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    io,
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, {
      value: ["--group", "--into"],
      bool: ["--apply", "--json"],
      maxPositionals: 1
    });
    const rawSpecDir = positionals[0];
    const group = flags.group;
    if (!rawSpecDir) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");
    if (!group) fail("E_USAGE", { missing: "--group" }, "Missing required --group <group> flag");

    const { primaryRoot, schemas, config, absSpecDir, specObj } = loadSpecAndConfig(rawSpecDir, {
      cwd,
      bundleRoot,
      fsImpl,
      gitOpts
    });
    const specRelFromPrimary = specRelInPrimary(absSpecDir, primaryRoot, { gitOpts, fsImpl });
    const specId = specObj.id;
    const members = resolveGroupPlans(specObj, group);
    const targetBranch = flags.into ?? currentBranch(primaryRoot, gitOpts);
    if (!targetBranch) {
      fail("E_BAD_BASE", {}, "Cannot determine target branch (HEAD is detached; pass --into <branch>)");
    }
    if (!branchExists(primaryRoot, targetBranch, gitOpts)) {
      fail("E_BAD_BASE", { branch: targetBranch }, `Target branch does not exist: ${targetBranch}`);
    }

    // Law #5 fail-fast: NEVER allow --apply into a protected branch
    if (flags.apply && isProtectedBranch(targetBranch, config)) {
      fail(
        "E_PUBLISH_BLOCKED",
        { branch: targetBranch, protected: [...protectedBranchSet(config)] },
        `Refusing --apply merge into protected branch "${targetBranch}" (Law #5)`
      );
    }

    const full = fullContext(config, primaryRoot, ctx, { bundleRoot, fsImpl, gitOpts });
    let baseline = full && readBaseline(full, absSpecDir);
    if (full && flags.apply) {
      assertNotHalted(full, absSpecDir);
      const other = baseline?.merging?.group;
      if (other !== undefined && other !== group) {
        const text = `The merge of the group "${other}" is not finished; first run d3n-swarm spec worktree verify-merge ${specRelFromPrimary} --group ${other} --apply`;
        fail("E_BAD_BASE", { merging: other, hint: text }, text);
      }
      // On another branch, the check below refuses.
      if (other !== undefined && currentBranch(primaryRoot, gitOpts) === targetBranch) {
        const foreign = undoGroupMerge(full, baseline);
        if (foreign.length > 0) {
          const stored = await writeHalt(full, absSpecDir, `verify-merge: ${foreignText(baseline, foreign)}`);
          fail("E_SPEC_HALTED", stored, `verify-merge stopped: ${stored.reason}`);
        }
      }
    }

    // Read mergePolicy strictly from COMMITTED spec.json on targetBranch (anti-spoof)
    const specJsonRel = toPosix(path.posix.join(specRelFromPrimary, "spec.json"));
    const targetRef = `refs/heads/${targetBranch}`; // the bare name would mean a tag of the same name
    const committedSpec = readCommittedJson(primaryRoot, targetRef, specJsonRel, gitOpts);
    // Only a readable, valid spec whose groups keys all name a plan group may fall back to autonomy (C-03).
    const trusted =
      validateSpecObject(committedSpec, { schemas }).errors.length === 0 &&
      Object.keys(committedSpec.groups ?? {}).every((g) => committedSpec.plans.some((p) => p.group === g));
    const rawPolicy = trusted ? (committedSpec.groups?.[group]?.merge ?? config?.autonomy) : "manual";
    const mergePolicy = rawPolicy === "auto" || rawPolicy === "full" ? "auto" : "manual";

    // Check every group plan branch exists, its worktree (if still open) is clean & has no active run, and handover is CLOSED
    const allWts = listWorktrees(primaryRoot, gitOpts);
    const wtByBranch = new Map(allWts.filter((w) => w.branch).map((w) => [w.branch, w]));
    const branchEntries = [];
    const notReady = [];
    const stuck = full ? stuckPlans(full, baseline, { specObj, absSpecDir, specRel: specRelFromPrimary, group }) : new Map();
    const skipped = [];

    for (const m of members) {
      const br = worktreeBranchFor(specId, m.id);
      const status = stuck.get(m.id);
      if (!branchExists(primaryRoot, br, gitOpts)) {
        if (status) skipped.push({ planId: m.id, status });
        if (status || (full && isClosed(absSpecDir, m.id, fsImpl))) continue; // closed: merged before, and its branch is removed
        notReady.push({ planId: m.id, branch: br, reason: "branch-missing" });
        continue;
      }
      const wt = wtByBranch.get(br);
      if (wt) {
        const wtPaths = resolveRun(wt.path, gitOpts);
        if (fsImpl.existsSync(wtPaths.runFile)) {
          notReady.push({ planId: m.id, branch: br, reason: "run-active" });
          continue;
        }
        if (!isClean(wt.path, { excludeDirs: [wtPaths.swarmDir], ...gitOpts })) {
          notReady.push({ planId: m.id, branch: br, reason: "worktree-dirty" });
          continue;
        }
      }
      const handoverRel = handoverRelOf(specRelFromPrimary, m.id);
      if (status === "PARKED") {
        skipped.push({ planId: m.id, status });
        continue;
      }
      if (!isPlanClosedOnBranch(primaryRoot, br, handoverRel, gitOpts)) {
        if (status) skipped.push({ planId: m.id, status });
        else notReady.push({ planId: m.id, branch: br, reason: "not-closed-on-branch" });
        continue;
      }
      branchEntries.push({ planId: m.id, branch: br, ref: `refs/heads/${br}` });
    }

    if (notReady.length > 0) {
      fail("E_TASKS_OPEN", { group, notReady }, `Group "${group}" has plans not ready for merge`);
    }

    // Read-only dry-run merge + cross-plan diff overlap check
    const dry = dryRunMergeGroup(primaryRoot, targetRef, branchEntries, gitOpts);
    const mergeCommands = branchEntries.map((e) => `git merge --no-ff ${e.ref}`);

    if (!dry.clean) {
      fail(
        "E_OUT_OF_SCOPE",
        {
          specId,
          group,
          into: targetBranch,
          mergePolicy,
          conflicts: dry.conflicts,
          overlaps: dry.overlaps,
          filesByPlan: dry.filesByPlan
        },
        `Merge verification failed for group "${group}" (${dry.conflicts.length} conflict(s), ${dry.overlaps.length} cross-plan file overlap(s))`
      );
    }

    if (!flags.apply) {
      return {
        exitCode: 0,
        result: envelope({
          specId,
          group,
          into: targetBranch,
          mergePolicy,
          applied: false,
          clean: true,
          conflicts: [],
          overlaps: [],
          filesByPlan: dry.filesByPlan,
          mergeCommands,
          ...(full ? { skipped } : {})
        })
      };
    }

    // --apply path: enforce primary cleanliness & mergePolicy (protected branch already blocked above)
    const curPrimaryBranch = currentBranch(primaryRoot, gitOpts);
    if (curPrimaryBranch !== targetBranch) {
      fail(
        "E_BAD_BASE",
        { expected: targetBranch, actual: curPrimaryBranch },
        `Primary worktree must be checked out on "${targetBranch}" before --apply (currently "${curPrimaryBranch}")`
      );
    }
    const primaryPaths = resolveRun(primaryRoot, gitOpts);
    const requireClean = () => {
      if (!isClean(primaryRoot, { excludeDirs: [primaryPaths.swarmDir], ...gitOpts })) {
        fail("E_BAD_BASE", { repoRoot: primaryRoot }, "Primary worktree has uncommitted changes");
      }
    };
    requireClean();

    if (mergePolicy === "manual") {
      const expect = `${specId}/${group}`;
      const ok = await confirmHuman({
        expect,
        io,
        prompt: `Type ${expect} to apply sequential merge for group "${group}" into ${targetBranch}: `
      });
      if (!ok) {
        fail(
          "E_HUMAN_REQUIRED",
          { specId, group, into: targetBranch, mergePolicy },
          `Manual merge group "${group}" requires interactive human TTY confirmation (type "${expect}")`
        );
      }
    }

    if (full) {
      requireClean(); // the question may have been open for long, and an undo relies on it
      await ensureBaseline(full, absSpecDir);
      baseline = await updateBaseline(full, absSpecDir, (b) => {
        b.merging = { group, at: full.now().toISOString() };
      });
    }

    // Sequential --no-ff merges into targetBranch
    markMergeUnverified(primaryRoot, targetBranch, gitOpts);
    const merged = [];
    for (const entry of branchEntries) {
      const mRes = git(
        primaryRoot,
        ["merge", "--no-ff", "-m", mergeMessage(specId, entry.planId, group), entry.ref],
        gitOpts
      );
      if (mRes.error || mRes.status !== 0) {
        try {
          git(primaryRoot, ["merge", "--abort"], gitOpts);
        } catch {}
        fail(
          "E_OUT_OF_SCOPE",
          { planId: entry.planId, branch: entry.branch, merged },
          `git merge failed for ${entry.branch}: ${String(mRes.stderr || mRes.stdout || "").trim()}`
        );
      }
      merged.push(entry.branch);
    }

    if (full) {
      const parked = skipped.filter((s) => s.status === "PARKED").map((s) => s.planId);
      const work = { absSpecDir, specRel: specRelFromPrimary, specId, group, merged: branchEntries, parked };
      commitGroupFiles(full, baseline, work);
      const commits = unknownGroupCommits(full, baseline, work);
      await updateBaseline(full, absSpecDir, (b) => {
        b.ledger.push(...commits);
        for (const { planId } of branchEntries) if (!b.settled.includes(planId)) b.settled.push(planId);
        b.merging = null;
      });
    }

    // Post-merge integration verification (catches semantic conflicts!)
    const verifyCmd = config?.verify?.test ?? ["npm", "test"];
    const defaultTimeoutSec =
      schemas["config.schema.json"]?.properties?.verify?.properties?.timeoutSec?.default ?? 900;
    const timeoutMs = Math.min((config?.verify?.timeoutSec ?? defaultTimeoutSec) * 1000, 2 ** 31 - 1);
    const vRes = await runArgv(verifyCmd, { cwd: primaryRoot, env, timeoutMs });
    const verifyPassed = vRes.exit === 0 && !vRes.timedOut;

    if (!verifyPassed) {
      fail(
        "E_NO_EVIDENCE",
        {
          specId,
          group,
          into: targetBranch,
          merged,
          verifyCmd,
          exit: vRes.exit,
          timedOut: vRes.timedOut
        },
        `Post-merge integration verification failed (exit=${vRes.exit}, timedOut=${vRes.timedOut}); inspect semantic conflict on ${targetBranch}. No plan can start on it until this command passes`
      );
    }
    clearMergeUnverified(primaryRoot, targetBranch, gitOpts);

    return {
      exitCode: 0,
      result: envelope({
        specId,
        group,
        into: targetBranch,
        mergePolicy,
        applied: true,
        clean: true,
        merged,
        verifyPassed: true,
        filesByPlan: dry.filesByPlan,
        ...(full ? { skipped } : {})
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function clean(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, {
      value: ["--group", "--plan"],
      bool: ["--delete-branches", "--json"],
      maxPositionals: 1
    });
    const rawSpecDir = positionals[0];
    if (!rawSpecDir) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");
    if (!flags.group && !flags.plan) {
      fail("E_USAGE", { missing: "--group|--plan" }, "Specify --group <group> or --plan <planId>");
    }

    const { primaryRoot, specObj } = loadSpecAndConfig(rawSpecDir, {
      cwd,
      bundleRoot,
      fsImpl,
      gitOpts
    });
    const specId = specObj.id;
    const allPlans = Array.isArray(specObj.plans) ? specObj.plans : [];
    const targets = flags.plan
      ? allPlans.filter((p) => p && p.id === flags.plan)
      : allPlans.filter((p) => p && p.group === flags.group);

    if (targets.length === 0) {
      fail("E_USAGE", { group: flags.group ?? null, plan: flags.plan ?? null }, "No matching plans in spec.json");
    }

    const allWts = listWorktrees(primaryRoot, gitOpts);
    const wtByBranch = new Map(allWts.filter((w) => w.branch).map((w) => [w.branch, w]));
    const removed = [];

    for (const p of targets) {
      const br = worktreeBranchFor(specId, p.id);
      const wt = wtByBranch.get(br);
      if (!wt) continue;
      const res = removeWorktree(primaryRoot, wt.path, {
        deleteBranch: flags["delete-branches"],
        branchName: br,
        gitOpts,
        fsImpl
      });
      removed.push({ planId: p.id, path: res.removed, branch: br, branchDeleted: res.branchDeleted });
    }

    return {
      exitCode: 0,
      result: envelope({ specId, removed })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function run(rest = [], ctx = {}) {
  const sub = rest[0];
  switch (sub) {
    case "open":
      return open(rest.slice(1), ctx);
    case "list":
      return list(rest.slice(1), ctx);
    case "verify-merge":
      return verifyMerge(rest.slice(1), ctx);
    case "clean":
      return clean(rest.slice(1), ctx);
    default: {
      const err = new SwarmError(
        "E_USAGE",
        { subcommand: sub ?? null },
        "Expected: spec worktree open|list|verify-merge|clean"
      );
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
  }
}
