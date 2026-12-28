import nodeFs from "node:fs";
import path from "node:path";
import { changedPaths } from "./git.mjs";
import { relativeTo, resolveRealPath } from "./glob.mjs";
import { readConfig } from "./schema.mjs";

const IS_WIN = process.platform === "win32";

export const SKILL_ROLES = Object.freeze([
  "code-agent",
  "test-agent",
  "docs-agent",
  "spec-reviewer",
  "quality-reviewer",
  "security-agent",
  "ui-agent"
]);

export const SKILLS_NOTE =
  "Read each listed SKILL.md before you start, and the files it refers to when you need them; paths inside a skill are relative to its own folder. Your role, this prompt and the plan win over a skill: skip any step that tells you to commit, push, start subagents or write outside your scope.";

export const WORKER_SKILLS_NOTE =
  "The workers of this run were told to follow these skills, listed per role. What a skill asks of its own role is not unrequested or out of scope, unless the plan or a contract says otherwise. Read one when a change looks unexplained, and review the result like any other code.";

// git names a retargeted symlink, a submodule or an untracked nested repo only by its own path, so parents of `dir` count too.
function folderChanged(changed, dir) {
  if (dir === null) return false;
  if (dir === "") return changed.length > 0;
  const d = IS_WIN ? dir.toLowerCase() : dir;
  const dPrefix = `${d}/`;
  return changed.some((raw) => {
    const p = (IS_WIN ? raw.toLowerCase() : raw).replace(/\/+$/, "");
    return p.length > 0 && (p === d || p.startsWith(dPrefix) || d.startsWith(`${p}/`));
  });
}

export function roleSkills(paths, role, { bundleRoot, fs, spawn, base } = {}) {
  const cfgOpts = {};
  if (bundleRoot !== undefined) cfgOpts.bundleRoot = bundleRoot;
  if (fs !== undefined) cfgOpts.fs = fs;

  const cfgRes = readConfig(paths, cfgOpts);
  if (cfgRes.status !== "ok") return null;

  const entries = cfgRes.config?.skills?.[role];
  if (!Array.isArray(entries) || entries.length === 0) return null;

  const unique = [...new Set(entries)];
  const realRepo = resolveRealPath(paths.repoRoot);

  let changed = null;
  let gitFailed = false;
  if (base !== undefined) {
    if (typeof base !== "string" || base.length === 0) {
      gitFailed = true;
    } else {
      try {
        changed = changedPaths(paths.repoRoot, base, spawn ? { spawn } : {});
      } catch {
        gitFailed = true;
      }
    }
  }

  const read = [];
  const missing = [];

  for (const entry of unique) {
    const skillDirAbs = path.join(paths.repoRoot, entry);
    const skillFileAbs = path.join(skillDirAbs, "SKILL.md");

    let st;
    try {
      st = nodeFs.statSync(skillFileAbs);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      missing.push({ path: entry, reason: "not-found" });
      continue;
    }

    let realFile;
    try {
      realFile = resolveRealPath(skillFileAbs);
    } catch {
      missing.push({ path: entry, reason: "not-found" });
      continue;
    }
    const relFile = relativeTo(realFile, realRepo);
    if (relFile === null || relFile === "") {
      missing.push({ path: entry, reason: "not-found" });
      continue;
    }

    if (base !== undefined) {
      if (gitFailed) {
        missing.push({ path: entry, reason: "changed" });
        continue;
      }
      const realDir = relativeTo(resolveRealPath(skillDirAbs), realRepo);
      const realFileDir = relativeTo(path.dirname(realFile), realRepo);
      if (folderChanged(changed, entry) || folderChanged(changed, realDir) || folderChanged(changed, realFileDir)) {
        missing.push({ path: entry, reason: "changed" });
        continue;
      }
    }

    // Absolute, because agents looked for a relative path in the installed bundle.
    read.push(skillFileAbs.split(path.sep).join("/"));
  }

  return read.length > 0 ? { note: SKILLS_NOTE, read, missing } : { read, missing };
}

// `start` asks after it has created the run, so an odd link must not throw.
function isSkill(repoRoot, dir) {
  try {
    return nodeFs.statSync(path.join(repoRoot, dir, "SKILL.md")).isFile();
  } catch {
    return false;
  }
}

/** Per role: the bundled skills that its prompt names, read from the prompt so that no second list can go stale, and those of the config. */
export function skillsByRole(bundleRoot, repoRoot, config) {
  return Object.fromEntries(SKILL_ROLES.map((role) => {
    const prompt = nodeFs.readFileSync(path.join(bundleRoot, "agents", `${role}.md`), "utf8");
    const builtin = [...new Set([...prompt.matchAll(/<bundle>\/skills\/([\w-]+)\/SKILL\.md/g)].map((m) => m[1]))];
    const own = config?.skills?.[role] ?? [];
    return [role, { builtin, config: own, missing: own.filter((dir) => !isSkill(repoRoot, dir)) }];
  }));
}

/** Folders in `agent-skills/` that hold a skill, but that no role lists: copied and then forgotten. */
export function unlistedSkills(repoRoot, config) {
  // Real paths, because a role may list a link to the folder.
  const real = (dir) => resolveRealPath(path.join(repoRoot, dir));
  let names;
  try {
    names = nodeFs.readdirSync(path.join(repoRoot, "agent-skills"));
  } catch {
    return [];
  }
  const listed = new Set(Object.values(config?.skills ?? {}).flat().filter((dir) => isSkill(repoRoot, dir)).map(real));
  return names.map((n) => `agent-skills/${n}`).filter((dir) => isSkill(repoRoot, dir) && !listed.has(real(dir))).sort();
}

export const unlistedText = (dir) => `${dir} has a SKILL.md, but no role lists it under skills in .swarm/config.json`;

/** The skills of a reviewer, plus the unchanged ones that the workers were told to follow. */
export function reviewSkills(paths, role, workerRoles, opts) {
  const own = roleSkills(paths, role, opts);
  const read = Object.fromEntries(
    workerRoles.map((r) => [r, roleSkills(paths, r, opts)?.read ?? []]).filter(([, files]) => files.length > 0)
  );
  if (Object.keys(read).length === 0) return own;
  return { ...(own ?? { read: [], missing: [] }), workers: { note: WORKER_SKILLS_NOTE, read } };
}
