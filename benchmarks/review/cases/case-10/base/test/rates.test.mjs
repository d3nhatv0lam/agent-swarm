import assert from "node:assert/strict";
import { test } from "node:test";
import { getRates } from "../src/rates.mjs";

test("asks for the currency and returns its rates", async () => {
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    return { json: async () => ({ rates: { USD: 1.1 } }) };
  };
  assert.deepEqual(await getRates("EUR", { fetch }), { USD: 1.1 });
  assert.deepEqual(urls, ["https://rates.example.com/v1/latest?base=EUR"]);
});
