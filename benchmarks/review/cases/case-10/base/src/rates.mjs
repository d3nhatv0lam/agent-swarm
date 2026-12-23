const RATES_URL = "https://rates.example.com/v1/latest";

/** Exchange rates for a currency. */
export async function getRates(currency, { fetch = globalThis.fetch } = {}) {
  const response = await fetch(`${RATES_URL}?base=${encodeURIComponent(currency)}`, { signal: AbortSignal.timeout(2000) });
  const { rates } = await response.json();
  return rates;
}
