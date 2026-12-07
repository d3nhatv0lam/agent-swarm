/**
 * Normalises harness-specific PreToolUse payloads into one shape:
 *   { harness, event, sessionId, rootSessionId, toolName, commands[], editPaths[], cwd, repoRoot }
 * - agy: verified against real payloads (tests/fixtures/agy, 2026-12-06).
 * - claude / codex: based on published docs; UNVERIFIED until probed (see PROBE_GUIDE.md).
 * editPaths are absolute (resolved against the payload cwd) so callers can compare roots.
 */

import path from "node:path";

const AGY_FILE_TOOLS = new Set(["edit_file", "write_file"]);
const CLAUDE_FILE_KEYS = { Edit: "file_path", Write: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };
const CODEX_SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "container.exec"]);
const PATCH_PATH = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;

const str = (v) => (typeof v === "string" && v.length > 0 ? v : null);

function resolveAll(paths, base) {
  return paths.filter(Boolean).map((p) => path.resolve(base, p));
}

export function patchPaths(text) {
  return typeof text === "string" ? [...text.matchAll(PATCH_PATH)].map((m) => m[1].trim()) : [];
}

function fromAgy(p) {
  const name = String(p?.toolCall?.name ?? "");
  const args = p?.toolCall?.args ?? {};
  const cwd = str(p?.cwd) ?? process.cwd();
  const commands = [];
  const editPaths = [];

  if (str(args.CommandLine)) {
    commands.push(args.CommandLine);
  }
  if (name.endsWith("run_checks") && Array.isArray(args.commands)) {
    commands.push(...args.commands.map((c) => str(c?.command)).filter(Boolean));
  }
  if (AGY_FILE_TOOLS.has(name) && str(args.Path)) {
    editPaths.push(path.resolve(cwd, args.Path));
  }
  if (name.endsWith("apply_edits")) {
    if (str(args.verify)) {
      commands.push(args.verify);
    }
    const base = str(args.cwd) ?? cwd;
    const edits = Array.isArray(args.edits) ? args.edits : [];
    editPaths.push(...resolveAll(edits.map((e) => str(e?.path)), base));
  }

  return {
    harness: "agy",
    event: str(p?.hookEventName) ?? "PreToolUse",
    sessionId: str(p?.conversationId),
    rootSessionId: str(p?.rootConversationId) ?? str(p?.conversationId),
    toolName: name,
    commands,
    editPaths,
    cwd,
    repoRoot: str(p?.workspacePaths?.[0]) ?? cwd
  };
}

function fromClaude(p, env) {
  const name = String(p?.tool_name ?? "");
  const input = p?.tool_input ?? {};
  const cwd = str(p?.cwd) ?? str(env.CLAUDE_PROJECT_DIR) ?? process.cwd();
  const key = CLAUDE_FILE_KEYS[name];
  return {
    harness: "claude",
    event: str(p?.hook_event_name) ?? "PreToolUse",
    sessionId: str(p?.agent_id) ?? str(p?.session_id),
    rootSessionId: str(p?.session_id),
    toolName: name,
    commands: name === "Bash" && str(input.command) ? [input.command] : [],
    editPaths: key ? resolveAll([str(input[key])], cwd) : [],
    cwd,
    repoRoot: str(env.CLAUDE_PROJECT_DIR) ?? cwd
  };
}

function fromCodex(p) {
  const name = String(p?.tool_name ?? "");
  const input = p?.tool_input ?? {};
  const cwd = str(p?.cwd) ?? process.cwd();
  const raw = Array.isArray(input.command) ? input.command.join(" ") : str(input.command);
  const commands = CODEX_SHELL_TOOLS.has(name) && raw ? [raw] : [];
  const patchText = name === "apply_patch" ? str(input.patch) ?? str(input.input) ?? raw : raw;
  return {
    harness: "codex",
    event: str(p?.hook_event_name) ?? "PreToolUse",
    sessionId: str(p?.agent_id) ?? str(p?.session_id),
    rootSessionId: str(p?.session_id),
    toolName: name,
    commands,
    editPaths: resolveAll(patchPaths(patchText), cwd),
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
