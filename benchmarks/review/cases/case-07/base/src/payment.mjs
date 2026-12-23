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
