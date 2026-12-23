import { addMonths } from "./dates.mjs";

/** Counted from the start date, so a short month does not move later renewals. */
export function nextRenewal({ start, paidMonths }) {
  return addMonths(start, paidMonths);
}
