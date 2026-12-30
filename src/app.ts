import express, { type ErrorRequestHandler, type Express, type Request } from "express";
import { ApiError } from "./errors.js";
import { PayLink } from "./paylink.js";
import { isValidSignature } from "./signature.js";
import { parseCallback, parseJsonObject, parsePaymentRequest } from "./validation.js";

/** Builds the HTTP layer. Each call starts with fresh data, which keeps tests separate. */
export function createApp(callbackSecret: string): Express {
  const app = express();
  const payLink = new PayLink();

  app.disable("x-powered-by");
  // Keep every body as raw bytes: the callback signature covers the exact bytes
  // sent, and re-serialised JSON could differ in spacing or key order.
  app.use(express.raw({ type: () => true, inflate: false }));

  app.post("/payments", (req, res) => {
    const idempotencyKey = req.get("Idempotency-Key")?.trim();
    if (!idempotencyKey) throw new ApiError(400, "Idempotency-Key header is required");

    const request = parsePaymentRequest(parseJsonObject(rawBody(req)));
    res.status(201).json(payLink.createPayment(idempotencyKey, request));
  });

  app.post("/callbacks/momo", (req, res) => {
    // Check who sent it before reading anything it says.
    const body = rawBody(req);
    if (!isValidSignature(body, req.get("X-PayLink-Signature"), callbackSecret)) {
      throw new ApiError(401, "missing or wrong signature");
    }
    res.json(payLink.applyCallback(parseCallback(parseJsonObject(body))));
  });

  app.get("/payments/:id", (req, res) => {
    res.json(payLink.getPayment(req.params.id));
  });

  app.get("/merchants/:id/balance", (req, res) => {
    const merchant = payLink.getMerchant(req.params.id);
    res.json({ merchant_id: merchant.id, balance: merchant.balance });
  });

  app.use(() => {
    throw new ApiError(404, "route not found");
  });
  app.use(handleError);

  return app;
}

/** Express leaves req.body undefined when a request has no body. */
function rawBody(req: Request): Buffer {
  return Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
}

/** Every error leaves the API as {"error": "..."}. Express needs all four arguments. */
const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message });
  } else if (err.status >= 400 && err.status < 500) {
    // Raised by Express itself, such as a body that is too large or a broken URL.
    res.status(400).json({ error: "bad request" });
  } else {
    console.error(err);
    res.status(500).json({ error: "internal server error" });
  }
};
