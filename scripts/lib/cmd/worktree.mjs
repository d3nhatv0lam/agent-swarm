/**
 * CLI handlers for `d3n-swarm spec worktree open|list|verify-merge|clean` (Tier 2).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git, isClean } from "../git.mjs";
import { relativeTo, toPosix } from "../glob.mjs";
import { confirmHuman } from "../human.mjs";
import { checkSpec, loadTestGlobs, specStatus as computeSpecStatus, validateSpecObject } from "../plancheck.mjs";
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
  isPlanClosedOnBranch,
  isProtectedBranch,
  listWorktrees,
  markMergeUnverified,
  protectedBranchSet,
  readCommittedJson,
  removeWorktree,
  resolvePrimaryWorktree,
  worktreeBranchFor
} from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";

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

    // 1. Validate spec (including cross-plan overlap check in group)
    const specCheck = checkSpec(absSpecDir, { schemas, testGlobs, fs: fsImpl });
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

    // 3. Ensure every plan in group is READY (or skip CLOSED; fail if BLOCKED/INVALID/ACTIVE)
    const statusObj = computeSpecStatus(absSpecDir, { schemas, testGlobs, fs: fsImpl });
    const statusById = new Map(statusObj.plans.map((p) => [p.id, p]));
    const members = resolveGroupPlans(specObj, group);
    const toOpen = [];
    for (const m of members) {
      const st = statusById.get(m.id)?.status;
      if (st === "CLOSED") continue;
      if (st !== "READY") {
        fail("E_DEPS_OPEN", { plan: m.id, status: st }, `Plan "${m.id}" in group "${group}" is ${st}, expected READY`);
      }
      toOpen.push(m);
    }
    if (toOpen.length === 0) {
      fail("E_USAGE", { group }, `All plans in group "${group}" are already CLOSED`);
    }

    const baseRef = flags.base ?? curBranch;
    const baseCommitish = flags.base ?? `refs/heads/${curBranch}`; // the bare name would mean a tag of the same name
    assertMergeVerified(primaryRoot, baseCommitish, gitOpts);
    const wtRoot = flags.dir ? path.resolve(cwd, flags.dir) : defaultWorktreeRoot(primaryRoot, config?.worktree?.dir);
    // 4. Create worktrees atomically (rollback all created if any fails)
    const created = [];
    try {
      for (const m of toOpen) {
        const branchName = worktreeBranchFor(specCheck.specId, m.id);
        const targetDir = path.join(wtRoot, specCheck.specId, m.id);
        const res = await addWorktree(primaryRoot, {
          targetDir,
          branchName,
          baseRef: baseCommitish,
          config,
          env,
          gitOpts,
          fsImpl
        });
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
      for (const item of created) {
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
        worktrees: created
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

    for (const m of members) {
      const br = worktreeBranchFor(specId, m.id);
      if (!branchExists(primaryRoot, br, gitOpts)) {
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
      const handoverRel = toPosix(path.posix.join(specRelFromPrimary, "plans", m.id, "handover.md"));
      if (!isPlanClosedOnBranch(primaryRoot, br, handoverRel, gitOpts)) {
        notReady.push({ planId: m.id, branch: br, reason: "not-closed-on-branch" });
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
          mergeCommands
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
    if (!isClean(primaryRoot, { excludeDirs: [primaryPaths.swarmDir], ...gitOpts })) {
      fail("E_BAD_BASE", { repoRoot: primaryRoot }, "Primary worktree has uncommitted changes");
    }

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

    // Sequential --no-ff merges into targetBranch
    markMergeUnverified(primaryRoot, targetBranch, gitOpts);
    const merged = [];
    for (const entry of branchEntries) {
      const mRes = git(
        primaryRoot,
        ["merge", "--no-ff", "-m", `merge(swarm): ${specId}/${entry.planId} (group ${group})`, entry.ref],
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
        filesByPlan: dry.filesByPlan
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
