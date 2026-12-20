import fs from "node:fs";
import path from "node:path";
import { fail } from "./cmd/common.mjs";

const MARKER = "d3n-swarm shim (agent-swarm)";

export function writeShim({ binDir, bundleRoot, platform = process.platform, fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;

  if (!binDir || !bundleRoot) {
    fail("E_USAGE", {}, "writeShim requires binDir and bundleRoot");
  }

  let shimPath;
  let content;
  if (platform === "win32") {
    shimPath = path.join(binDir, "d3n-swarm.cmd");
    const winRoot = String(bundleRoot).replace(/\//g, "\\");
    content = `@echo off\r\nREM ${MARKER}\r\nnode "${winRoot}\\scripts\\swarm.mjs" %*\r\n`;
  } else {
    shimPath = path.join(binDir, "d3n-swarm");
    content = `#!/bin/sh\n# ${MARKER}\nexec node "${bundleRoot}/scripts/swarm.mjs" "$@"\n`;
  }

  fsImpl.mkdirSync(binDir, { recursive: true });

  let st = null;
  try {
    st = fsImpl.lstatSync(shimPath);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }

  if (st) {
    if (st.isSymbolicLink() || !st.isFile()) {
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
