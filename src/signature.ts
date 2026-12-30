import { createHmac, timingSafeEqual } from "node:crypto";

/** HMAC-SHA256 of the raw request body, in hex. */
export function sign(rawBody: Buffer | string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/**
 * Checks a callback signature against the exact bytes we received.
 * The comparison takes the same time wherever the first difference is, so an
 * attacker cannot guess the signature one character at a time.
 */
export function isValidSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  // timingSafeEqual throws if the lengths differ, so check the format first.
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;

  const expected = Buffer.from(sign(rawBody, secret), "hex");
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
