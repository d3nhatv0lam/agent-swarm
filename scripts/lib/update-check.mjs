import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PACKAGE_NAME = "@d3nhatv0lam/agent-swarm";
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 1500;

function parseSemver(raw) {
  const match = String(raw ?? "")
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (const field of ["major", "minor", "patch"]) {
    if (pa[field] !== pb[field]) return pa[field] < pb[field] ? -1 : 1;
  }
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

export function isUpdateAvailable(current, latest) {
  return compareSemver(current, latest) === -1;
}

export function formatUpdateNotice({ current, latest, packageName = PACKAGE_NAME }) {
  return `Update available: ${current} → ${latest}\nRun: npm i -g ${packageName}@latest && agent-swarm --update`;
}

function readCache(cachePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Missing or malformed cache — ignore
  }
  return null;
}

function writeCache(cachePath, entry) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Best-effort cache write — never fail CLI
  }
}

export async function checkForUpdate({
  packageName = PACKAGE_NAME,
  currentVersion,
  cachePath = path.join(os.tmpdir(), "agent-swarm-update-check.json"),
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  ttlMs = DEFAULT_TTL_MS,
  env = process.env,
  isTTY = Boolean(process.stdin?.isTTY && process.stdout?.isTTY),
  force = false
} = {}) {
  if (!currentVersion || typeof fetchImpl !== "function") return null;
  if (
    !force &&
    (!isTTY ||
      Boolean(env?.CI) ||
      env?.NO_UPDATE_NOTIFIER === "1" ||
      env?.AGENT_SWARM_NO_UPDATE_CHECK === "1")
  ) {
    return null;
  }

  const ts = now();
  const cached = cachePath ? readCache(cachePath) : null;
  if (
    cached &&
    cached.packageName === packageName &&
    typeof cached.checkedAt === "number" &&
    ts - cached.checkedAt >= 0 &&
    ts - cached.checkedAt < ttlMs
  ) {
    if (typeof cached.latest === "string" && isUpdateAvailable(currentVersion, cached.latest)) {
      return { current: currentVersion, latest: cached.latest, cached: true };
    }
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === "function") timer.unref();

  try {
    const res = await fetchImpl(`https://registry.npmjs.org/${packageName}/latest`, {
      headers: { accept: "application/vnd.npm.install-v1+json, application/json" },
      signal: controller.signal
    });
    if (res?.status === 404) {
      if (cachePath) writeCache(cachePath, { packageName, checkedAt: ts, latest: null });
      return null;
    }
    if (!res?.ok) return null;
    const data = await res.json();
    const latest = typeof data?.version === "string" ? data.version.trim() : null;
    if (cachePath) writeCache(cachePath, { packageName, checkedAt: ts, latest });
    if (latest && isUpdateAvailable(currentVersion, latest)) {
      return { current: currentVersion, latest, cached: false };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
