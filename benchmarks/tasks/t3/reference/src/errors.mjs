export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const need = (ok, message, status = 400, extra) => {
  if (!ok) throw new HttpError(status, message, extra);
};
