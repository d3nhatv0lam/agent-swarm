export function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
