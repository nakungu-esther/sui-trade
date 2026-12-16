# Merchant API (v1)

The merchant API lets a business's own systems create invoices and payment links and read
invoices, payments and settlements. It is versioned under `/api/v1` and described by an OpenAPI 3.1
document at `GET /api/v1/openapi.json`. The developer portal (`/dashboard/developers/docs`) renders
that document; a test fails if the document and the router disagree.

**Status in this release: sandbox only.** TEST keys (`sk_test_…`) work against a separate sandbox
business that holds simulated data. LIVE keys can be created but every request with one is refused
with `403 LIVE_KEYS_DISABLED`, and `LIVE_API_KEYS_ENABLED=true` is rejected at start-up. Payments run
on the Sui Testnet. Nothing in this API moves real money, and payment links cannot be paid yet.

## Endpoints

| Method | Path | Permission | Notes |
| --- | --- | --- | --- |
| GET | `/openapi.json` | none | The OpenAPI 3.1 document. |
| GET | `/business/profile` | `business:read` | Name, country, type, verification status, `sandbox`. No tax id, registration number, email, phone or address. |
| POST | `/invoices` | `invoices:write` | Creates a DRAFT invoice. Same fields and rules as the dashboard; totals are calculated by the server. Idempotent. |
| GET | `/invoices` | `invoices:read` | `status`, list parameters. |
| GET | `/invoices/{id}` | `invoices:read` | |
| POST | `/invoices/{id}/issue` | `invoices:write` | DRAFT → ISSUED. Returns `hostedUrl`, a fresh public link (only in this response). Idempotent. |
| POST | `/payment-links` | `payment_links:write` | Title, amount, fiat currency, optional expiry. `paymentAvailable` is always `false`. Idempotent. |
| GET | `/payment-links` | `payment_links:read` | `status`, list parameters. |
| GET | `/payment-links/{id}` | `payment_links:read` | |
| GET | `/payments` | `payments:read` | Read only. `status`, `invoiceId`, list parameters. |
| GET | `/payments/{id}` | `payments:read` | |
| GET | `/settlements` | `settlements:read` | Read only. `status`, `paymentId`, list parameters. |
| GET | `/settlements/{id}` | `settlements:read` | |

There are no endpoints that execute payments, verify transactions, request settlements, open
disputes or refunds, or reach any administrative function. The API reuses the existing services:
invoice creation and issuing go through the same functions the dashboard uses
(`createInvoiceForBusiness`, `issueInvoiceForBusiness`), with the API key recorded in the audit log in
place of a user.

## Requests and responses

* Authentication: `Authorization: Bearer sk_test_…` (see [API_KEY_SECURITY.md](API_KEY_SECURITY.md)).
  Session cookies are ignored on `/api/v1`, so CSRF does not apply.
* Bodies are JSON and validated strictly: unknown fields are refused with `422 VALIDATION_ERROR`.
* Amounts are decimal strings (`"250.00"`), never floating-point numbers. The server converts them to
  minor units with the currency registry's decimal places and refuses extra precision.
* Success: `{ "success": true, "data": … }`. A single record is the `data`; a list is
  `{ "object": "list", "items": […], "page", "limit", "total", "hasMore" }`.
* Errors: `{ "success": false, "error": { "code", "message", "details?", "requestId" } }`. The `code`
  is stable; the `message` is for people.
* Every response carries `SuiTrade-Version` (the API version date) and `Cache-Control: no-store`.

### Lists

`page` (from 1), `limit` (1–100, default 20), `sort` (`createdAt` oldest first or `-createdAt`
newest first, the default), `createdFrom` and `createdTo` (ISO 8601 instants), plus the per-resource
filters in the table. Ties are broken by id, so pages are stable.

### Data left out

Records are shaped for integrations and travel to third-party servers in webhooks, so they omit:
buyer email and postal address, payer and refund wallet addresses, payout provider names and
references, user ids, free-text dispute descriptions, and business tax and registration numbers.

### Business scope

Every query is filtered by the key's business. A TEST key's business is the sandbox business, so it
cannot read the real business's invoices, payments or settlements; a record of another business is
answered with `404 NOT_FOUND`, the same as a record that does not exist.

## Idempotency

POST requests accept `Idempotency-Key` (8–128 of `A–Z a–z 0–9 _ -`). The existing idempotency store
is reused, scoped to `business:<id>` plus method and path, so a retry with a rotated key of the same
business still replays. For 24 hours:

* same key, same body → the stored response, with `Idempotency-Replayed: true`;
* same key, different body → `409 IDEMPOTENCY_CONFLICT`;
* same key while the first request is running → `409 IDEMPOTENCY_IN_PROGRESS`;
* a 5xx response is not stored, so the request can be retried.

## Rate limits

Per key (`API_KEY_RATE_LIMIT_PER_MINUTE`, default 120) and per business across all its keys
(`API_BUSINESS_RATE_LIMIT_PER_MINUTE`, default 600), in one-minute windows, plus a per-address limit
before authentication to slow key guessing. Refusals return `429 RATE_LIMITED` with
`details.scope` = `key`, `business` or `ip`, and standard `RateLimit` headers. The counters are held in
process memory: with several API instances each instance counts separately (see Limitations).

## Error codes

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_IDEMPOTENCY_KEY` | Malformed Idempotency-Key. |
| 401 | `API_KEY_MISSING` | No bearer key. |
| 401 | `API_KEY_INVALID` | Malformed or unknown key. |
| 401 | `API_KEY_REVOKED` | Revoked key. |
| 401 | `API_KEY_EXPIRED` | Expired key. |
| 403 | `LIVE_KEYS_DISABLED` | LIVE key used; live keys are disabled. |
| 403 | `INSUFFICIENT_PERMISSION` | The key lacks the endpoint's permission (`details.required`). |
| 404 | `NOT_FOUND` | No such record for this business, or no such endpoint. |
| 409 | `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS` | See Idempotency. |
| 409 | `INVOICE_NUMBER_IN_USE` | Duplicate invoice number in the business. |
| 409 | `INVALID_TRANSITION` | For example issuing an invoice that is not a draft. |
| 422 | `VALIDATION_ERROR` | Body or query failed validation; `details` lists fields. |
| 422 | `UNSUPPORTED_CURRENCY`, `INVALID_AMOUNT`, `INVALID_EXPIRY` | Business rule failures. |
| 429 | `RATE_LIMITED` | See Rate limits. |

## Sample integration

```bash
export SUITRADE_KEY=sk_test_XXXXXXXXXXXX_…        # from the developer portal, shown once
export API=http://localhost:4000/api/v1           # or your deployment's API URL

# 1. Check the key
curl -s $API/business/profile -H "Authorization: Bearer $SUITRADE_KEY"

# 2. Create an invoice (safe to retry with the same Idempotency-Key)
curl -s -X POST $API/invoices \
  -H "Authorization: Bearer $SUITRADE_KEY" \
  -H "Idempotency-Key: order-1001-create" \
  -H "Content-Type: application/json" \
  -d '{"invoiceNumber":"INV-1001","buyerName":"David Okello","buyerEmail":"david@buyer.example",
       "buyerCountry":"KE","issueDate":"2026-12-21","dueDate":"2027-01-20","currency":"USD",
       "items":[{"description":"Arabica coffee, 60 kg bag","quantity":"2","unitPrice":"180.00"}],
       "tax":"0","discount":"0"}'

# 3. Issue it and send hostedUrl to the buyer
curl -s -X POST $API/invoices/<id>/issue -H "Authorization: Bearer $SUITRADE_KEY" -H "Idempotency-Key: order-1001-issue"

# 4. Page through issued invoices
curl -s "$API/invoices?status=ISSUED&limit=50&page=1" -H "Authorization: Bearer $SUITRADE_KEY"
```

Then register a webhook endpoint (see [WEBHOOKS.md](WEBHOOKS.md)) and verify signatures with
`examples/webhooks/verify-signature.ts` or run `examples/webhooks/receiver.mjs`.

## Limitations

* Sandbox only; LIVE keys and LIVE webhook endpoints are refused.
* Payment links record an amount but cannot be paid; there is no checkout page.
* Payments are read only, and in the sandbox there are none: simulated payment events do not create
  payment records (see [DEVELOPER_SANDBOX.md](DEVELOPER_SANDBOX.md)).
* `payment.*` and `invoice.paid` webhooks have producers ready for the payments core but no live
  caller yet, because the payment confirmation flow is not built.
* Rate-limit counters are per process. A shared store (Redis) is needed before running several API
  instances.
* Offset pagination: rows created while paging can shift pages. Use `createdFrom`/`createdTo` windows
  for exports.
