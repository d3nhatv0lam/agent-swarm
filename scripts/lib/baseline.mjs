/**
 * What a human approved for a spec that runs with `autonomy: "full"`, and the halt that stops it
 * (docs/specs/2026-12-25-autonomy-full/contracts.md, C-03). Both live in the primary checkout, in
 * `.swarm/auto/<folder name of the spec>/`. `ctx` is `{ paths, bundleRoot, fs, gitOpts, now, sleep }`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MAX_FILE_BYTES, fail } from "./errors.mjs";
import { git, head, isClean } from "./git.mjs";
import { relativeTo, resolveRealPath, toPosix } from "./glob.mjs";
import { withRunLock } from "./lock.mjs";
import { isClosed, validateSpecObject } from "./plancheck.mjs";
import { writeFileAtomicSync } from "./run.mjs";
import { readConfig, validate } from "./schema.mjs";
import { branchExists, isPlanClosedOnBranch, resolvePrimaryWorktree, worktreeBranchFor } from "./worktree.mjs";

const LOCK_WAIT_MS = 10_000;
const LOCK_RETRY_MS = 50;

const SHA256 = "^sha256:[0-9a-f]{64}$";
const COMMIT = { type: "string", pattern: "^[0-9a-f]{40}$" };
const TEXT = { type: "string" };
const listOf = (items) => ({ type: "array", items });
const record = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const BASELINE_SCHEMA = record({
  schema: { const: "d3n-swarm/baseline@1" },
  specDir: TEXT,
  startCommit: COMMIT,
  createdAt: { type: "string", format: "date-time" },
  config: { type: "string", pattern: SHA256 },
  files: { type: "object", additionalProperties: { type: ["string", "null"], pattern: SHA256 } },
  // planId is null for a commit that `spec approve` accepted
  ledger: listOf(record({ commit: COMMIT, kind: { enum: ["settle", "merge", "approve"] }, planId: { type: ["string", "null"] } })),
  amendments: listOf(record({ planId: TEXT, newFp: { type: "string", pattern: SHA256 }, reason: TEXT })),
  settled: listOf(TEXT),
  parked: { type: "object", additionalProperties: record({ branch: { type: ["string", "null"] }, reason: TEXT }) },
  merging: { anyOf: [{ type: "null" }, record({ group: TEXT, at: TEXT })] },
  opening: listOf(TEXT)
});

/** Pass a config from `readConfig()`: it is null when the file is invalid. */
export const isFull = (config) => config?.autonomy === "full";

const sha256 = (text) => `sha256:${crypto.createHash("sha256").update(text, "utf8").digest("hex")}`;
/** The hash of a file as `files` of the baseline holds it. */
export const hashText = (text) => sha256(text.replace(/\r\n/g, "\n"));
/** The name of a contract as `files` of the baseline holds it: `./a.md` is `a.md`. */
export const contractName = (contract) => path.posix.normalize(toPosix(contract));

/** The spec folder relative to its checkout, in POSIX form. */
export function specRelOf(ctx, specDir) {
  const rel = relativeTo(resolveRealPath(specDir), resolveRealPath(ctx.paths.repoRoot));
  if (rel === null) fail("E_USAGE", { specDir }, "specDir must be inside this repository");
  return rel;
}

function autoFile(ctx, specDir, name) {
  // The folder name, not the id in spec.json: a changed id must not lead to a new baseline.
  const key = path.basename(resolveRealPath(specDir));
  return path.join(resolvePrimaryWorktree(ctx.paths.repoRoot, ctx.gitOpts), ".swarm", "auto", key, name);
}

/** The parsed file, undefined when there is none. Throws when it cannot be read. */
function readJsonFile(ctx, file) {
  let st;
  try {
    st = ctx.fs.lstatSync(file);
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    throw err;
  }
  if (!st.isFile() || st.size > MAX_FILE_BYTES) throw new Error("not a regular file, or too large");
  return JSON.parse(ctx.fs.readFileSync(file, "utf8"));
}

function corrupt(ctx, specDir, reason) {
  const hint = `stop: a human must check this spec and run d3n-swarm spec approve ${specRelOf(ctx, specDir)} from an interactive TTY`;
  fail("E_STATE_CORRUPT", { reason, hint }, `The baseline cannot be used: ${reason}`);
}

function baselineProblem(value) {
  const { ok, errors } = validate(BASELINE_SCHEMA, value);
  return ok ? null : errors.map((e) => `${e.path}: ${e.message}`).join("; ");
}

export function readBaseline(ctx, specDir) {
  const file = autoFile(ctx, specDir, "baseline.json");
  let value;
  try {
    value = readJsonFile(ctx, file);
  } catch (err) {
    corrupt(ctx, specDir, `baseline.json is unreadable (${err?.code ?? err?.message})`);
  }
  if (value === undefined) return null;
  const problem = baselineProblem(value);
  if (problem) corrupt(ctx, specDir, `baseline.json is invalid (${problem})`);
  // Otherwise a changed copy of the spec in another folder would be compared with the original.
  if (value.specDir !== specRelOf(ctx, specDir)) corrupt(ctx, specDir, `baseline.json is invalid here: it belongs to ${value.specDir}`);
  return value;
}

/** A damaged halt still halts. */
export function readHalt(ctx, specDir) {
  const file = autoFile(ctx, specDir, "halt.json");
  let value = null;
  try {
    value = readJsonFile(ctx, file);
  } catch {}
  if (value === undefined) return null;
  if (typeof value?.at === "string" && typeof value.reason === "string") return { at: value.at, reason: value.reason };
  return { at: null, reason: "halt.json is damaged, so the reason is lost" };
}

const writeJson = (file, value) => writeFileAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** Runs `fn` under the lock of the baseline folder. */
async function locked(ctx, specDir, fn) {
  const lockFile = autoFile(ctx, specDir, "baseline.lock");
  ctx.fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const until = ctx.now().getTime() + LOCK_WAIT_MS;
  for (;;) {
    try {
      return withRunLock({ lockFile }, fn);
    } catch (err) {
      if (err?.code !== "E_LOCK_BUSY" || ctx.now().getTime() >= until) throw err;
    }
    await (ctx.sleep ?? delay)(LOCK_RETRY_MS);
  }
}

function writeBaseline(ctx, specDir, baseline) {
  const problem = baselineProblem(baseline);
  if (problem) throw new Error(`Refusing to write an invalid baseline: ${problem}`);
  writeJson(autoFile(ctx, specDir, "baseline.json"), baseline);
  return baseline;
}

/** `mutate` gets the stored baseline and may change it in place or return a new one. */
export function updateBaseline(ctx, specDir, mutate) {
  return locked(ctx, specDir, () => {
    const baseline = readBaseline(ctx, specDir);
    if (!baseline) corrupt(ctx, specDir, "baseline.json is missing");
    return writeBaseline(ctx, specDir, mutate(baseline) ?? baseline);
  });
}

/** Stores a halt and returns the stored one: an older halt stays. */
export function writeHalt(ctx, specDir, reason) {
  return locked(ctx, specDir, () => {
    const older = readHalt(ctx, specDir);
    if (older) return older;
    const halt = { at: ctx.now().toISOString(), reason };
    writeJson(autoFile(ctx, specDir, "halt.json"), halt);
    return halt;
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The plans of a spec. Without spec.json, a single plan folder counts as the only plan. */
function plansOf(ctx, specDir, specText) {
  if (specText !== null) {
    const spec = parseJson(specText);
    const { errors } = validateSpecObject(spec);
    return { plans: errors.length > 0 ? [] : spec.plans, errors };
  }
  let ids = [];
  try {
    ids = ctx.fs.readdirSync(path.join(specDir, "plans"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {}
  if (ids.length === 1) return { plans: [{ id: ids[0] }], errors: [] };
  return { plans: [], errors: [{ path: "spec.json", message: `missing, and there are ${ids.length} plan folders instead of one` }] };
}

/** With `"full"`, a folder with several plans needs a spec.json. */
export function assertSinglePlan(ctx, specDir) {
  const { errors } = plansOf(ctx, specDir, null);
  if (errors.length > 0) fail("E_PLAN_INVALID", { errors }, "A spec without spec.json must have exactly one plan");
}

const contractsOf = (plan) =>
  (Array.isArray(plan?.contracts) ? plan.contracts : [])
    .filter((c) => typeof c === "string" && c && !path.isAbsolute(c))
    .map(contractName)
    .filter((c) => c !== ".." && !c.startsWith("../"));

/**
 * Whether a contract is named by the real path of its file, in POSIX form; only a leading `./` may be added. Otherwise
 * one file has several names, and a change of it could pass under a name that nobody checks.
 */
export const isRealName = (specDir, contract) =>
  toPosix(path.relative(resolveRealPath(specDir), resolveRealPath(path.resolve(specDir, contract)))) === contract.replace(/^\.\//, "");

/**
 * What else rests on this contract of the run: plans that are closed or in its group, or the approved spec itself.
 * Reads the approved text from the commit `run.base`, because an agent can edit the working files.
 */
export function contractUsers(ctx, specDir, run, contract, baseline) {
  const { planId, base } = run;
  // Otherwise naming such a file as a contract would let a reviewer approve a change of it.
  if (["spec.json", "design.md"].includes(contract) || (contract.startsWith("plans/") && !contract.startsWith(`plans/${planId}/`))) return ["the approved spec"];
  const specRel = specRelOf(ctx, specDir);
  const read = (name) => {
    const res = git(ctx.paths.repoRoot, ["show", `${base}:${path.posix.join(specRel, name)}`], ctx.gitOpts);
    return res.error || res.status !== 0 ? null : res.stdout;
  };
  const specText = read("spec.json");
  const { plans, errors } = plansOf(ctx, specDir, specText);
  if (errors.length > 0) return ["unknown plans, because the approved spec.json cannot be read"];
  const group = plans.find((p) => p.id === planId)?.group;
  const isClosedPlan = ({ id, group: other }) => {
    if (baseline?.settled.includes(id) || /^Outcome: closed\r?$/.test(read(`plans/${id}/handover.md`)?.split("\n", 1)[0] ?? "")) return true;
    if (other === undefined) return false;
    return isPlanClosedOnBranch(ctx.paths.repoRoot, worktreeBranchFor(parseJson(specText).id, id), path.posix.join(specRel, "plans", id, "handover.md"), ctx.gitOpts);
  };
  return plans
    .filter((p) => p.id !== planId && contractsOf(parseJson(read(`plans/${p.id}/plan.json`))).includes(contract))
    .filter((p) => (group !== undefined && p.group === group) || isClosedPlan(p))
    .map((p) => p.id);
}

/**
 * Makes `texts`, `{ "plans/<id>/plan.json": text, ... }`, the approved text of one plan and adds `entry`, if any, to
 * `amendments`. `planFp` is the fingerprint that the run still has.
 */
export async function approveTexts(ctx, specDir, { planId, planFp, texts, entry }) {
  // Without a baseline (autonomy became "full" during the run), the next start makes one from the files of then.
  if (!readBaseline(ctx, specDir)) return;
  await updateBaseline(ctx, specDir, (baseline) => {
    for (const [name, text] of Object.entries(texts)) baseline.files[name] = hashText(text);
    // When the last entry of this plan is not what the run has, a kill came before it was applied.
    const last = baseline.amendments.findLastIndex((a) => a.planId === planId);
    if (last !== -1 && baseline.amendments[last].newFp !== planFp) baseline.amendments.splice(last, 1);
    if (entry) baseline.amendments.push({ planId, ...entry });
  });
}

/** Files, closed plans, config and commits as they are now; with `planId` only what that plan needs. */
function readState(ctx, specDir, baseline, planId) {
  const files = {};
  const take = (name) => {
    let text = null;
    try {
      text = ctx.fs.readFileSync(path.join(specDir, name), "utf8");
    } catch {} // null: missing, or not a file
    files[name] = text === null ? null : hashText(text);
    return text;
  };
  const { plans, errors } = plansOf(ctx, specDir, take("spec.json"));
  if (take("design.md") === null && !Object.hasOwn(baseline.files, "design.md")) delete files["design.md"];
  const ids = planId ? [planId] : plans.map((p) => p.id);
  for (const id of ids) {
    const plan = parseJson(take(`plans/${id}/plan.json`));
    take(`plans/${id}/plan.md`);
    for (const contract of contractsOf(plan)) take(contract);
  }
  const deps = planId ? (plans.find((p) => p.id === planId)?.deps ?? []) : [];
  const state = { files, errors, closed: [...ids, ...deps].filter((id) => isClosed(specDir, id, ctx.fs)) };
  if (planId) return state;

  for (const name of Object.keys(baseline.files)) if (!Object.hasOwn(files, name)) take(name);
  const { config } = readConfig(ctx.paths, { bundleRoot: ctx.bundleRoot, fs: ctx.fs });
  const sorted = (_key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
  const log = git(ctx.paths.repoRoot, ["rev-list", `${baseline.startCommit}..HEAD`], ctx.gitOpts);
  if (log.error || log.status !== 0) corrupt(ctx, specDir, `startCommit ${baseline.startCommit} is not in this repository`);
  return { ...state, config: sha256(JSON.stringify(config, sorted)), commits: log.stdout.split("\n").filter(Boolean) };
}

const unknownCommits = (baseline, state) => (state.commits ?? []).filter((c) => !baseline.ledger.some((e) => e.commit === c));
const newlyClosed = (baseline, state) => state.closed.filter((id) => !baseline.settled.includes(id));
const changedFiles = (baseline, state) => Object.keys(state.files).filter((f) => state.files[f] !== (baseline.files[f] ?? null));

const changesBetween = (baseline, state) =>
  [
    ...changedFiles(baseline, state).map((f) => `file ${f}`),
    ...newlyClosed(baseline, state).map((id) => `outcome ${id}`),
    ...(state.config !== undefined && state.config !== baseline.config ? ["config"] : []),
    ...unknownCommits(baseline, state).map((c) => `commit ${c}`)
  ].sort();

/** One line per difference, sorted. With `planId` only what that plan needs, without config and commits. */
export function baselineChanges(ctx, baseline, { planId } = {}) {
  return changesBetween(baseline, readState(ctx, path.join(ctx.paths.repoRoot, baseline.specDir), baseline, planId));
}

const emptyBaseline = (ctx, specDir, startCommit) => ({
  schema: "d3n-swarm/baseline@1",
  specDir: specRelOf(ctx, specDir),
  startCommit,
  createdAt: ctx.now().toISOString(),
  config: null,
  files: {},
  ledger: [],
  amendments: [],
  settled: [],
  parked: {},
  merging: null,
  opening: []
});

/** Creates the baseline when it is missing, otherwise returns the stored one unchanged. */
export function ensureBaseline(ctx, specDir) {
  return locked(ctx, specDir, () => {
    const stored = readBaseline(ctx, specDir);
    if (stored) return stored;
    const { repoRoot, swarmDir } = ctx.paths;
    if (!isClean(repoRoot, { excludeDirs: [swarmDir], ...ctx.gitOpts })) {
      fail("E_BAD_BASE", { reason: "dirty working tree" }, "Working tree has uncommitted changes");
    }
    const baseline = emptyBaseline(ctx, specDir, head(repoRoot, ctx.gitOpts));
    const { files, closed, config, errors } = readState(ctx, specDir, baseline);
    if (errors.length > 0) fail("E_PLAN_INVALID", { errors }, "The spec is invalid");
    // An ignored spec leaves the tree clean, too.
    const tree = git(repoRoot, ["ls-tree", "-r", "--name-only", "-z", "HEAD"], ctx.gitOpts);
    const committed = new Set(String(tree.stdout ?? "").split("\0"));
    const missing = Object.keys(files).filter((f) => files[f] !== null && !committed.has(path.posix.join(baseline.specDir, f)));
    if (missing.length > 0) fail("E_BAD_BASE", { reason: "spec not committed", files: missing }, `Commit the spec first: ${missing.join(", ")}`);
    return writeBaseline(ctx, specDir, { ...baseline, config, files, settled: closed });
  });
}

export function assertNotHalted(ctx, specDir) {
  const halt = readHalt(ctx, specDir);
  if (halt) fail("E_SPEC_HALTED", halt, `The spec waits for a human: ${halt.reason}`);
}

/** Throws when the spec is halted, and halts it when a file or outcome differs. */
export async function assertBaseline(ctx, baseline, { planId } = {}) {
  const specDir = path.join(ctx.paths.repoRoot, baseline.specDir);
  assertNotHalted(ctx, specDir);
  const changes = baselineChanges(ctx, baseline, { planId }).filter((c) => /^(file|outcome) /.test(c));
  if (changes.length === 0) return;
  const text = `The spec differs from its baseline: ${changes.join(", ")}`;
  await writeHalt(ctx, specDir, text);
  fail("E_BASELINE_CHANGED", { changes }, text);
}

/** The merge base of HEAD and the default branch, else HEAD. */
function mergeBase(ctx) {
  const { repoRoot } = ctx.paths;
  const { config } = readConfig(ctx.paths, { bundleRoot: ctx.bundleRoot, fs: ctx.fs });
  const name = config?.defaultBranch ?? "main";
  if (branchExists(repoRoot, name, ctx.gitOpts)) {
    const res = git(repoRoot, ["merge-base", "HEAD", `refs/heads/${name}`], ctx.gitOpts);
    if (!res.error && res.status === 0) return res.stdout.trim();
  }
  return head(repoRoot, ctx.gitOpts);
}

/**
 * Reads what a human is asked to approve: `{ problem, startCommit, halt, changes, accept }`. `accept()` stores
 * exactly what was read here. `problem` says why there is no usable baseline; then it makes a new one.
 */
export function readApproval(ctx, specDir) {
  const rawBaseline = () => {
    try {
      return ctx.fs.readFileSync(autoFile(ctx, specDir, "baseline.json"), "utf8");
    } catch (err) {
      return err?.code;
    }
  };
  const seen = rawBaseline();
  const halt = readHalt(ctx, specDir);
  let stored = null;
  let state = null;
  let problem = null;
  try {
    stored = readBaseline(ctx, specDir);
    if (stored) state = readState(ctx, specDir, stored);
    else problem = "missing";
  } catch (err) {
    if (err?.code !== "E_STATE_CORRUPT") throw err;
    problem = `damaged: ${err.details.reason}`;
  }
  const base = problem ? emptyBaseline(ctx, specDir, mergeBase(ctx)) : stored;
  state ??= readState(ctx, specDir, base);
  if (state.errors.length > 0) fail("E_PLAN_INVALID", { errors: state.errors }, "The spec is invalid, so it cannot be approved");

  const accept = () =>
    locked(ctx, specDir, () => {
      if (rawBaseline() !== seen) fail("E_STALE_REV", { reason: "baseline.json changed" }, "The baseline changed while the question was open; run spec approve again");
      if (seen === "EISDIR") ctx.fs.rmSync(autoFile(ctx, specDir, "baseline.json"), { recursive: true }); // a rename cannot replace a folder
      writeBaseline(ctx, specDir, {
        ...base,
        config: state.config,
        files: { ...base.files, ...state.files },
        ledger: [...base.ledger, ...unknownCommits(base, state).map((commit) => ({ commit, kind: "approve", planId: null }))],
        settled: [...base.settled, ...newlyClosed(base, state)]
      });
      // A halt that came while the question was open was not seen, so it stays.
      if (JSON.stringify(readHalt(ctx, specDir)) === JSON.stringify(halt)) {
        ctx.fs.rmSync(autoFile(ctx, specDir, "halt.json"), { recursive: true, force: true });
      }
    });
  return { problem, startCommit: base.startCommit, halt, changes: changesBetween(base, state), accept };
}
