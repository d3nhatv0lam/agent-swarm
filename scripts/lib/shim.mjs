import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES, fail } from "./errors.mjs";

const MARKER = "d3n-swarm shim (agent-swarm)";

function escapePosixDoubleQuoted(str) {
  return String(str).replace(/([\\"$`])/g, "\\$1");
}

function escapeWinCmdDoubleQuoted(str) {
  return String(str).replace(/\//g, "\\").replace(/%/g, "%%");
}

function shimFor(binDir, rootStr, platform) {
  if (platform === "win32") {
    const winRoot = escapeWinCmdDoubleQuoted(rootStr);
    return { shimPath: path.join(binDir, "d3n-swarm.cmd"), content: `@echo off\r\nREM ${MARKER}\r\nnode "${winRoot}\\scripts\\swarm.mjs" %*\r\n` };
  }
  const posixTarget = escapePosixDoubleQuoted(`${rootStr}/scripts/swarm.mjs`);
  return { shimPath: path.join(binDir, "d3n-swarm"), content: `#!/bin/sh\n# ${MARKER}\nexec node "${posixTarget}" "$@"\n` };
}

/** Points our shim in `binDir` at `newRoot` when it runs the bundle at `oldRoot`. Returns its path, or null. */
export function repointShim({ binDir, oldRoot, newRoot, platform = process.platform }) {
  const { shimPath, content } = shimFor(binDir, oldRoot, platform);
  try {
    if (!fs.lstatSync(shimPath).isFile() || fs.readFileSync(shimPath, "utf8") !== content) return null;
  } catch {
    return null;
  }
  return writeShim({ binDir, bundleRoot: newRoot, platform });
}

export function writeShim({ binDir, bundleRoot, platform = process.platform, fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;

  if (!binDir || !bundleRoot) {
    fail("E_USAGE", {}, "writeShim requires binDir and bundleRoot");
  }
  const rootStr = String(bundleRoot);
  if (/[\r\n\0]/.test(rootStr) || (platform === "win32" && rootStr.includes('"'))) {
    fail("E_USAGE", { bundleRoot: rootStr }, "writeShim: bundleRoot contains unsupported control or quote characters");
  }

  const { shimPath, content } = shimFor(binDir, rootStr, platform);

  fsImpl.mkdirSync(binDir, { recursive: true });

  let st = null;
  try {
    st = fsImpl.lstatSync(shimPath);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }

  if (st) {
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
      fail("E_SHIM_FOREIGN", { path: shimPath }, `shim: refusing to overwrite foreign ${shimPath}`);
    }
    const existing = fsImpl.readFileSync(shimPath, "utf8");
    const lines = existing.split(/\r?\n/);
    if (typeof lines[1] !== "string" || !lines[1].includes(MARKER)) {
      fail("E_SHIM_FOREIGN", { path: shimPath }, `shim: refusing to overwrite foreign ${shimPath}`);
    }
    if (existing === content) {
      return shimPath;
    }
  }

  fsImpl.writeFileSync(shimPath, content, "utf8");
  if (platform !== "win32") {
    fsImpl.chmodSync(shimPath, 0o755);
  }
  return shimPath;
}
