# Notifications and automated alerts

Notifications tell business members about invoices, payments, settlements, reconciliation, and account security. They appear in the web app (the bell and `/notifications`), and selected types are also sent by email.

Code lives in `apps/api/src/modules/notifications`. The type catalog shared by the API and the web app is `packages/shared/src/notifications.ts`.

## How it works

```text
business action ──commit──▶ notificationEvents.x(id) ──(background)──▶ handler reloads the record and checks its state
                                                                       │
                                     notifyBusinessMembers / notifyUsers (permissions + preferences)
                                                                       │
                     one transaction: notifications rows (+ notification_deliveries rows for email, status QUEUED)
                                                                       │
                                     BullMQ job per delivery (jobId = delivery id) ──▶ worker ──▶ email provider
```

- **Separate from business logic.** Services call `notificationEvents.*` after their transaction commits. The call returns at once. A notification failure is logged and never undoes or delays the business action.
- **The handler trusts the database, not the caller.** Each handler reloads the record and refuses to notify when the state does not match, for example an "issued" event for a draft invoice.
- **No duplicates.** Every notification has an `eventKey` such as `invoice.issued:<invoiceId>`. `(user_id, event_key)` is unique, and inserts use `skipDuplicates`, so repeated events, retries, and concurrent scheduler runs cannot notify a user twice.
- **Email is a background job.** The delivery row is written in the same transaction as the notification. With Redis, BullMQ sends it. Without Redis, or if enqueueing fails, a sweeper sends rows from PostgreSQL. Two workers cannot send the same row: a worker claims it with a short lease first.
- **No route creates notifications.** The HTTP API can only list, count, and mark as read. Clients cannot raise internal events.

## Events

| Category | Type | Trigger | Recipients | Email |
| --- | --- | --- | --- | --- |
| Invoice | `invoice.issued` | Invoice issued (`POST /api/invoices/:id/issue`) | Members with `invoice:view` | Yes |
| Invoice | `invoice.cancelled` | Invoice cancelled | Members with `invoice:view` | No |
| Invoice | `invoice.due_soon` | Scheduler, once per invoice and due date | Members with `invoice:view` | Yes |
| Invoice | `invoice.overdue` | Scheduler, once per invoice | Members with `invoice:view` | Yes |
| Payment | `payment.received` | `notificationEvents.paymentVerified(paymentId)` | Members with `payment:view` | Yes |
| Payment | `payment.partially_received` | Same call, when the amount is below the intent or the invoice is `PARTIALLY_PAID` | Members with `payment:view` | Yes |
| Payment | `payment.verification_failed` | `paymentVerificationFailed(paymentId)` when the payment is `FAILED` | Members with `payment:view` | No |
| Payment | `payment.intent_expiring` | Scheduler, once per intent | Members with `payment:view` | No |
| Payment | `payment.intent_expired` | `paymentIntentExpired(intentId)`, plus a scheduler catch-up | Members with `payment:view` | No |
| Settlement | `settlement.requested` | `settlementRequested(id)`, once per request | Members with `settlement:view` | No |
| Settlement | `settlement.processing` | `settlementProcessing(id)` | Members with `settlement:view` | No |
| Settlement | `settlement.completed` | `settlementCompleted(id)` | Members with `settlement:view` | Yes |
| Settlement | `settlement.failed` | `settlementFailed(id)`, once per failure | Members with `settlement:view` | Yes |
| Reconciliation | `reconciliation.discrepancy_detected` | `discrepancyDetected({ businessId, discrepancyId, summary })` | Members with `report:view` | No |
| Reconciliation | `reconciliation.discrepancy_resolved` | `discrepancyResolved(...)` | Members with `report:view` | No |
| Security | `security.wallet_connected` | Wallet added | Owners and administrators | Yes |
| Security | `security.wallet_verified` | Wallet ownership proved by signature | Owners and administrators | Yes |
| Security | `security.new_sign_in` | Login from a user-agent and IP pair the account has not used | That user | Yes |
| Security | `security.ownership_transferred` | Ownership transfer | Previous and new owner | Yes |
| Security | `security.role_changed` | Member role changed | That member | Yes |
| Security | `security.member_removed` | Member removed (shown even though they left the business) | That member | Yes |
| Account | `account.created` | Registration | That user | No |

### Verification rules

- **Payment confirmation** is announced only when the payment is `CONFIRMED`, has `confirmedAt`, and has a `BlockchainTransaction` with `SUCCESS` whose amount, recipient, token type, and network match the payment intent. Anything else is refused and logged.
- **Settlement completion** is announced only when the settlement is `COMPLETED`, has `completedAt`, has a provider reference from a configured provider (not `unconfigured`), and its history shows `PROCESSING → COMPLETED`. A confirmed on-chain payment alone never produces it. Sandbox settlements say "no real funds moved".

### Wired today and waiting for modules

Invoice, wallet, sign-in, ownership, role, and removal events are wired into the existing services. **Payment, settlement, and reconciliation modules do not exist yet.** Their handlers are built and tested against seeded rows. When those modules are added, call the emitter after the commit, for example:

```ts
await prisma.$transaction(/* mark the payment CONFIRMED and store the verified chain record */);
notificationEvents.paymentVerified(payment.id);
```

## Preferences

`notification_preferences` has one row per user. A missing row means every option is on and the time zone is `UTC`.

- `inAppEnabled` and `emailEnabled` choose channels. With in-app off and email on, the row is kept for the email but hidden from the feed.
- `invoiceAlerts`, `paymentAlerts`, `settlementAlerts`, `reconciliationAlerts`, and `securityAlerts` switch whole categories off. `account.created` ignores them.
- `timezone` is an IANA zone. Times are stored in UTC. Instants (a sign-in, a payment-request expiry) are written in the reader's zone. An invoice due date is a calendar date and is shown as written.
- Suspended and deactivated accounts get nothing.

## Email

| Variable | Default | Purpose |
| --- | --- | --- |
| `EMAIL_PROVIDER` | `log` | `log` or `resend`. |
| `EMAIL_FROM` | | Sender, such as `SuiTrade Africa <alerts@example.com>`. Required for `resend`. |
| `RESEND_API_KEY` | | Required for `resend`. Never logged. |
| `RESEND_API_URL` | `https://api.resend.com/emails` | Override for a proxy or a test server. |
| `EMAIL_MAX_ATTEMPTS` | `5` | Attempts before a delivery is `FAILED`. |
| `EMAIL_RETRY_BASE_MS` | `30000` | Backoff base: 30 s, 1 min, 2 min, 4 min, capped at 6 h. |

The API refuses to start with `EMAIL_PROVIDER=resend` and no key or sender.

With `log`, the API sends nothing. It logs the subject and a masked recipient (`a***@example.com`), and marks the delivery `SKIPPED` with the reason "No email provider is configured". It never records a logged email as sent. In production the API also logs a warning at startup.

Errors are classified. Timeouts, network errors, HTTP 408, 429, and 5xx are transient and retried with exponential backoff. Other 4xx responses fail at once. The delivery id is sent as the provider's idempotency key, so a retried request is not delivered twice.

Emails are deliberately generic. They contain an invoice number or business name, a link to sign in, and nothing else: no amounts, wallet addresses, transaction digests, buyer details, or IP addresses. The in-app message, behind sign-in, has the detail.

To add a provider, implement `EmailProvider` in `email/provider.ts` and select it in `getEmailProvider()`.

## Jobs and schedule

All times are UTC.

| Job | Default schedule | Variable | What it does |
| --- | --- | --- | --- |
| `invoice-reminders` | Hourly, `0 * * * *` | `REMINDER_INVOICE_CRON` | `invoice.due_soon` for `ISSUED` or `PARTIALLY_PAID` invoices due within `INVOICE_DUE_SOON_DAYS` (3). `invoice.overdue` for unpaid invoices past due within `INVOICE_OVERDUE_LOOKBACK_DAYS` (30). |
| `payment-intent-reminders` | Every 15 min, `*/15 * * * *` | `REMINDER_PAYMENT_INTENT_CRON` | `payment.intent_expiring` for open intents expiring within `PAYMENT_INTENT_WARNING_MINUTES` (60). Catches up `payment.intent_expired` for intents marked `EXPIRED` in the last two days. Never changes payment state. |
| `delivery-sweep` | Every 5 min | | Sends email deliveries that BullMQ appears to have lost (10 minutes past due). |

Jobs are idempotent. The event key carries the invoice and due date, so a reminder goes out once per invoice and due date and an overdue notice once per invoice. Each run first skips invoices that already have the reminder. Schedulers are registered with BullMQ `upsertJobScheduler`, so several instances share one schedule.

### Where the workers run

| `REDIS_URL` | `NOTIFICATION_WORKERS` | Behaviour |
| --- | --- | --- |
| set | `inline` (default) | The API process runs the BullMQ email worker and the scheduler. |
| set | `off` | The API only enqueues. Run `pnpm --filter @suitrade/api worker` separately. Recommended for production. |
| unset | `inline` | In-process timers: sweep every 30 s, payment reminders every 15 min, invoice reminders hourly. For one instance only. |

`NOTIFICATION_QUEUE_PREFIX` (default `suitrade`) namespaces the BullMQ keys.

## API

All routes need a session. `PATCH` routes also need `x-csrf-token`.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/notifications` | Query: `page` (1+), `limit` (1–50, default 20), `type`, `category`, `read` (`true` or `false`), `businessId`. Returns `{ notifications, page, limit, total, unreadCount }`. |
| GET | `/api/notifications/unread-count` | `{ unreadCount }` |
| PATCH | `/api/notifications/:id/read` | Marks one read and returns it with the new `unreadCount`. Another user's id returns `404`. |
| PATCH | `/api/notifications/read-all` | Optional body `{ type?, category?, businessId? }`. Returns `{ updated, unreadCount }`. |
| GET | `/api/notification-preferences` | `{ preferences }` |
| PATCH | `/api/notification-preferences` | Any subset of the toggles and `timezone`. Unknown fields are rejected. |

Every query is scoped to the caller. Notifications that belong to a business are shown only while the caller is still a member of it, and `businessId` filters require membership (`403`). Each item includes a `link` to the related invoice, payment, settlement, or wallet page.

## Rate limits

Actions that notify other people or send email share a per-user budget of `SENSITIVE_RATE_LIMIT_MAX` requests every 15 minutes (default 30). The actions are issuing, cancelling, and relinking invoices; adding wallets and verifying wallet ownership; and changing roles, removing members, and transferring ownership. `PATCH /api/notifications/read-all` allows 60 a minute. Login and registration keep their own limit. The limits are in memory, so each API instance counts separately.
