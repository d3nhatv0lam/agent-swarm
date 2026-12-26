import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isFull } from "../baseline.mjs";
import { MAX_FILE_BYTES, RULE_OF, SwarmError, fail } from "../errors.mjs";
import { formatUtcStamp } from "../run.mjs";
import { readConfig } from "../schema.mjs";

export { MAX_FILE_BYTES, RULE_OF, SwarmError, fail, formatUtcStamp };

export const DEFAULT_RETRIES = Object.freeze({
  maxAttempts: 2,
  maxReopens: 2,
  maxReviewStarts: 3,
  maxQuotaRetries: 6
});

export function readRetryCaps(paths, { bundleRoot, fs: fsImpl, run } = {}) {
  const cfg = readConfig(paths, { bundleRoot, fs: fsImpl });
  const r = cfg.status === "ok" && cfg.config?.retries ? cfg.config.retries : {};
  const extra = run?.escalated ? 1 : 0;
  return Object.fromEntries(
    Object.entries(DEFAULT_RETRIES).map(([key, def]) => [key, (Number.isInteger(r[key]) ? r[key] : def) + extra])
  );
}

/** `{ hint }` for a reached retry cap with autonomy "full", else `{}`. */
export function capHint(paths, run, { bundleRoot, fs: fsImpl } = {}) {
  if (!isFull(readConfig(paths, { bundleRoot, fs: fsImpl }).config)) return {};
  return {
    hint: run.escalated
      ? "a retry cap is reached and the run was already escalated; run d3n-swarm park --reason <text> --token <token>"
      : "a retry cap is reached; run d3n-swarm escalate --reason <text> --token <token> for one more round"
  };
}

export function parseFlags(args = [], spec = {}) {
  const valueFlags = new Set(spec.value ?? []);
  const repeatableFlags = new Set(spec.repeatable ?? []);
  const boolFlags = new Set(spec.bool ?? ["--json"]);
  const allowEmpty = new Set(spec.allowEmpty ?? []);
  const maxPositionals = spec.maxPositionals ?? 0;

  const flags = {};
  for (const f of boolFlags) {
    flags[f.replace(/^--/, "")] = false;
  }
  for (const f of repeatableFlags) {
    flags[f.replace(/^--/, "")] = [];
  }
  const positionals = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("-")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const flag = arg.slice(0, eqIdx);
        const val = arg.slice(eqIdx + 1);
        const isValue = valueFlags.has(flag);
        const isRepeatable = repeatableFlags.has(flag);
        if (!isValue && !isRepeatable) {
          fail("E_USAGE", { arg }, `Unknown argument: ${arg}`);
        }
        const key = flag.replace(/^--/, "");
        if (isValue && Object.hasOwn(flags, key)) {
          fail("E_USAGE", { flag }, `Duplicate ${flag} flag`);
        }
        if (val === "" && !allowEmpty.has(flag)) {
          fail("E_USAGE", { flag }, `Missing value for ${flag}`);
        }
        if (isRepeatable) {
          flags[key].push(val);
        } else {
          flags[key] = val;
        }
        continue;
      }

      if (boolFlags.has(arg)) {
        flags[arg.replace(/^--/, "")] = true;
        continue;
      }

      const isValue = valueFlags.has(arg);
      const isRepeatable = repeatableFlags.has(arg);
      if (isValue || isRepeatable) {
        const key = arg.replace(/^--/, "");
        if (isValue && Object.hasOwn(flags, key)) {
          fail("E_USAGE", { flag: arg }, `Duplicate ${arg} flag`);
        }
        const next = args[++i];
        if (next === undefined || next.startsWith("-") || (next === "" && !allowEmpty.has(arg))) {
          fail("E_USAGE", { flag: arg }, `Missing value for ${arg}`);
        }
        if (isRepeatable) {
          flags[key].push(next);
        } else {
          flags[key] = next;
        }
        continue;
      }

      fail("E_USAGE", { arg }, `Unknown argument: ${arg}`);
    }

    if (positionals.length >= maxPositionals) {
      fail("E_USAGE", { arg }, `Unexpected argument: ${arg}`);
    }
    positionals.push(arg);
  }

  return { flags, positionals };
}

export function exitFor(code) {
  if (code === "E_USAGE") return 64;
  if (code === "E_LOCK_BUSY") return 73;
  return 2;
}

export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function hashToken(token) {
  return `sha256:${crypto.createHash("sha256").update(token, "utf8").digest("hex")}`;
}

export function checkToken(run, token) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
    fail("E_NOT_OWNER", { reason: "invalid token format" }, "Owner token missing or invalid");
  }
  const expected = typeof run?.owner?.tokenHash === "string" ? run.owner.tokenHash : "";
  const actualBuf = Buffer.from(hashToken(token), "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    fail("E_NOT_OWNER", { reason: "token mismatch" }, "Owner token does not match current run owner");
  }
}

export function envelope(resultOrError) {
  if (resultOrError instanceof SwarmError) {
    return {
      ok: false,
      code: resultOrError.code,
      rule: resultOrError.rule ?? null,
      message: resultOrError.message,
      details: resultOrError.details ?? {}
    };
  }
  return {
    ok: true,
    ...(resultOrError ?? {})
  };
}

export function readJsonCapped(fsImpl, filePath) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  try {
    return JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function planDirAbs(paths, run, fsImpl = fs) {
  const pd = run?.planDir;
  if (
    typeof pd !== "string" ||
    !pd ||
    path.isAbsolute(pd) ||
    pd.startsWith("/") ||
    pd.includes("\\") ||
    pd.split("/").includes("..")
  ) {
    fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
  }

  let repoReal;
  try {
    repoReal = fsImpl.realpathSync(paths.repoRoot);
  } catch {
    fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
  }

  const candidate = path.resolve(paths.repoRoot, pd);
  try {
    const planReal = fsImpl.realpathSync(candidate);
    if (planReal !== repoReal && !planReal.startsWith(repoReal + path.sep)) {
      fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
    }
    return planReal;
  } catch (err) {
    if (err instanceof SwarmError) throw err;
    if (err?.code === "ENOENT") {
      try {
        const lst = fsImpl.lstatSync(candidate);
        if (lst.isSymbolicLink()) {
          fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
        }
      } catch (lErr) {
        if (lErr instanceof SwarmError) throw lErr;
      }

      let ancestor = path.dirname(candidate);
      while (true) {
        try {
          const ancestorReal = fsImpl.realpathSync(ancestor);
          if (ancestorReal !== repoReal && !ancestorReal.startsWith(repoReal + path.sep)) {
            fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
          }
          return candidate;
        } catch (ancErr) {
          if (ancErr instanceof SwarmError) throw ancErr;
          if (ancErr?.code === "ENOENT") {
            try {
              const ancStat = fsImpl.lstatSync(ancestor);
              if (ancStat.isSymbolicLink()) {
                fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
              }
            } catch (lErr) {
              if (lErr instanceof SwarmError) throw lErr;
            }
            const parent = path.dirname(ancestor);
            if (parent === ancestor) {
              fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
            }
            ancestor = parent;
            continue;
          }
          fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
        }
      }
    }
    fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
  }
}

export const FIX_HINTS = Object.freeze({
  E_USAGE: "check command usage and flags",
  E_NO_REPO: "run inside a git repository",
  E_NO_RUN: "run d3n-swarm start <planDir> --as <harness>",
  E_RUN_EXISTS: "run d3n-swarm status or close/abort the active run",
  E_BAD_BASE: "use a clean working tree on a branch that is not protected: git switch -c <name>, or ask the user to change publish.protectedBranches in the repo config",
  E_PLAN_INVALID: "fix plan.json, plan.md, config.json, or contract paths and retry",
  E_BUNDLE_WRITE: "reinstall agent-swarm so the bundle is outside the repo, and keep bundle/hook files unmodified",
  E_NOT_OWNER: "run d3n-swarm resume --as <harness> or pass the current --token",
  E_TAKEOVER_REQUIRED: "run d3n-swarm takeover --as <harness> from an interactive TTY",
  E_HUMAN_REQUIRED: "run the command from an interactive TTY and type the confirmation text",
  E_PAUSED: "run d3n-swarm resume from an interactive TTY",
  E_HEAD_MOVED: "restore HEAD to base, or pause and resume to rebase base to HEAD",
  E_PLAN_CHANGED: "restore the frozen plan files or amend the plan",
  E_STATE_CORRUPT: "run d3n-swarm abort from an interactive TTY",
  E_STALE_REV: "run d3n-swarm status to refresh state and retry",
  E_LOCK_BUSY: "wait for the active writer to finish and retry",
  E_ARCHIVE_FAILED: "resolve the archive/handover conflict and retry",
  E_TASKS_OPEN: "complete all open tasks before starting reviews or closing the run",
  E_OUT_OF_SCOPE: "revert or move edits outside the task owns globs",
  E_REVIEW_INVALID: "re-run the review for the current contentFp with a valid reviewer",
  E_AMEND_NEEDS_HUMAN: "run d3n-swarm plan amend from an interactive TTY with human confirmation",
  E_MODEL_NOT_ALLOWED: "select a model listed in details.allowed (from the plan, the repo config, or models.json)",
  E_MODEL_DIVERSITY: "select a reviewer model different from the implementer model",
  E_BAD_TASK_STATE: "check task state with d3n-swarm status before transitioning",
  E_ATTEMPTS_EXHAUSTED: "escalate to a human; a retry cap is reached",
  E_DEPS_OPEN: "complete all dependency tasks or plans before starting",
  E_TEST_GLOB_IN_BUILDER: "move test-shaped globs from builder tasks to a test-agent task",
  E_NO_EVIDENCE: "run d3n-swarm verify --token <token>; after a group merge there is no run to verify: the merged code fails its tests, so stop and let a human decide on the fix",
  E_MERGE_UNVERIFIED: "run d3n-swarm spec worktree verify-merge <specDir> --group <group> --apply again to repeat the tests; if they fail, stop and let a human fix the branch, reset it, or delete the record (see README; git for-each-ref refs/swarm lists it)",
  E_NO_LESSONS: "add a draft handover.md with ## Pitfalls & Lessons and update docs/LESSONS.md or record a Lessons: none reason",
  E_MODELS_INVALID: "fix models.json to satisfy the models schema",
  E_SHIM_FOREIGN: "remove or replace the foreign shim at the target path",
  E_ROLE_UNKNOWN: "specify a valid swarm role name",
  E_BASELINE_CHANGED: "stop: something differs from what a human approved; a human must check it and run d3n-swarm spec approve <specDir> from an interactive TTY",
  E_SPEC_HALTED: "stop: the spec waits for a human, who runs d3n-swarm spec approve <specDir> from an interactive TTY",
  E_PLAN_PARKED: "go on with a plan that does not depend on this one; only a human can take it up again",
  E_UNATTENDED_BLOCKED: "fix what details.reason names, then run the command again",
  E_INTERNAL: "inspect error details and report an internal swarm error"
});

export function formatRefusal(err) {
  const hint = typeof err.details?.hint === "string" ? err.details.hint : (FIX_HINTS[err.code] ?? err.message);
  return `${err.code} (${err.rule ?? "none"}): ${hint}`;
}
