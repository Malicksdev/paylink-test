# Part B: Code review

**Verdict: do not go live tomorrow.** Anyone on the internet can credit a shop with a fake callback, a normal provider retry pays a shop twice, and any logged-in user can send PayLink's money to any phone. Problems 1 to 9 must be fixed first.

## Critical: money can be stolen or lost

### 1. The callback signature is never checked (lines 5, 7-8)
- **Why it matters:** `MOMO_SECRET` is defined but never used. Anyone who knows or guesses a payment id can POST `{"status": "SUCCESS"}` and add money to a shop without paying.
- **Fix:** compute the HMAC-SHA256 of the **raw** body, compare it with `X-PayLink-Signature` using `crypto.timingSafeEqual`, and return 401 if it is missing or wrong. `express.json()` on line 3 throws the raw bytes away, so they must be kept.

### 2. The same callback credits the shop again (lines 11-16)
- **Why it matters:** providers retry callbacks. The code never checks whether the payment is already `success`, so three callbacks for TZS 10,000 pay the shop three times. A late SUCCESS also overwrites a `failed` payment.
- **Fix:** only settle a payment that is still `pending`, and check that inside the same transaction that changes the balance.

### 3. Two callbacks at once lose money (lines 13-15)
- **Why it matters:** the balance is read, changed in JavaScript, then written back. If two payments for one shop arrive together, both read 50,000 and the second write wipes out the first credit.
- **Fix:** let the database do the sum: `UPDATE merchants SET balance = balance + $1 WHERE id = $2`. Lock the payment row with `SELECT ... FOR UPDATE`.

### 4. No transaction around the two updates (lines 15-16)
- **Why it matters:** if the server crashes after line 15, the shop has the money but the payment is still pending. The provider's retry then credits it again.
- **Fix:** put both updates in one database transaction, so both happen or neither does.

### 5. SQL injection (line 12)
- **Why it matters:** `payment_id` is pasted into the SQL. Sending `x' OR status = 'pending' LIMIT 1 --` matches a payment the sender does not know, and other input could read or damage data.
- **Fix:** use a parameter, as line 13 does: `db.one('SELECT * FROM payments WHERE id = $1', [payment_id])`.

### 6. The callback amount is trusted (lines 8, 14)
- **Why it matters:** the shop is credited with whatever amount the callback says, not what the payment was for. A TZS 1,000 payment can credit TZS 5,000,000.
- **Fix:** compare it with `pay.amount`. If they differ, mark the payment `flagged` and add nothing. Always calculate from the stored amount.

### 7. Refund sends any amount to any phone (line 28)
- **Why it matters:** `phone` and `amount` come from the request body. A user can refund a TZS 1,000 payment as TZS 5,000,000 to their own number.
- **Fix:** use `pay.phone` and `pay.amount` from the database and ignore the body.

### 8. Any logged-in user can refund any payment (lines 26-27)
- **Why it matters:** `requireLogin` proves who the user is, not what they may do. Shop A can refund Shop B's payments by changing the id in the URL.
- **Fix:** check that the payment belongs to the user's shop and that their role may refund. Otherwise return 404 or 403.

### 9. A payment can be refunded many times, or without being paid (lines 26-30)
- **Why it matters:** the status is never checked, nothing is saved, and the shop's balance is not reduced. Two clicks send the money twice, a pending or failed payment can be refunded, and PayLink carries the loss with no record.
- **Fix:** in one transaction, move the payment from `success` to `refunding` and take the money off the shop's balance. Then call the provider with an idempotency key and mark it `refunded`.

## High: wrong money, leaked secrets

### 10. The fee is wrong (line 14)
- **Why it matters:** `* 0.99` ignores the TZS 100 minimum: on TZS 1,000 the shop gets 990 instead of 900. It also creates part-shillings: 10,050 gives 9,949.5 instead of 9,950. Decimal numbers are not exact, so the errors add up. If the driver returns `balance` as a string (common for BIGINT and NUMERIC), `+` joins the text instead of adding.
- **Fix:** whole shillings only: `fee = Math.max(100, Math.floor(amount / 100))`, then credit `amount - fee`.

### 11. A live secret is in the code (line 5)
- **Why it matters:** everyone with access to the repo, now or later, can sign fake callbacks. Deleting the line does not remove it from Git history.
- **Fix:** read it from an environment variable or secret manager, refuse to start without it, and **replace the secret now**, because this one is exposed.

### 12. Error details are sent to the caller (line 32)
- **Why it matters:** `err.stack` shows file paths, library names and sometimes SQL, which helps an attacker.
- **Fix:** log the error on the server and return `{"error": "internal server error"}`.

### 13. Anyone can read any payment (lines 21-24)
- **Why it matters:** there is no login or ownership check, and `SELECT *` returns every column, including the customer's phone number and any column added later.
- **Fix:** require login, check the payment belongs to the caller's shop, and return only named fields.

### 14. FAILED callbacks are ignored (line 11)
- **Why it matters:** a failed payment stays `pending` for ever, so the shop and customer never learn the result. Unknown statuses also get `ok`.
- **Fix:** mark the payment `failed`, and return 400 for any other status.

## Medium: reliability and tracing

### 15. Database errors may never reach the error handler (lines 7, 21, 26, 32)
- **Why it matters:** Express 4 does not catch errors thrown in `async` handlers. The request hangs, and Node may stop the whole server. Even when caught, an unknown payment gives 500 instead of 404.
- **Fix:** use Express 5, or `try/catch` with `next(err)`. Use `oneOrNone` and return 404 when nothing is found.

### 16. The provider's transaction id is thrown away (line 8)
- **Why it matters:** without `provider_txn_id`, our records cannot be matched to the provider's statement, so missing or extra money is hard to find.
- **Fix:** save it on the payment in the same transaction.

### 17. The whole callback is logged before it is checked (line 9)
- **Why it matters:** customer or payment data can end up in plain-text logs, and anyone can fill the logs with fake callbacks.
- **Fix:** log after the signature check, and only the payment id, status and provider transaction id.

## Corrected code

This assumes `pg-promise` (the code already uses `db.one`), a `fee` saved on each payment, and `requireLogin` setting `req.user.merchant_id`.

```js
const crypto = require('crypto');
const express = require('express');
const app = express();

const MOMO_SECRET = process.env.MOMO_SECRET;
if (!MOMO_SECRET) throw new Error('MOMO_SECRET is not set');

// Keep the raw bytes, because the signature covers exactly what was sent.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));

function validSignature(rawBody, signature) {
  if (!rawBody || !/^[0-9a-f]{64}$/i.test(signature || '')) return false;
  const expected = crypto.createHmac('sha256', MOMO_SECRET).update(rawBody).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

app.post('/callbacks/momo', async (req, res, next) => {
  try {
    if (!validSignature(req.rawBody, req.get('X-PayLink-Signature'))) {
      return res.status(401).json({ error: 'missing or wrong signature' });
    }
    const { payment_id, status, amount, provider_txn_id } = req.body;
    if (!payment_id || !provider_txn_id || !['SUCCESS', 'FAILED'].includes(status)) {
      return res.status(400).json({ error: 'invalid callback' });
    }

    const code = await db.tx(async (t) => {
      // FOR UPDATE makes a second callback for this payment wait its turn.
      const pay = await t.oneOrNone('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [payment_id]);
      if (!pay) return 404;

      let result = status === 'SUCCESS' ? 'success' : 'failed';
      if (amount !== Number(pay.amount)) result = 'flagged';
      if (pay.status !== 'pending') return pay.status === result ? 200 : 409;

      await t.none('UPDATE payments SET status = $1, provider_txn_id = $2 WHERE id = $3',
        [result, provider_txn_id, pay.id]);
      if (result === 'success') {
        await t.none('UPDATE merchants SET balance = balance + $1 WHERE id = $2',
          [Number(pay.amount) - Number(pay.fee), pay.merchant_id]);
      }
      return 200;
    });

    if (code === 404) return res.status(404).json({ error: 'payment not found' });
    if (code === 409) return res.status(409).json({ error: 'payment is already settled' });
    res.json({ received: true });
  } catch (err) { next(err); }
});

app.post('/payments/:id/refund', requireLogin, async (req, res, next) => {
  try {
    const pay = await db.tx(async (t) => {
      // Only one request can move this payment out of 'success'.
      const p = await t.oneOrNone(
        `UPDATE payments SET status = 'refunding'
         WHERE id = $1 AND merchant_id = $2 AND status = 'success' RETURNING *`,
        [req.params.id, req.user.merchant_id]);
      if (!p) return null;
      // Take back what the shop received; PayLink gives up its fee.
      const shop = await t.oneOrNone(
        'UPDATE merchants SET balance = balance - $1 WHERE id = $2 AND balance >= $1 RETURNING id',
        [Number(p.amount) - Number(p.fee), p.merchant_id]);
      if (!shop) throw Object.assign(new Error('not enough balance to refund'), { status: 409 });
      return p;
    });
    if (!pay) return res.status(409).json({ error: 'payment cannot be refunded' });

    // If this times out, the payment stays 'refunding'. Ask the provider what
    // happened before trying again, and reuse the same key.
    await momo.sendMoney(pay.phone, pay.amount, { idempotencyKey: `refund_${pay.id}` });
    await db.none("UPDATE payments SET status = 'refunded' WHERE id = $1", [pay.id]);
    res.json({ id: pay.id, status: 'refunded' });
  } catch (err) { next(err); }
});

app.use((err, req, res, next) => {
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'internal server error' : err.message });
});
```
