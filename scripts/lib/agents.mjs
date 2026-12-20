/**
 * Canonical `agents/*.md` parser shared by runtime policy state and adapter exporters.
 * Supports scalar fields (`name`, `description`, `tier`, `readOnly`) and YAML string lists
 * (`tools`, `commandAllowlist`, `owns`, `mustNotTouch`), including inline empty `[]`.
 */

import fs from "node:fs";
import path from "node:path";

const cache = new Map();

function unquoteYaml(raw) {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

export function parseAgentMarkdown(raw, fallbackName = "") {
  const match = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    throw new Error(`Missing YAML frontmatter (${fallbackName})`);
  }
  const [, fmText, bodyRaw] = match;
  const scalars = {};
  const lists = {};
  let activeList = null;

  for (const line of fmText.split(/\r?\n/)) {
    const listItem = activeList ? line.match(/^\s+-\s+(.+)$/) : null;
    if (listItem) {
      lists[activeList].push(unquoteYaml(listItem[1]));
      continue;
    }
    activeList = null;
    const kv = line.match(/^([A-Za-z_]\w*):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rest] = kv;
    const val = rest.trim();
    if (val === "") {
      lists[key] = [];
      activeList = key;
    } else if (val === "[]") {
      lists[key] = [];
    } else {
      scalars[key] = unquoteYaml(val);
    }
  }

  return {
    name: scalars.name || fallbackName,
    description: scalars.description || "",
    tier: scalars.tier || null,
    readOnly: scalars.readOnly === "true",
    mainAgent: scalars.mainAgent === "true",
    subagent: scalars.subagent !== "false",
    tools: lists.tools ?? [],
    commandAllowlist: Object.hasOwn(lists, "commandAllowlist") ? lists.commandAllowlist : null,
    owns: Object.hasOwn(lists, "owns") ? lists.owns : null,
    mustNotTouch: Object.hasOwn(lists, "mustNotTouch") ? lists.mustNotTouch : null,
    frontmatter: fmText,
    body: bodyRaw.trim()
  };
}

export function loadAgents(agentsDir) {
  const dir = path.resolve(agentsDir);
  if (cache.has(dir)) return cache.get(dir);
  const map = new Map();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  } catch {
    return map;
  }
  for (const file of files) {
    try {
      const parsed = parseAgentMarkdown(fs.readFileSync(path.join(dir, file), "utf8"), path.basename(file, ".md"));
      map.set(parsed.name, parsed);
    } catch {}
  }
  cache.set(dir, map);
  return map;
}

export function loadRoleDefaults(bundleRoot) {
  if (!bundleRoot) return {};
  const agents = loadAgents(path.join(bundleRoot, "agents"));
  const defaults = {};
  for (const [name, a] of agents.entries()) {
    const entry = { readOnly: a.readOnly };
    if (a.commandAllowlist !== null) entry.commandAllowlist = a.commandAllowlist;
    if (a.owns !== null) entry.owns = a.owns;
    if (a.mustNotTouch !== null) entry.mustNotTouch = a.mustNotTouch;
    defaults[name] = entry;
  }
  return defaults;
}
