import { setTimeout as delay } from "node:timers/promises";

const RATES_URL = "https://rates.example.com/v1/latest";
const MAX_ATTEMPTS = 3;

// Everything except a 4xx answer may work a moment later.
const isTemporary = (err) => !(err.status >= 400 && err.status < 500);

/** Exchange rates for a currency. Retries when the service is briefly unavailable. */
export async function getRates(currency, { fetch = globalThis.fetch, sleep = delay } = {}) {
  const url = `${RATES_URL}?base=${encodeURIComponent(currency)}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      const { rates } = await response.json();
      return rates;
    } catch (err) {
      if (attempt === MAX_ATTEMPTS || !isTemporary(err)) throw err;
      await sleep(200 * 2 ** (attempt - 1));
    }
  }
}
