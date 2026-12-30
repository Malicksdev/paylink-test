import { ApiError } from "./errors.js";

export const MIN_AMOUNT = 1_000;
export const MAX_AMOUNT = 5_000_000;
const PHONE_PATTERN = /^255[67]\d{8}$/;

export interface PaymentRequest {
  merchant_id: string;
  amount: number;
  phone: string;
}

export interface Callback {
  payment_id: string;
  status: "SUCCESS" | "FAILED";
  provider_txn_id: string;
  amount: number;
}

/** Parses the raw body and makes sure it is a JSON object. */
export function parseJsonObject(rawBody: Buffer): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new ApiError(400, "request body must be valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(400, "request body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

export function parsePaymentRequest(body: Record<string, unknown>): PaymentRequest {
  const { amount, phone } = body;
  const merchant_id = requireString(body, "merchant_id");

  if (!isInteger(amount)) {
    throw new ApiError(400, "amount must be a whole number");
  }
  if (amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    throw new ApiError(400, `amount must be from ${MIN_AMOUNT} to ${MAX_AMOUNT}`);
  }
  if (typeof phone !== "string" || !PHONE_PATTERN.test(phone)) {
    throw new ApiError(400, "phone must be 255 followed by 9 digits, starting with 6 or 7");
  }
  return { merchant_id, amount, phone };
}

export function parseCallback(body: Record<string, unknown>): Callback {
  const { status, amount } = body;
  const payment_id = requireString(body, "payment_id");
  const provider_txn_id = requireString(body, "provider_txn_id");

  if (status !== "SUCCESS" && status !== "FAILED") {
    throw new ApiError(400, "status must be SUCCESS or FAILED");
  }
  // No range check here: an unexpected amount must flag the payment, not be
  // turned away as bad input.
  if (!isInteger(amount)) {
    throw new ApiError(400, "amount must be a whole number");
  }
  return { payment_id, status, provider_txn_id, amount };
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiError(400, `${field} is required and must be a string`);
  }
  return value;
}

/** Rejects "10000", 1000.5, true and null: only real JSON integers pass. */
function isInteger(value: unknown): value is number {
  return Number.isSafeInteger(value);
}
