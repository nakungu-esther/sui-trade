# Developer sandbox

## What it is

Each real business can have one **sandbox business**: a separate `businesses` row with
`is_sandbox = true` and `sandbox_of_business_id` pointing at the real business. It is created the
first time an owner or administrator creates a TEST key or TEST webhook endpoint, or presses
"Create sandbox business" in the portal.

* It has no members, so it never appears in anyone's business list, dashboard, team or reports.
* It is never verified: a database trigger refuses any change to its verification status, and it
  cannot be turned into a real business.
* Its name ends in "(Sandbox)" and its description says SIMULATED.
* TEST keys and TEST webhook endpoints belong to it; the database refuses a TEST key on a real
  business and a LIVE key on a sandbox.

A TEST key can therefore only read and write the sandbox's own records. It cannot see the real
business's invoices, payments, settlements or usage, and production data cannot leak into sandbox
responses or webhooks.

## What you can do

| Step | How |
| --- | --- |
| Test keys | Portal → API keys → Create key → TEST |
| Test invoices | `POST /api/v1/invoices`, `POST /api/v1/invoices/{id}/issue` with the TEST key (real invoice logic, sandbox business) |
| Payment links | `POST /api/v1/payment-links` |
| Webhook endpoint | Portal → Webhooks → Register (TEST) |
| Connectivity | Portal → Webhooks → Send test event (`webhook.test`, signed like any event) |
| Simulated events | Portal → Sandbox → choose an issued sandbox invoice and an event |
| Delivery history and retry | Portal → Delivery history |

## Simulated events

Available: `payment.pending`, `payment.confirmed`, `payment.failed`, `invoice.paid`,
`settlement.quoted`, `settlement.processing`, `settlement.failed`.

* Each is recorded as a webhook event with `simulated: true` and `livemode: false`, and delivered to
  the sandbox's subscribed endpoints like any other event. The objects inside carry `simulated: true`,
  and payment and settlement ids start with `sim_`.
* **Nothing else changes.** No payment, blockchain transaction or settlement rows are created, the
  invoice keeps its status, and neither the Sui network nor a payout provider is called. That keeps
  simulation separate from the Testnet payment flow and from the mock payout provider.
* Consequently `GET /payments` and `GET /settlements` stay empty in the sandbox, and fetching a
  `sim_…` id returns 404. Use the simulated events to test your webhook handling, not your reads.
* There is **no simulated `settlement.completed`**: a simulated successful payout must never look
  like a real one. `settlement.completed` is only produced by the settlement service.
* The simulator refuses draft and cancelled invoices and invoices of the real business, and each
  simulation is audited (`developer.sandbox_event_simulated`).

## Local development

* `APP_ENV=development` allows `http://` webhook URLs.
* `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` allows `localhost` and private addresses, so
  `node examples/webhooks/receiver.mjs` can receive deliveries on your machine. It is refused outside
  development.
* `WEBHOOK_SECRET_ENCRYPTION_KEY` may be left empty in development (a key is derived from
  `SESSION_SECRET`); set it everywhere else (`openssl rand -hex 32`).

## What the sandbox is not

* Not a Testnet wallet or payment simulator. To exercise the real payment verification path, use the
  Testnet flow and, for local data, `pnpm --filter @suitrade/api simulate:payment` (development only).
* Not a place for real customer data: use invented buyers and amounts.
* Not production: LIVE keys and LIVE endpoints are disabled in this release.
