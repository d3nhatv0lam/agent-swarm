import { HttpError } from "./errors.mjs";

const need = (ok, value, message) => {
  if (!ok) throw new HttpError(400, message);
  return value;
};

export const needName = (value) => need(typeof value === "string" && value.trim() !== "", String(value).trim(), "name must be a text.");
export const needCopies = (value) => need(Number.isSafeInteger(value) && value >= 0, value, "copies must be a whole number from 0.");
export const needId = (value, field) => need(Number.isSafeInteger(value) && value > 0, value, `${field} must be an id.`);
/** Optional. null when the client sent none. */
export const needRequestId = (value) => need(value === undefined || (typeof value === "string" && value !== ""), value ?? null, "requestId must be a text.");
