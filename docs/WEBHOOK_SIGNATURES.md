# Webhook signatures

## Headers

```
SuiTrade-Event-Id:    2b4f0d8e-…                 same as the payload's id
SuiTrade-Event-Type:  invoice.created
SuiTrade-Timestamp:   1766300000                 Unix seconds, same as t= below
SuiTrade-Signature:   t=1766300000,v1=<64 hex>[,v1=<64 hex>]
SuiTrade-Delivery-Id: …                          one delivery to one endpoint
SuiTrade-Attempt:     1
```

## What is signed

```
signed_payload = `${t}.${rawBody}`
v1 = hex( HMAC-SHA256( key = signing secret (the whole "whsec_…" string), message = signed_payload ) )
```

* `rawBody` is the exact bytes of the request body. Verify **before** parsing JSON; a re-serialised
  body will not match.
* The timestamp is inside the signed string, so it cannot be changed without breaking the signature.
* During a secret rotation the header carries one `v1` for each active secret (new and previous, for
  24 hours). Accept the request if any `v1` matches your secret.
* Every retry is signed again with a new timestamp over the same body.

## Verifying

1. Parse `t` and every `v1` from `SuiTrade-Signature`. Reject if either is missing.
2. Reject if `|now − t| > 300` seconds (replay protection; keep your clock in sync).
3. Compute the expected HMAC and compare with each `v1` in constant time.
4. Parse the body. If you have already processed `id`, answer 2xx and stop (duplicate delivery or
   replay within the window).
5. Process, record `id`, answer 2xx within 10 seconds.

### Node.js (JavaScript, no dependencies)

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(rawBody, header, secret, toleranceSeconds = 300) {
  let t = null;
  const signatures = [];
  for (const part of (header ?? "").split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t" && /^\d+$/.test(value ?? "")) t = Number(value);
    if (key === "v1" && /^[0-9a-f]{64}$/.test(value ?? "")) signatures.push(value);
  }
  if (t === null || signatures.length === 0) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
  return signatures.some((hex) => {
    const actual = Buffer.from(hex, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
```

### TypeScript with Express

`examples/webhooks/verify-signature.ts` exports `verifySuiTradeWebhook`, which returns the parsed
event or a reason:

```ts
import express from "express";
import { verifySuiTradeWebhook } from "./verify-signature";

const app = express();
app.post("/webhooks/suitrade", express.raw({ type: "application/json" }), async (req, res) => {
  const result = verifySuiTradeWebhook({
    rawBody: req.body, // Buffer, because of express.raw
    signatureHeader: req.get("SuiTrade-Signature"),
    secret: process.env.SUITRADE_WEBHOOK_SECRET!,
  });
  if (!result.ok) return res.status(400).send(result.reason);
  if (await alreadyProcessed(result.event.id)) return res.sendStatus(200);
  await handle(result.event);
  await markProcessed(result.event.id);
  res.sendStatus(200);
});
```

`examples/webhooks/receiver.mjs` is a runnable receiver using only `node:http`.

## Server side

The API signs with `signatureHeader` in `apps/api/src/lib/webhooks/signing.ts` and has a matching
`verifySignature`. The unit tests check: a valid signature passes; a changed body, a re-formatted
body, a wrong secret or a malformed header fail; timestamps outside ±300 s fail even with a valid
signature; changing the timestamp breaks the signature; both secrets verify during a rotation.
