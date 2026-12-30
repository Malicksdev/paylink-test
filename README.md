# PayLink API

PayLink lets small shops in Tanzania take mobile money payments. A customer pays, the mobile money provider confirms the result with a signed callback, and PayLink adds the money to the shop's balance after keeping its fee.

Built with TypeScript, Node.js and Express. Data is kept in memory, so restarting the API resets it.

## Start the API

You need Node.js 20 or newer.

```bash
npm start
```

This installs the dependencies and starts the API on <http://localhost:8000>.

| Command | What it does |
|---|---|
| `npm start` | Installs dependencies and starts the API |
| `npm test` | Runs the automated tests (after `npm start` or `npm install`) |
| `npm run typecheck` | Checks the TypeScript types |

The callback secret defaults to `paylink_test_secret`. Set the `PAYLINK_SECRET` environment variable to use another one.

## Endpoints

Two shops exist at the start, both with a balance of 0: `M001` (Mama Neema Shop) and `M002` (Kariakoo Electronics).

### Create a payment: `POST /payments`

```bash
curl -i http://localhost:8000/payments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1" \
  -d '{"merchant_id": "M001", "amount": 10000, "phone": "255712345678"}'
```

Reply `201`:

```json
{"id": "pay_3f9c2a7b1d4e5f60", "merchant_id": "M001", "amount": 10000, "phone": "255712345678", "fee": 100, "status": "pending"}
```

| Input | Rule |
|---|---|
| `Idempotency-Key` header | Required. Sending the same key again returns the original payment |
| `merchant_id` | Must be an existing shop |
| `amount` | Whole number from 1,000 to 5,000,000 |
| `phone` | `255` followed by 9 digits, the first of which is 6 or 7 |

### Receive a provider callback: `POST /callbacks/momo`

The `X-PayLink-Signature` header must be the HMAC-SHA256 of the raw request body, in hex. Replace the payment id below with a real one:

```bash
BODY='{"payment_id": "pay_3f9c2a7b1d4e5f60", "status": "SUCCESS", "provider_txn_id": "MP0001", "amount": 10000}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac paylink_test_secret | awk '{print $NF}')

curl -i http://localhost:8000/callbacks/momo \
  -H "Content-Type: application/json" \
  -H "X-PayLink-Signature: $SIG" \
  -d "$BODY"
```

Reply `200` with the updated payment.

| Callback | Payment becomes | Shop balance |
|---|---|---|
| `SUCCESS`, amount matches | `success` | Goes up by the amount minus the fee |
| `FAILED`, amount matches | `failed` | No change |
| Amount does not match | `flagged` | No change |

### Get a payment: `GET /payments/{id}`

```bash
curl http://localhost:8000/payments/pay_3f9c2a7b1d4e5f60
```

Reply `200` with the payment, in the same shape as when it was created.

### Get a shop's balance: `GET /merchants/{id}/balance`

```bash
curl http://localhost:8000/merchants/M001/balance
```

Reply `200`:

```json
{"merchant_id": "M001", "balance": 9900}
```

### Errors

Every error is JSON, such as `{"error": "amount must be from 1000 to 5000000"}`.

| Status | Meaning |
|---|---|
| 400 | Bad input, including malformed JSON or a missing `Idempotency-Key` |
| 401 | Missing or wrong callback signature |
| 404 | Payment, shop or route not found |
| 409 | The request conflicts with what already happened |

## Fee

PayLink keeps 1% of each successful payment, rounded down to the shilling, with a minimum of TZS 100. All amounts are whole shillings, so no fractions of a shilling are ever stored.

| Amount | Fee | Shop receives |
|---|---|---|
| 1,000 | 100 | 900 |
| 10,000 | 100 | 9,900 |
| 12,345 | 123 | 12,222 |
| 5,000,000 | 50,000 | 4,950,000 |

## How the code is organised

| File | Job |
|---|---|
| `src/server.ts` | Starts the API on port 8000 |
| `src/app.ts` | Routes, and turning errors into JSON |
| `src/paylink.ts` | The money rules: payments, fees, balances, repeated callbacks |
| `src/validation.ts` | Checks the input |
| `src/signature.ts` | Creates and checks callback signatures |
| `src/errors.ts` | The error type that carries a status code |
| `test/api.test.ts` | Tests that call the running API over HTTP |

## Keeping the money safe

- **Signature first.** A callback is rejected before its content is read unless its signature matches the exact bytes received. The comparison is constant-time.
- **Credited once.** The callback that settles a payment is remembered. A repeat gets a `200` but does nothing.
- **No race conditions.** Checking a payment and changing the balance happen in one synchronous step, so two callbacks arriving together cannot both add money.

## Choices the rules did not cover

| Situation | What the API does |
|---|---|
| Same `Idempotency-Key`, same details | `201` with the original payment, showing its current status |
| Same `Idempotency-Key`, different details | `409`, because returning the original could hide a mistake |
| Rejected request | Does not use up its `Idempotency-Key` |
| Unknown shop when creating a payment | `404` |
| Exact repeat of a callback | `200`, so the provider stops retrying |
| Different callback for a settled payment | `409`, and nothing changes |
| Amount does not match on a `FAILED` callback | `flagged`, the same as for `SUCCESS` |
| Later callbacks for a `flagged` payment | It stays `flagged` until a person has looked at it |
| `provider_txn_id` already used by another payment | Accepted, because the rules do not say it is unique and their examples use `MP0001` for two payments |

## With more time

- Store data in a database, with a transaction around each callback and a unique constraint on the idempotency key.
- Keep a ledger entry for every balance change, so a balance can always be explained.
- Add a way for staff to review and resolve `flagged` payments.
- Expire old idempotency keys, and add request logging and rate limits.
