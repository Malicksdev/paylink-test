# Parts C and D: Design and AI

## Part C: System design

### Sketch

```
  1. PAYING

  +------------+
  | App        |--+   +-------------+   +-------+   +---------+   +--------+
  +------------+  +-->| PayLink API |-->| Queue |-->| Workers |-->| M-Pesa |
  +------------+  +-->| saves first |   +-------+   +---------+   +--------+
  | USSD       |--+   +------+------+
  +------------+             |
                             v
                      +-------------+
                      |  Database   |  payments + ledger
                      +-------------+
                             ^
  2. THE RESULT              |
                             |
  +--------+   +-------------+---+   +-------+   +---------+   +----------+
  | M-Pesa |-->| Callback API    |-->| Queue |-->| Workers |-->| SMS to   |
  +--------+   | check signature |   +-------+   | update  |   | customer |
               | save, reply 200 |               | ledger  |   | and shop |
               +-----------------+               +---------+   +----------+

  3. SAFETY CHECKS

  Every few minutes : ask M-Pesa about payments that are still pending
  Every morning     : compare our ledger with M-Pesa's statement
```

10,000 payments a minute is about 167 a second. The queues absorb the peaks, and we add workers when they grow.

### 1. The money left M-Pesa, but the callback never came

- The payment stays `pending`. We never guess that it failed.
- After 2 minutes, a job asks M-Pesa for the payment's status, and keeps asking with longer gaps.
- The answer goes through the same code as a callback, so a late callback cannot credit the shop twice.
- The customer sees "Processing, please do not pay again". If there is still no answer after a day, a person checks it against the statement.

### 2. Confirm is pressed twice on USSD

- We create one payment ID **before** showing the confirm screen.
- Confirm moves that payment from `created` to `sent` in a single database update. Only one press can win; the second just shows the status.
- We send M-Pesa the same payment ID as the reference if we ever retry.
- If the session drops and they dial again, we show the payment already in progress instead of starting a new one.

### 3. The callback said FAILED, but the statement says it succeeded

- The morning check finds the difference, and we confirm it with the provider.
- The old payment is not edited. We add one correction to the ledger, linked to that payment, which credits the shop the amount minus the fee. It can only be added once.
- We tell the shop and the customer.
- If the customer has already paid again, or the sale was cancelled, we refund this payment instead of crediting it.

### 4. Proving every shop's balance is correct

- Every movement of money is a ledger line that is never edited or deleted.
- **Check each shop:** opening balance + payments - fees - refunds - withdrawals = closing balance. This must equal the balance we show.
- **Check the provider:** match every transaction ID and amount with M-Pesa's statement, looking for payments only we have, payments only they have, and different amounts.
- **Check the total:** the money we hold must cover all shop balances added together.
- Any difference, even TZS 1, raises an alert and a person resolves it.

## Part D: AI for fraud

### 1. Signals

- **Speed:** payments per phone, device and shop in the last hour
- **Amount:** compared with what is normal for that customer and shop
- **Device:** new device or recent SIM swap
- **Behaviour:** many failed tries, unusual time of day
- **Links:** many phones paying one shop, or one phone paying many shops
- **Shop:** very new, or a sudden rise in sales or refunds
- **History:** past payments that people confirmed as fraud or honest, so the model can learn

### 2. Should we trust the 99.9% accurate model?

**No, not from that number.** If 1 in 1,000 payments is fraud, a model that always says "not fraud" is also 99.9% accurate, and it catches nothing.

I would ask two questions instead:

- **Recall:** of all the real fraud, how much did it catch?
- **Precision:** of the payments it flagged, how many were really fraud?

Then I would run it on new live payments without blocking anyone, and compare its answers with what really happened.

### 3. An honest customer is flagged

- No automatic ban. The model gives a risk score, and people decide the serious cases.
- We hold the payment and ask for a quick extra check, such as a one-time code.
- If that does not settle it, a person reviews it within a fixed time. We then release the payment, or refund it if it cannot go ahead.
- We explain politely, in Swahili or English, without accusing them, and give them a number to call.
- We record the mistake, use it to improve the model, and track how often honest customers are flagged.
