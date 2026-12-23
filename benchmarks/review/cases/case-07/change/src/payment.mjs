export class PaymentError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function authorize(cents) {
  return { status: "authorized", authorizedCents: cents, capturedCents: 0, refundedCents: 0 };
}

export function capture(payment) {
  if (payment.status !== "authorized") throw new PaymentError("NOT_AUTHORIZED");
  return { ...payment, status: "captured", capturedCents: payment.authorizedCents };
}

/** Refunds part or all of what is left of a captured payment. */
export function refund(payment, cents) {
  if (payment.status !== "captured" && payment.status !== "partially_refunded") throw new PaymentError("NOT_REFUNDABLE");
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new PaymentError("BAD_AMOUNT");
  const refundedCents = payment.refundedCents + cents;
  if (refundedCents > payment.capturedCents) throw new PaymentError("OVER_REFUND");
  return { ...payment, refundedCents, status: refundedCents === payment.capturedCents ? "refunded" : "partially_refunded" };
}
