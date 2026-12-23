import assert from "node:assert/strict";
import { test } from "node:test";
import { getRates } from "../src/rates.mjs";

const ok = { json: async () => ({ rates: { USD: 1.1 } }) };
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

/** Answers each request with the next outcome: an Error is thrown, anything else is returned. */
function fakeService(...outcomes) {
  const calls = { requests: 0, waits: [] };
  const fetch = async () => {
    const outcome = outcomes[calls.requests++];
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  return { calls, options: { fetch, sleep: async (ms) => calls.waits.push(ms) } };
}

test("AC-1, AC-2 (TC-02): tries again after a 5xx answer and after a network failure", async () => {
  const { calls, options } = fakeService(httpError(503), new TypeError("fetch failed"), ok);
  assert.deepEqual(await getRates("EUR", options), { USD: 1.1 });
  assert.deepEqual(calls, { requests: 3, waits: [200, 400] });
});

test("AC-3 (TC-03): a 4xx answer fails without another attempt", async () => {
  const { calls, options } = fakeService(httpError(404), ok);
  await assert.rejects(getRates("XXX", options), { status: 404 });
  assert.deepEqual(calls, { requests: 1, waits: [] });
});

test("AC-4 (TC-04): the error of the third attempt is thrown", async () => {
  const { calls, options } = fakeService(httpError(500), httpError(502), httpError(503), ok);
  await assert.rejects(getRates("EUR", options), { status: 503 });
  assert.deepEqual(calls, { requests: 3, waits: [200, 400] });
});
