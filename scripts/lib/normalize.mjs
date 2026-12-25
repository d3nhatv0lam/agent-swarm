/**
 * Normalises harness-specific PreToolUse payloads into one shape:
 *   { harness, event, sessionId, rootSessionId, toolName, commands[], editPaths[], fileChanges[], cwd, repoRoot }
 * - agy: verified against real payloads (tests/fixtures/agy, 2026-12-06).
 * - claude / codex: based on published docs; UNVERIFIED until probed (see PROBE_GUIDE.md).
 * editPaths are absolute (resolved against the payload cwd) so callers can compare roots.
 */

import path from "node:path";

const AGY_FILE_TOOLS = new Set(["edit_file", "write_file"]);
const CLAUDE_FILE_KEYS = { Edit: "file_path", Write: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };
const CLAUDE_SHELLS = { Bash: "bash", PowerShell: "powershell" };
const CODEX_SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "container.exec"]);
const PATCH_PATH = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
const SUBAGENT_TRANSCRIPT_RE = /(?:^|[\\/])subagents[\\/](agent-[A-Za-z0-9_-]+)\.jsonl$/i;

const str = (v) => (typeof v === "string" && v.length > 0 ? v : null);

export function normalizeRoleName(raw) {
  const s = str(raw)?.trim();
  if (!s) return null;
  const cleaned = s.replace(/^@/, "").replace(/^agent-swarm:/i, "").toLowerCase().replaceAll("_", "-"); // Codex agents are exported as code_agent
  return cleaned || null;
}

export function matchSubagentTranscript(transcriptPath) {
  const s = str(transcriptPath);
  if (!s) return null;
  const m = s.match(SUBAGENT_TRANSCRIPT_RE);
  return m ? m[1] : null;
}

const WIN32_BASE_RE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/;

export function resolvePayloadPath(base, p) {
  if (process.platform === "win32" || (typeof base === "string" && WIN32_BASE_RE.test(base))) {
    return path.win32.resolve(base, p);
  }
  return path.resolve(base, p);
}

function resolveAll(paths, base) {
  return paths.filter(Boolean).map((p) => resolvePayloadPath(base, p));
}

export function patchPaths(text) {
  return typeof text === "string" ? [...text.matchAll(PATCH_PATH)].map((m) => m[1].trim()) : [];
}

function parsePatchChanges(text, cwd) {
  if (typeof text !== "string" || !text.includes("*** ")) return [];
  const changes = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (cur.op === "Delete") {
      changes.push({ path: cur.path, full: true, content: "", hunks: [] });
    } else if (cur.op === "Add") {
      const added = cur.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
      changes.push({ path: cur.path, full: true, content: added.join("\n"), hunks: [] });
    } else if (cur.op === "Update") {
      const chunks = [];
      let chunk = [];
      for (const l of cur.lines) {
        if (l.startsWith("@@")) {
          if (chunk.length) chunks.push(chunk);
          chunk = [];
        } else if (!l.startsWith("\\ No newline")) {
          chunk.push(l);
        }
      }
      if (chunk.length) chunks.push(chunk);
      const added = cur.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
      const hasRemoved = cur.lines.some((l) => l.startsWith("-"));
      let hunks = [];
      let unsimulatable = false;
      for (const c of chunks) {
        const oldLines = c.filter((l) => l.startsWith(" ") || l.startsWith("-")).map((l) => l.slice(1));
        const newLines = c.filter((l) => l.startsWith(" ") || l.startsWith("+")).map((l) => l.slice(1));
        const badLine = c.some((l) => l.length > 0 && !l.startsWith(" ") && !l.startsWith("+") && !l.startsWith("-"));
        if (badLine || (oldLines.length === 0 && newLines.length > 0)) {
          unsimulatable = true;
          break;
        }
        if (oldLines.length > 0) {
          hunks.push({ oldText: oldLines.join("\n"), newText: newLines.join("\n"), replaceAll: false });
        }
      }
      if (unsimulatable) hunks = [];
      const hasDiff = added.length > 0 || hasRemoved;
      if (cur.moveTo && cur.moveTo !== cur.path) {
        changes.push({ path: cur.path, full: true, content: "", hunks: [] });
        changes.push({ path: cur.moveTo, full: false, content: null, hunks: [] });
      } else {
        changes.push({ path: cur.path, full: false, content: hasDiff ? added.join("\n") : null, hunks });
      }
    }
    cur = null;
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const header = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/);
    if (header) {
      flush();
      cur = { op: header[1], path: resolvePayloadPath(cwd, header[2].trim()), moveTo: null, lines: [] };
      continue;
    }
    const move = cur && line.match(/^\*\*\* Move to: (.+)$/);
    if (move) {
      cur.moveTo = resolvePayloadPath(cwd, move[1].trim());
      continue;
    }
    if (/^\*\*\* End Patch\b/.test(line)) {
      flush();
      continue;
    }
    if (cur) cur.lines.push(line);
  }
  flush();
  return changes;
}

function fromAgy(p) {
  const name = String(p?.toolCall?.name ?? "");
  const args = p?.toolCall?.args ?? {};
  const cwd = str(p?.cwd) ?? process.cwd();
  const commands = [];
  const commandEntries = [];
  const editPaths = [];
  const fileChanges = [];

  if (str(args.CommandLine)) {
    commands.push(args.CommandLine);
    commandEntries.push({ command: args.CommandLine, cwd });
  }
  if (name.endsWith("run_checks") && Array.isArray(args.commands)) {
    const checksBase = str(args.cwd) ? resolvePayloadPath(cwd, args.cwd) : cwd;
    for (const c of args.commands) {
      const cmd = str(c?.command);
      if (!cmd) continue;
      const cmdCwd = str(c?.cwd) ? resolvePayloadPath(checksBase, c.cwd) : checksBase;
      commands.push(cmd);
      commandEntries.push({ command: cmd, cwd: cmdCwd });
    }
  }
  if (AGY_FILE_TOOLS.has(name) && str(args.Path)) {
    const abs = resolvePayloadPath(cwd, args.Path);
    editPaths.push(abs);
    if (name === "write_file") {
      const hasContent = typeof args.Content === "string";
      const append = Boolean(args.Append);
      fileChanges.push({ path: abs, full: hasContent && !append, append, content: hasContent ? args.Content : null, hunks: [] });
    } else if (Array.isArray(args.Edits)) {
      const ok = args.Edits.length > 0 && args.Edits.every((e) => typeof e?.Replacement === "string");
      const hunks = ok
        ? args.Edits.map((e) => ({ oldText: typeof e.Target === "string" ? e.Target : null, newText: e.Replacement, replaceAll: true }))
        : [];
      fileChanges.push({ path: abs, full: false, simultaneous: true, content: ok ? hunks.map((h) => h.newText).join("\n") : null, hunks });
    } else if (typeof args.Replacement === "string") {
      const hunks = [{ oldText: typeof args.Target === "string" ? args.Target : null, newText: args.Replacement, replaceAll: true }];
      fileChanges.push({ path: abs, full: false, content: args.Replacement, hunks });
    } else {
      fileChanges.push({ path: abs, full: false, content: null, hunks: [] });
    }
  }
  if (name.endsWith("apply_edits")) {
    const base = str(args.cwd) ? resolvePayloadPath(cwd, args.cwd) : cwd;
    if (str(args.verify)) {
      commands.push(args.verify);
      commandEntries.push({ command: args.verify, cwd: base });
    }
    let rawEdits = args.edits;
    if (typeof rawEdits === "string") {
      try { rawEdits = JSON.parse(rawEdits); } catch {}
    }
    const edits = Array.isArray(rawEdits) ? rawEdits : [];
    for (const e of edits) {
      if (!str(e?.path)) continue;
      const abs = resolvePayloadPath(base, e.path);
      editPaths.push(abs);
      if (typeof e.create === "string") {
        fileChanges.push({ path: abs, full: true, content: e.create, hunks: [] });
      } else if (Array.isArray(e.hunks) && e.hunks.length > 0 && e.hunks.every((h) => typeof h?.replacement === "string")) {
        const hunks = e.hunks.map((h) => ({
          oldText: typeof h.target === "string" ? h.target : null,
          newText: h.replacement,
          replaceAll: Boolean(h.replaceAll),
          ...(h.startLine !== undefined ? { startLine: h.startLine } : {}),
          ...(h.endLine !== undefined ? { endLine: h.endLine } : {})
        }));
        fileChanges.push({ path: abs, full: false, content: hunks.map((h) => h.newText).join("\n"), hunks });
      } else {
        fileChanges.push({ path: abs, full: false, content: null, hunks: [] });
      }
    }
  }

  const conversationId = str(p?.conversationId);
  const rootConversationId = str(p?.rootConversationId) ?? conversationId;
  const isSubagent = Boolean(conversationId && rootConversationId && conversationId !== rootConversationId);
  const agentId = isSubagent ? conversationId : null;

  return {
    harness: "agy",
    event: str(p?.hookEventName) ?? "PreToolUse",
    sessionId: conversationId,
    rootSessionId: rootConversationId,
    agentId,
    agentType: null,
    isSubagent,
    toolName: name,
    commands,
    commandEntries,
    editPaths,
    fileChanges,
    cwd,
    repoRoot: str(p?.workspacePaths?.[0]) ?? cwd
  };
}

function fromClaude(p, env) {
  const name = String(p?.tool_name ?? "");
  const input = p?.tool_input ?? {};
  const cwd = str(p?.cwd) ?? str(env.CLAUDE_PROJECT_DIR) ?? process.cwd();
  const key = CLAUDE_FILE_KEYS[name];
  const editPaths = key ? resolveAll([str(input[key])], cwd) : [];
  const fileChanges = [];
  if (editPaths.length === 1) {
    const abs = editPaths[0];
    if (name === "Write") {
      const ok = typeof input.content === "string";
      fileChanges.push({ path: abs, full: ok, content: ok ? input.content : null, hunks: [] });
    } else if (name === "Edit") {
      const ok = typeof input.new_string === "string";
      const hunks = ok
        ? [{ oldText: typeof input.old_string === "string" ? input.old_string : null, newText: input.new_string, replaceAll: Boolean(input.replace_all) }]
        : [];
      fileChanges.push({ path: abs, full: false, content: ok ? input.new_string : null, hunks });
    } else if (name === "MultiEdit") {
      const ok = Array.isArray(input.edits) && input.edits.length > 0 && input.edits.every((e) => typeof e?.new_string === "string");
      const hunks = ok
        ? input.edits.map((e) => ({
            oldText: typeof e.old_string === "string" ? e.old_string : null,
            newText: e.new_string,
            replaceAll: Boolean(e.replace_all)
          }))
        : [];
      fileChanges.push({ path: abs, full: false, content: ok ? hunks.map((h) => h.newText).join("\n") : null, hunks });
    } else if (name === "NotebookEdit") {
      const ok = typeof input.new_source === "string";
      fileChanges.push({ path: abs, full: false, content: ok ? input.new_source : null, hunks: [] });
    }
  }
  const shell = CLAUDE_SHELLS[name];
  const commands = shell && str(input.command) ? [input.command] : [];
  const rootSessionId = str(p?.session_id);
  const agentId = str(p?.agent_id) ?? str(p?.subagent_id) ?? matchSubagentTranscript(p?.transcript_path);
  const agentType = normalizeRoleName(p?.agent_type ?? p?.subagent_type);
  const isSubagent = Boolean(agentId || (agentType && agentType !== "orchestrator"));
  const sessionId = agentId ?? (isSubagent && rootSessionId ? `${rootSessionId}#role:${agentType}` : rootSessionId);
  return {
    harness: "claude",
    event: str(p?.hook_event_name) ?? "PreToolUse",
    sessionId,
    rootSessionId,
    agentId,
    agentType,
    isSubagent,
    toolName: name,
    commands,
    commandEntries: commands.map((command) => ({ command, cwd, shell })),
    editPaths,
    fileChanges,
    cwd,
    repoRoot: str(env.CLAUDE_PROJECT_DIR) ?? cwd
  };
}

function fromCodex(p) {
  const name = String(p?.tool_name ?? "");
  const input = p?.tool_input ?? {};
  const cwd = str(p?.cwd) ?? process.cwd();
  const isDirectPatchArgv =
    CODEX_SHELL_TOOLS.has(name) &&
    Array.isArray(input.command) &&
    input.command.length === 2 &&
    input.command[0] === "apply_patch" &&
    typeof input.command[1] === "string";
  const raw = Array.isArray(input.command) ? input.command.join(" ") : str(input.command);
  const commands = CODEX_SHELL_TOOLS.has(name) && !isDirectPatchArgv && raw ? [raw] : [];
  const patchText =
    name === "apply_patch"
      ? str(input.patch) ?? str(input.input) ?? raw
      : isDirectPatchArgv
        ? input.command[1]
        : raw;
  const rootSessionId = str(p?.session_id);
  const agentId = str(p?.agent_id) ?? str(p?.subagent_id) ?? matchSubagentTranscript(p?.transcript_path);
  const agentType = normalizeRoleName(p?.agent_type ?? p?.subagent_type);
  const isSubagent = Boolean(agentId || (agentType && agentType !== "orchestrator"));
  const sessionId = agentId ?? (isSubagent && rootSessionId ? `${rootSessionId}#role:${agentType}` : rootSessionId);
  return {
    harness: "codex",
    event: str(p?.hook_event_name) ?? "PreToolUse",
    sessionId,
    rootSessionId,
    agentId,
    agentType,
    isSubagent,
    toolName: name,
    commands,
    commandEntries: commands.map((command) => ({ command, cwd })),
    editPaths: resolveAll(patchPaths(patchText), cwd),
    fileChanges: parsePatchChanges(patchText, cwd),
    cwd,
    repoRoot: cwd
  };
}

export function normalize(harness, payload, env = process.env) {
  switch (harness) {
    case "agy":
      return fromAgy(payload);
    case "claude":
      return fromClaude(payload, env);
    case "codex":
      return fromCodex(payload);
    default:
      throw new Error(`Unknown harness "${harness}"`);
  }
}
