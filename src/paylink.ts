import { randomBytes } from "node:crypto";
import { ApiError } from "./errors.js";
import type { Callback, PaymentRequest } from "./validation.js";

export interface Payment {
  id: string;
  merchant_id: string;
  amount: number;
  phone: string;
  fee: number;
  status: "pending" | "success" | "failed" | "flagged";
}

interface Merchant {
  id: string;
  name: string;
  balance: number;
}

const MIN_FEE = 100;

/** 1% rounded down to the shilling, but never less than TZS 100. */
export function calculateFee(amount: number): number {
  return Math.max(MIN_FEE, Math.floor(amount / 100));
}

/**
 * The money rules, with all data kept in memory. It knows nothing about HTTP.
 *
 * Every method is synchronous on purpose. Node runs one piece of JavaScript at
 * a time, so with no `await` between checking a payment and changing a balance,
 * two callbacks arriving together cannot both credit the shop. With a real
 * database, the same guarantee would need a transaction and unique constraints.
 */
export class PayLink {
  private readonly merchants = new Map<string, Merchant>([
    ["M001", { id: "M001", name: "Mama Neema Shop", balance: 0 }],
    ["M002", { id: "M002", name: "Kariakoo Electronics", balance: 0 }],
  ]);
  private readonly payments = new Map<string, Payment>();
  private readonly paymentIdByKey = new Map<string, string>();
  /** The one callback that settled each payment, used to recognise repeats. */
  private readonly settledBy = new Map<string, Callback>();

  createPayment(idempotencyKey: string, request: PaymentRequest): Payment {
    const originalId = this.paymentIdByKey.get(idempotencyKey);
    if (originalId !== undefined) {
      const original = this.getPayment(originalId);
      if (!isSameRequest(original, request)) {
        throw new ApiError(409, "Idempotency-Key was already used for a different payment");
      }
      return original;
    }

    this.getMerchant(request.merchant_id); // 404 if the shop does not exist

    const payment: Payment = {
      id: `pay_${randomBytes(8).toString("hex")}`,
      merchant_id: request.merchant_id,
      amount: request.amount,
      phone: request.phone,
      fee: calculateFee(request.amount),
      status: "pending",
    };
    this.payments.set(payment.id, payment);
    this.paymentIdByKey.set(idempotencyKey, payment.id);
    return payment;
  }

  /** Settles a pending payment. A payment is settled once and never again. */
  applyCallback(callback: Callback): Payment {
    const payment = this.getPayment(callback.payment_id);

    const earlier = this.settledBy.get(payment.id);
    if (earlier) {
      if (isSameCallback(earlier, callback)) return payment; // provider retry
      throw new ApiError(409, `payment is already ${payment.status} and cannot change`);
    }

    if (callback.amount !== payment.amount) {
      payment.status = "flagged";
    } else if (callback.status === "FAILED") {
      payment.status = "failed";
    } else {
      payment.status = "success";
      this.getMerchant(payment.merchant_id).balance += payment.amount - payment.fee;
    }
    this.settledBy.set(payment.id, callback);
    return payment;
  }

  getPayment(id: string): Payment {
    const payment = this.payments.get(id);
    if (!payment) throw new ApiError(404, "payment not found");
    return payment;
  }

  getMerchant(id: string): Merchant {
    const merchant = this.merchants.get(id);
    if (!merchant) throw new ApiError(404, "merchant not found");
    return merchant;
  }
}

function isSameRequest(payment: Payment, request: PaymentRequest): boolean {
  return (
    payment.merchant_id === request.merchant_id &&
    payment.amount === request.amount &&
    payment.phone === request.phone
  );
}

function isSameCallback(a: Callback, b: Callback): boolean {
  return (
    a.status === b.status && a.provider_txn_id === b.provider_txn_id && a.amount === b.amount
  );
}
