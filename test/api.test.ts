import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { createApp } from "../src/app.js";
import { calculateFee } from "../src/paylink.js";
import { sign } from "../src/signature.js";

const SECRET = "paylink_test_secret";
const VALID = { merchant_id: "M001", amount: 10000, phone: "255712345678" };

let server: Server;
let baseUrl: string;
let keyCounter = 0;

// A fresh API with empty data for every test, on any free port.
beforeEach(async () => {
  await new Promise<void>((resolve) => {
    server = createApp(SECRET).listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

async function send(method: string, path: string, body?: string, headers = {}) {
  const res = await fetch(baseUrl + path, { method, body, headers });
  return { status: res.status, body: (await res.json()) as any };
}

function pay(body: unknown = VALID, key = `key-${++keyCounter}`) {
  return send("POST", "/payments", JSON.stringify(body), { "Idempotency-Key": key });
}

function callback(paymentId: string, changes = {}) {
  const raw = JSON.stringify({
    payment_id: paymentId,
    status: "SUCCESS",
    provider_txn_id: "MP0001",
    amount: 10000,
    ...changes,
  });
  return send("POST", "/callbacks/momo", raw, { "X-PayLink-Signature": sign(raw, SECRET) });
}

async function balance(merchantId = "M001") {
  return (await send("GET", `/merchants/${merchantId}/balance`)).body.balance;
}

async function statusOf(paymentId: string) {
  return (await send("GET", `/payments/${paymentId}`)).body.status;
}

// --- Fee ---

test("fee is 1% rounded down, with a minimum of 100", () => {
  assert.equal(calculateFee(1000), 100);
  assert.equal(calculateFee(9999), 100);
  assert.equal(calculateFee(10000), 100);
  assert.equal(calculateFee(10099), 100);
  assert.equal(calculateFee(10100), 101);
  assert.equal(calculateFee(12345), 123);
  assert.equal(calculateFee(5000000), 50000);
});

// --- Create a payment ---

test("creates a pending payment in the documented shape", async () => {
  const res = await pay();
  assert.equal(res.status, 201);
  assert.match(res.body.id, /^pay_/);
  assert.deepEqual(res.body, { id: res.body.id, ...VALID, fee: 100, status: "pending" });
  assert.equal(await balance(), 0);
});

test("accepts the smallest and largest amounts, and phones starting 6 or 7", async () => {
  assert.equal((await pay({ ...VALID, amount: 1000 })).status, 201);
  assert.equal((await pay({ ...VALID, amount: 5000000 })).status, 201);
  assert.equal((await pay({ ...VALID, phone: "255612345678" })).status, 201);
});

test("rejects bad amounts", async () => {
  for (const amount of [999, 5000001, 0, -1000, 1000.5, "10000", true, null, undefined, [10000]]) {
    const res = await pay({ ...VALID, amount });
    assert.equal(res.status, 400, `amount ${JSON.stringify(amount)}`);
    assert.equal(typeof res.body.error, "string");
  }
});

test("rejects bad phones", async () => {
  const phones = [
    "255512345678", "25571234567", "2557123456789", "0712345678",
    "+255712345678", "255712345678\n", "25571234567a", "", 255712345678, null, undefined,
  ];
  for (const phone of phones) {
    assert.equal((await pay({ ...VALID, phone })).status, 400, `phone ${JSON.stringify(phone)}`);
  }
});

test("rejects a missing merchant_id with 400 and an unknown one with 404", async () => {
  assert.equal((await pay({ ...VALID, merchant_id: undefined })).status, 400);
  assert.equal((await pay({ ...VALID, merchant_id: 1 })).status, 400);
  assert.equal((await pay({ ...VALID, merchant_id: "M999" })).status, 404);
});

test("rejects bodies that are not a JSON object", async () => {
  for (const raw of ["{bad", "", "[]", "null", '"text"']) {
    const res = await send("POST", "/payments", raw, { "Idempotency-Key": "k" });
    assert.equal(res.status, 400, `body ${raw}`);
    assert.equal(typeof res.body.error, "string");
  }
});

// --- Idempotency ---

test("requires a non-empty Idempotency-Key", async () => {
  assert.equal((await send("POST", "/payments", JSON.stringify(VALID))).status, 400);
  assert.equal((await pay(VALID, " ")).status, 400);
});

test("the same key returns the original payment, even when sent at the same time", async () => {
  const replies = await Promise.all(Array.from({ length: 10 }, () => pay(VALID, "same")));
  assert.ok(replies.every((r) => r.status === 201));
  assert.equal(new Set(replies.map((r) => r.body.id)).size, 1);
});

test("the same key with different details is a conflict", async () => {
  await pay(VALID, "reused");
  assert.equal((await pay({ ...VALID, amount: 20000 }, "reused")).status, 409);
});

test("a rejected request does not use up its key", async () => {
  assert.equal((await pay({ ...VALID, amount: 1 }, "retry")).status, 400);
  assert.equal((await pay({ ...VALID, merchant_id: "M999" }, "retry")).status, 404);
  assert.equal((await pay(VALID, "retry")).status, 201);
});

// --- Callback signature ---

test("matches the signature example in the handout", () => {
  const raw =
    '{"payment_id": "pay_123", "status": "SUCCESS", "provider_txn_id": "MP0001", "amount": 10000}';
  assert.equal(sign(raw, SECRET), "036f013c9d4c1a78cfc2c4c07c60251eb6999624e5ed15a08621740eb0aab8b7");
});

test("rejects a missing or wrong signature and changes nothing", async () => {
  const { id } = (await pay()).body;
  const raw = JSON.stringify({
    payment_id: id, status: "SUCCESS", provider_txn_id: "MP0001", amount: 10000,
  });
  const signatures = [undefined, "", "wrong", "0".repeat(64), sign(raw + " ", SECRET), sign(raw, "other")];
  for (const signature of signatures) {
    const headers = signature === undefined ? {} : { "X-PayLink-Signature": signature };
    assert.equal((await send("POST", "/callbacks/momo", raw, headers)).status, 401);
  }
  assert.equal((await send("POST", "/callbacks/momo", "{bad")).status, 401);
  assert.equal(await statusOf(id), "pending");
  assert.equal(await balance(), 0);
});

test("checks the signature on the raw body, whatever its spacing", async () => {
  const { id } = (await pay()).body;
  const raw = `{ "amount":10000,\n "status": "SUCCESS", "provider_txn_id":"MP1", "payment_id": "${id}" }`;
  const res = await send("POST", "/callbacks/momo", raw, { "X-PayLink-Signature": sign(raw, SECRET) });
  assert.equal(res.status, 200);
});

// --- Callback results ---

test("SUCCESS credits the amount minus the fee, to the right shop only", async () => {
  const { id } = (await pay()).body;
  assert.equal((await callback(id)).status, 200);
  assert.equal(await statusOf(id), "success");
  assert.equal(await balance("M001"), 9900);
  assert.equal(await balance("M002"), 0);
});

test("FAILED marks the payment failed and adds nothing", async () => {
  const { id } = (await pay()).body;
  assert.equal((await callback(id, { status: "FAILED" })).status, 200);
  assert.equal(await statusOf(id), "failed");
  assert.equal(await balance(), 0);
});

test("a repeated callback credits the shop only once, even when sent at the same time", async () => {
  const { id } = (await pay()).body;
  const replies = await Promise.all(Array.from({ length: 10 }, () => callback(id)));
  assert.ok(replies.every((r) => r.status === 200));
  assert.equal(await balance(), 9900);
});

test("a success or failed payment never changes", async () => {
  const paid = (await pay()).body.id;
  await callback(paid);
  assert.equal((await callback(paid, { status: "FAILED" })).status, 409);
  assert.equal((await callback(paid, { amount: 5 })).status, 409);
  assert.equal((await callback(paid, { provider_txn_id: "MP2" })).status, 409);
  assert.equal(await statusOf(paid), "success");

  const failed = (await pay()).body.id;
  await callback(failed, { status: "FAILED" });
  assert.equal((await callback(failed)).status, 409);
  assert.equal(await statusOf(failed), "failed");

  assert.equal(await balance(), 9900);
});

test("a different amount flags the payment, adds nothing, and stays flagged", async () => {
  for (const changes of [{ amount: 9999 }, { amount: 10001 }, { amount: 1, status: "FAILED" }]) {
    const { id } = (await pay()).body;
    assert.equal((await callback(id, changes)).status, 200);
    assert.equal(await statusOf(id), "flagged");
    assert.equal((await callback(id, changes)).status, 200); // exact repeat
    assert.equal((await callback(id)).status, 409); // now with the right amount
    assert.equal(await statusOf(id), "flagged");
  }
  assert.equal(await balance(), 0);
});

test("rejects signed callbacks with bad input or an unknown payment", async () => {
  const { id } = (await pay()).body;
  assert.equal((await callback(id, { status: "success" })).status, 400);
  assert.equal((await callback(id, { amount: "10000" })).status, 400);
  assert.equal((await callback(id, { provider_txn_id: undefined })).status, 400);
  assert.equal((await callback(id, { payment_id: undefined })).status, 400);
  assert.equal((await callback("pay_missing")).status, 404);
  assert.equal(await statusOf(id), "pending");
});

// --- Reading ---

test("GET returns the payment in the same shape as when it was created", async () => {
  const created = (await pay()).body;
  const res = await send("GET", `/payments/${created.id}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, created);
});

test("balances start at 0 and add up", async () => {
  assert.deepEqual((await send("GET", "/merchants/M002/balance")).body, {
    merchant_id: "M002",
    balance: 0,
  });
  await callback((await pay({ ...VALID, amount: 1000 })).body.id, { amount: 1000 });
  await callback((await pay({ ...VALID, amount: 12345 })).body.id, { amount: 12345 });
  assert.equal(await balance(), 900 + 12222);
});

test("unknown payments, shops and routes return JSON 404s", async () => {
  for (const path of ["/payments/nope", "/merchants/M999/balance", "/nope", "/merchants/__proto__/balance"]) {
    const res = await send("GET", path);
    assert.equal(res.status, 404, path);
    assert.equal(typeof res.body.error, "string");
  }
  assert.equal((await send("GET", "/payments/%zz")).status, 400);
});
