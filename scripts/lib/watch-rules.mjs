// The pure rules of `d3n-swarm auto` (contracts.md C-11): no clock, no process; all times in ms.

const MIN = 60_000;
const AFTER_RESET = 2 * MIN;
const RETRY_MINUTES = [15, 30, 60];
const MAX_DENIED = 50;
const MAX_COMMAND = 200;
// Anchored at the start, so that a text that only quotes the message is no refusal.
const REFUSAL = /^You've hit your [\w -]*limit · resets /;

const isRefusal = (text) => typeof text === "string" && REFUSAL.test(text);
const refused = (state) => ({ ...state, quota: state.quota ?? { resetsAt: null } });

/** One line of the stream of a session -> the next state. `lastEventAt` belongs to the caller. */
export function readEvent(line, state = { quota: null, overage: false, worked: false, denied: [] }) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return state;
  }
  switch (event?.type) {
    case "system":
      // The first init decides (null: it named no mode); workers write more of them.
      if (event.subtype !== "init" || state.permissionMode !== undefined) return state;
      return { ...state, permissionMode: event.permissionMode ?? null };
    case "rate_limit_event":
      return readLimit(event.rate_limit_info, state);
    case "assistant":
      return readMessage(event.message, state);
    case "result": {
      const next = event.api_error_status === 429 || isRefusal(event.result) ? refused(state) : state;
      return addDenied(event.permission_denials, next);
    }
    default:
      return state;
  }
}

// Only `status` says whether it was refused: `overageStatus` is "rejected" on allowed events too.
function readLimit(info, state) {
  const overage = info?.isUsingOverage === true;
  if (overage || info?.status === "rejected") {
    const resetsAt = typeof info.resetsAt === "number" ? info.resetsAt * 1000 : (state.quota?.resetsAt ?? null);
    return { ...state, overage: state.overage || overage, quota: { resetsAt } };
  }
  return String(info?.status).startsWith("allowed") ? { ...state, quota: null } : state;
}

function readMessage(message, state) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  if (blocks.some((b) => b?.type === "text" && isRefusal(b.text))) return refused(state);
  // Claude Code writes its own error messages as "<synthetic>": they are no work.
  const worked = message?.model !== "<synthetic>" && blocks.some((b) => b?.type === "tool_use" || b?.type === "text");
  return worked ? { ...state, worked: true } : state;
}

function addDenied(denials, state) {
  if (!Array.isArray(denials)) return state;
  const denied = new Set(state.denied);
  for (const { tool_name: tool, tool_input: input } of denials.filter(Boolean)) {
    if (denied.size >= MAX_DENIED || typeof tool !== "string") continue;
    const command = tool === "Bash" && typeof input?.command === "string" ? `: ${input.command.slice(0, MAX_COMMAND)}` : "";
    denied.add(tool + command);
  }
  return { ...state, denied: [...denied] };
}

const end = (exit, reason) => ({ do: "end", exit, reason });

/** What the watcher does next; `session` is the state of the last session, or null before the first one. */
export function nextStep({ now, deadline, limits, counts, session, repo }) {
  const mode = session?.permissionMode;
  if (repo.halted) return end(2, "halted");
  if (repo.configChanged) return end(2, "config-changed");
  if (session && mode !== "auto" && !(mode == null && session.quota)) return end(2, "permission-mode");
  if (repo.allSettled) return { do: "finish", reason: "all-settled" };
  if (now >= deadline) return end(3, "max-hours");
  if (counts.sessions >= limits.maxSessions) return end(3, "max-sessions");
  if (counts.stalled >= limits.maxStalled) return end(3, "max-stalled");
  if (session?.quota || session?.overage) return waitForQuota(session.quota?.resetsAt ?? null, counts.quotaRetries, now, deadline);
  return { do: "session", reason: "work-left" };
}

function waitForQuota(resetsAt, retries, now, deadline) {
  // A reset whose two minutes are over counts as unknown, or a wrong clock would start sessions in a tight loop.
  const known = resetsAt !== null && resetsAt + AFTER_RESET > now;
  const until = known ? resetsAt + AFTER_RESET : now + RETRY_MINUTES[Math.min(retries, RETRY_MINUTES.length - 1)] * MIN;
  if ((known ? resetsAt : until) >= deadline) return end(3, "quota-after-deadline");
  return { do: "wait", until, reason: "quota" };
}
