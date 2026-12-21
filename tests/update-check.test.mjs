import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkForUpdate,
  compareSemver,
  formatUpdateNotice,
  isUpdateAvailable
} from "../scripts/lib/update-check.mjs";

function tempCachePath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-upd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "update-check.json");
}

test("compareSemver and isUpdateAvailable compare versions accurately", () => {
  assert.equal(compareSemver("0.1.0", "0.2.0"), -1);
  assert.equal(compareSemver("0.2.0", "0.1.9"), 1);
  assert.equal(compareSemver("v1.0.0", "1.0.0"), 0);
  assert.equal(compareSemver("1.0.0-beta.1", "1.0.0"), -1);
  assert.equal(compareSemver("invalid", "1.0.0"), null);

  assert.equal(isUpdateAvailable("0.1.0", "0.2.0"), true);
  assert.equal(isUpdateAvailable("0.2.0", "0.2.0"), false);
  assert.equal(isUpdateAvailable("0.3.0", "0.2.0"), false);
  assert.match(
    formatUpdateNotice({ current: "0.1.0", latest: "0.2.0" }),
    /Update available: 0\.1\.0 → 0\.2\.0[\s\S]*npm i -g @d3nhatv0lam\/agent-swarm@latest && agent-swarm --update/
  );
});

test("checkForUpdate skips non-TTY, CI, and opt-out env vars without fetching", async (t) => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ version: "9.9.9" }) };
  };
  const cachePath = tempCachePath(t);

  assert.equal(await checkForUpdate({ currentVersion: "0.1.0", cachePath, fetchImpl, isTTY: false, env: {} }), null);
  assert.equal(
    await checkForUpdate({ currentVersion: "0.1.0", cachePath, fetchImpl, isTTY: true, env: { CI: "1" } }),
    null
  );
  assert.equal(
    await checkForUpdate({
      currentVersion: "0.1.0",
      cachePath,
      fetchImpl,
      isTTY: true,
      env: { NO_UPDATE_NOTIFIER: "1" }
    }),
    null
  );
  assert.equal(calls, 0);
});

test("checkForUpdate fetches once, caches for 24h, and refetches after TTL expiry", async (t) => {
  let calls = 0;
  let remoteVersion = "0.2.0";
  const fetchImpl = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ version: remoteVersion }) };
  };
  const cachePath = tempCachePath(t);
  let clock = 1_000_000;

  const first = await checkForUpdate({
    currentVersion: "0.1.0",
    cachePath,
    fetchImpl,
    now: () => clock,
    isTTY: true,
    env: {}
  });
  assert.deepEqual(first, { current: "0.1.0", latest: "0.2.0", cached: false });
  assert.equal(calls, 1);

  // Within 24h TTL -> served from cache without network call
  clock += 60 * 60 * 1000;
  const second = await checkForUpdate({
    currentVersion: "0.1.0",
    cachePath,
    fetchImpl,
    now: () => clock,
    isTTY: true,
    env: {}
  });
  assert.deepEqual(second, { current: "0.1.0", latest: "0.2.0", cached: true });
  assert.equal(calls, 1);

  // Already up to date -> returns null from cache
  assert.equal(
    await checkForUpdate({
      currentVersion: "0.2.0",
      cachePath,
      fetchImpl,
      now: () => clock,
      isTTY: true,
      env: {}
    }),
    null
  );
  assert.equal(calls, 1);

  // Past 24h TTL -> refetches
  clock += 24 * 60 * 60 * 1000;
  remoteVersion = "0.3.0";
  const third = await checkForUpdate({
    currentVersion: "0.1.0",
    cachePath,
    fetchImpl,
    now: () => clock,
    isTTY: true,
    env: {}
  });
  assert.deepEqual(third, { current: "0.1.0", latest: "0.3.0", cached: false });
  assert.equal(calls, 2);
});

test("checkForUpdate fails open silently on HTTP 404 (pre-publish) and network errors", async (t) => {
  let calls404 = 0;
  const cache404 = tempCachePath(t);
  const fetch404 = async () => {
    calls404++;
    return { ok: false, status: 404 };
  };
  assert.equal(
    await checkForUpdate({ currentVersion: "0.1.0", cachePath: cache404, fetchImpl: fetch404, isTTY: true, env: {} }),
    null
  );
  // 404 is cached for 24h so pre-publish invocations don't hammer registry
  assert.equal(
    await checkForUpdate({ currentVersion: "0.1.0", cachePath: cache404, fetchImpl: fetch404, isTTY: true, env: {} }),
    null
  );
  assert.equal(calls404, 1);

  const cacheErr = tempCachePath(t);
  const fetchErr = async () => {
    throw new Error("ENOTFOUND");
  };
  assert.equal(
    await checkForUpdate({ currentVersion: "0.1.0", cachePath: cacheErr, fetchImpl: fetchErr, isTTY: true, env: {} }),
    null
  );
});
