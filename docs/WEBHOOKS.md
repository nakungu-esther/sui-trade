# Webhooks

SuiTrade sends signed HTTPS POST requests to endpoints a business registers in the developer portal.

## Events

| Type | Sent when | Producer |
| --- | --- | --- |
| `invoice.created` | An invoice is created (dashboard or API). | Invoice service, after commit |
| `invoice.issued` | An invoice is issued. | Invoice service |
| `invoice.paid` | An invoice is paid in full by a verified payment. | Ready for the payments core; sandbox simulator |
| `payment.pending` | A payment transaction was reported and awaits verification. | Ready for the payments core; sandbox simulator |
| `payment.confirmed` | The backend verified the payment on chain. | Ready for the payments core; sandbox simulator |
| `payment.failed` | A payment failed or could not be verified. | Ready for the payments core; sandbox simulator |
| `payment_link.created` | A payment link is created. | Payment link service |
| `settlement.quoted` | A payout was quoted. | Settlement service |
| `settlement.processing` | A quoted payout was sent to the payout provider. | Settlement service |
| `settlement.completed` | The payout provider confirmed the payout. | Settlement service (never simulated by the sandbox) |
| `settlement.failed` | The payout provider reported failure. | Settlement service; sandbox simulator |
| `dispute.opened` | A dispute was opened. | Dispute service |
| `refund.completed` | A refund transaction was verified on chain. | Refund service |
| `webhook.test` | "Send test event" in the portal. Only to that endpoint. | Portal |

### How events are produced

* Only backend services produce events, after their database transaction commits. There is no route
  that lets a client create an event.
* Each producer reloads the record and checks its state first. `payment.confirmed` requires the
  payment to be `CONFIRMED` **and** its blockchain transaction to have been verified with execution
  status `SUCCESS`; a browser's claim, a pending payment or a failed transaction produce nothing.
* Each event has a dedupe key (`<type>:<record id>`, unique in the database), so producing the same
  event twice records it once.
* The event and one delivery row per subscribed, active endpoint are written in one transaction. The
  stored payload is immutable (trigger) and is exactly what every attempt sends.
* Events of a real business are recorded even though LIVE endpoints cannot be registered yet; they
  are not delivered anywhere.

### Payload

```json
{
  "id": "2b4f0d8e-…",
  "object": "event",
  "type": "invoice.created",
  "apiVersion": "2026-12-21",
  "createdAt": "2026-12-21T09:00:00.000Z",
  "livemode": false,
  "simulated": false,
  "data": { "object": { "id": "…", "object": "invoice", "status": "DRAFT", "total": "360.00", … } }
}
```

`data.object` has the same shape as the API returns for that record, with the same data left out
(see [MERCHANT_API.md](MERCHANT_API.md)). It is the record as it was when the event was produced.

## Delivery

| Rule | Value |
| --- | --- |
| Method | `POST`, `Content-Type: application/json`, `User-Agent: SuiTrade-Webhooks/1.0` |
| Success | Any 2xx within the timeout |
| Timeout | `WEBHOOK_TIMEOUT_MS`, default 10 s |
| Redirects | Never followed; a 3xx is a failure |
| Response kept | First 500 characters, control characters removed |
| Retries | Exponential: `WEBHOOK_RETRY_BASE_SECONDS` (30) × 2ⁿ⁻¹, capped at 6 hours, plus up to 10 % jitter |
| Attempts | `WEBHOOK_MAX_ATTEMPTS`, default 8, then `EXHAUSTED` |
| Ordering | Not guaranteed. Use `createdAt` and the record's status. |

Statuses: `PENDING` → `DELIVERING` → `DELIVERED`, or `FAILED` (with `next_retry_at`) → … →
`EXHAUSTED` (the dead-letter state). A delivery is claimed with a conditional update, so two workers
never send the same attempt. Attempts interrupted by a stopped process (`DELIVERING` for longer than
the timeout plus a minute) are put back as `FAILED` by the sweep.

The first attempt runs in the background right after the event is recorded. The
`webhook-delivery` scheduled task (every 30 seconds, through BullMQ when `REDIS_URL` is set, otherwise
an in-process timer) recovers interrupted attempts and makes due retries, 50 at a time. None of this
runs inside, or can fail, the business action that produced the event.

Merchants can see each delivery's attempts, response status and summary, error and payload in the
portal, and retry a `FAILED` or `EXHAUSTED` delivery by hand (one attempt now).

## Endpoints

* Register, change URL, description or events, disable and enable, rotate the signing secret, and
  send a test event: owners and administrators (`developer:manage`), CSRF-protected, audited
  (`webhook_endpoint.*`, with the URL host only).
* At most 10 endpoints per environment. Only TEST endpoints in this release.
* The signing secret (`whsec_…`) is shown once. It is stored as a SHA-256 hash plus an AES-256-GCM
  ciphertext under `WEBHOOK_SECRET_ENCRYPTION_KEY`, because signing needs the secret itself. In
  `APP_ENV=development` only, an unset key is derived from `SESSION_SECRET`; other environments
  refuse to start without it.
* Rotation keeps the previous secret signing deliveries for 24 hours.

## URL safety (SSRF)

Checked when a URL is registered or changed, and again on every delivery:

* `https` only (plain `http` is allowed only with `APP_ENV=development`);
* no user name or password, no fragment;
* names refused: `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.localdomain`, `metadata`,
  `metadata.google.internal`, and names without a dot;
* addresses refused, for IP literals and for **every** address a name resolves to: 0/8, 10/8,
  100.64/10, 127/8, 169.254/16 (cloud metadata), 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24,
  192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4; IPv6 `::`, `::1`, IPv4-mapped,
  NAT64, discard, Teredo, documentation, 6to4, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`.

At delivery the HTTP client resolves the name through the same check and connects to the address
that was checked, so a name that later points at an internal address (DNS rebinding) is refused.
`WEBHOOK_ALLOW_PRIVATE_TARGETS=true` lifts the address rules for local development only; it is
refused in any other environment.

## Receiving webhooks

1. Read the raw body; verify the signature ([WEBHOOK_SIGNATURES.md](WEBHOOK_SIGNATURES.md)).
2. Ignore an event id you have already processed (retries and replays reuse the id).
3. Answer 2xx quickly; do slow work afterwards.
4. Treat `simulated: true` events as test data.
5. For money movements, fetch the record from the API before acting if you need its latest state.

See `examples/webhooks/receiver.mjs` for a dependency-free receiver.
