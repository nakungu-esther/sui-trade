# SuiTrade Africa

SuiTrade Africa is a cross-border business payment platform for African trade, starting with Uganda. Businesses will issue invoices, accept supported stablecoins on Sui, and request local-currency payout through licensed partners.

This repository is the Phase 1 MVP foundation:

- Next.js account application
- Express API with session authentication, CSRF checks, and role checks
- PostgreSQL schema for businesses, invoices, payments, chain records, and settlements
- Integer money helpers and explicit status transitions
- Docker Compose for PostgreSQL and Redis

It does not yet verify Sui transactions, deploy Move contracts, or contact a fiat provider. Dashboard numbers come from the database. A new account shows zeros.

## Database

PostgreSQL is the only application database. Prisma lives in `apps/api` and reads `DATABASE_URL` from the environment. The API loads `.env` from the working directory and then the repository root. Existing environment variables are left unchanged, and the values are not printed.

Copy the example file and keep the real URL in `.env` (that file is gitignored):

```bash
copy .env.example .env
```

`DATABASE_URL` is required. The local default is:

```text
postgresql://suitrade:suitrade@localhost:5432/suitrade?schema=public
```

Start PostgreSQL, generate the client, and apply migrations:

```bash
docker-compose up -d postgres
pnpm db:generate
pnpm db:deploy
```

If Docker is not available, install PostgreSQL 16, create the `suitrade` database, and set `DATABASE_URL` to that server before running `pnpm db:deploy`. The migration is not applied until that command succeeds.

Check connectivity after the API is running:

```bash
pnpm dev:api
```

`GET http://localhost:4000/api/health` returns HTTP 200 when `SELECT 1` succeeds, and HTTP 503 when the database is down.

The account tables use UUID primary keys and `timestamptz` timestamps:

| Model | Rules |
| --- | --- |
| User | Unique email. Status is `ACTIVE`, `SUSPENDED`, or `DEACTIVATED`. |
| Business | `ownerId` references the user. Registration number is unique when it is present. Verification status is an enum. |
| BusinessMember | References one business and one user. Role is `OWNER`, `ADMINISTRATOR`, `FINANCE_OFFICER`, or `BUYER`. |
| Wallet | Public `walletAddress` only. The same address cannot be stored twice on one network. No private key or seed phrase column exists. |

Invoices have create, edit, issue, cancel, and public-link flows. Payment and settlement tables are in the schema, but those product flows are not built yet.

## Authentication

Browser sessions use an HttpOnly `st_session` cookie. The cookie is `SameSite=Lax` and is marked `Secure` when `COOKIE_SECURE=true` or `NODE_ENV=production`. The value is a signed JWT. Its subject is the user id. It also carries the session id (`sid`), a token id (`jti`), and an expiration. Business roles are not stored in the token. The API loads the user and the business membership from PostgreSQL on each protected request.

Logout revokes that session row and clears the cookie. A copied cookie cannot be reused after logout, and an expired or altered token is rejected.

Cookie-authenticated changes also require the `x-csrf-token` header. Registration and login return that token and set a non-HttpOnly `st_csrf` cookie so the browser application can read it. CORS allows only `APP_URL` and requires credentials.

A non-browser client can send `Authorization: Bearer <jwt>` instead of the cookie. It still sends `x-csrf-token` from the login or registration JSON. Do not put `JWT_SECRET` or `SESSION_SECRET` in client code or logs.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `JWT_SECRET` | Signs session tokens. Required, at least 32 characters. Production startup rejects a value that still contains `replace-with`. |
| `SESSION_SECRET` | Signs the CSRF token. Same rules as `JWT_SECRET`. |
| `SESSION_TTL_HOURS` | Token and cookie lifetime. Default `12`. |
| `COOKIE_SECURE` | `true` sends the cookies only over HTTPS. |
| `AUTH_RATE_LIMIT_MAX` | Login and registration attempts allowed per IP each 15 minutes. Default `20`. |
| `APP_URL` | Browser origin allowed by CORS. |

### Endpoints

`POST /api/auth/register`

```json
{ "fullName": "Amina Nakato", "email": "amina@example.com", "password": "correct-horse-battery-1" }
```

The email is trimmed and lowercased. The password needs at least 12 characters, one letter, and one number. A duplicate email returns `409 EMAIL_IN_USE`. The stored password is a bcrypt hash. The response user has `id`, `fullName`, `email`, `status`, `platformRole`, and `createdAt`. It never includes `passwordHash`.

`POST /api/auth/login` accepts `email` and `password`. An unknown email and a wrong password both return `401 INVALID_CREDENTIALS`. A matching password on a `SUSPENDED` account returns `403 ACCOUNT_SUSPENDED`. A `DEACTIVATED` account returns `403 ACCOUNT_DISABLED`.

`POST /api/auth/logout` requires the session and `x-csrf-token`. It returns `{ "success": true, "data": { "loggedOut": true } }`.

`GET /api/auth/me` requires the session and returns the same safe user fields plus a fresh CSRF token.

### Authorization

Business access is checked against `business_members` for the business in the route. A platform administrator does not inherit membership.

| Role | Access |
| --- | --- |
| `OWNER` | Business settings, staff, invoices, payments, settlements, and reports. |
| `ADMINISTRATOR` | Staff, invoices, settings, and read access to payments, settlements, and reports. This is the administrator role. |
| `FINANCE_OFFICER` | Create, edit, issue, and cancel invoices. View payments and settlements, and export reports. No staff, settings, or payout requests. |
| `PLATFORM_ADMIN` | Platform audit log and verification review. No business permission unless that user is also a member. |

### Test authentication

PostgreSQL must be running and `DATABASE_URL` must point at it. API tests use a separate `suitrade_test` database.

```bash
docker-compose up -d postgres
pnpm --filter @suitrade/api test
pnpm --filter @suitrade/api typecheck
pnpm lint
```

## Businesses, team, and wallets

An authenticated user registers a business with `POST /api/businesses`. The request is validated with Zod. The API creates the business and an `OWNER` membership in one transaction. The creator's account becomes `ownerId`. A registration number, when provided, must be unique. `GET /api/businesses` and `GET /api/businesses/me` return only businesses where the caller is a member. `PATCH /api/businesses/:id` is limited to the owner and administrators.

Verification is a manual review. A business moves `NOT_STARTED` → `IN_PROGRESS` → `SUBMITTED` → `UNDER_REVIEW` → `APPROVED`, `REJECTED` or `REQUIRES_MORE_INFORMATION`; `APPROVED` is final. Owners and administrators fill in the onboarding wizard (`/businesses/:id/onboarding`): business details, owners and directors, and documents (PDF, JPEG or PNG up to 5 MB, file signature checked, private storage, audited downloads). Submitting requires a confirmed email address and does not verify the business. Platform administrators who are not members of the business start the review, request more information, approve, or reject with a reason. No automated KYC or sanctions screening runs, and the development mock provider is labelled simulated. Approval is not a licence or regulatory approval. See [docs/MERCHANT_ONBOARDING.md](docs/MERCHANT_ONBOARDING.md), [docs/BUSINESS_VERIFICATION.md](docs/BUSINESS_VERIFICATION.md) and [docs/MERCHANT_ACTIVATION.md](docs/MERCHANT_ACTIVATION.md).

Owners and administrators invite `ADMINISTRATOR` or `FINANCE_OFFICER` members with `POST /api/businesses/:id/invitations`. The raw token is returned once and only its hash is stored. It expires after 7 days. The invited person accepts at `POST /api/invitations/accept` or declines at `POST /api/invitations/decline`. A user cannot invite their own email, and a second active invitation for the same email is rejected. Only the current owner can transfer ownership. The business keeps an owner: the previous owner becomes an administrator. Removing or demoting the last owner is rejected.

`POST /api/businesses/:id/wallets` stores a public Sui address for `testnet` or `mainnet` after `@mysten/sui` validates the address. The same address cannot be registered twice on one network. The API never asks for a private key or seed phrase. A saved address is not proof of ownership. `POST /api/businesses/:id/wallets/:walletId/challenge` returns a message and a nonce. The nonce hash is what the database keeps. `POST /api/businesses/:id/wallets/:walletId/verify` checks the personal-message signature offline against that address. The message names the business, address, network and nonce, so a signature for one business or network cannot be reused for another. A challenge lasts 15 minutes, works once, and is replaced when a new one is issued. Tests sign real challenges with generated Ed25519 keys.

The web app has pages for registration, the business list, the profile, editing, verification, the team, invitations, and wallets. Hiding a button is not the authorization check. The API enforces membership and role on every request.

## Invoices

Owners, administrators, and finance officers create and manage invoices. Buyers and non-members cannot read or change them, even with an invoice id: the API answers `404` so the id reveals nothing.

- **Server-side totals.** The client sends quantities, unit prices, tax, and discount as decimal strings. The API converts them to integer minor units (`BIGINT`) and calculates line totals, subtotal, and total. Floating-point arithmetic is never used. Totals sent by the client are rejected. Quantities allow 6 decimals, line totals round half up to the currency's precision, and a database check enforces `total = subtotal + tax - discount`.
- **Currencies.** `UGX`, `TZS`, and `RWF` have 0 decimals. `USD`, `EUR`, `GBP`, `KES`, and `ZAR` have 2.
- **Numbers.** An invoice number is unique within its business. Two businesses may use the same number.
- **Statuses.** `DRAFT → ISSUED → EXPIRED`, and `DRAFT` or `ISSUED → CANCELLED`. Only drafts can be edited. An issued invoice becomes `EXPIRED` once its due date passes (checked when it is read). `PARTIALLY_PAID` and `PAID` are reserved for payment verification; no endpoint sets them.
- **Public links.** Issuing creates a 256-bit random token and stores only its SHA-256 hash. The raw link is returned once. "Copy public link" on the detail page creates a new link and invalidates the old one. Links expire after 90 days. The public page shows the business name and country, the buyer's name and company, dates, items, totals, terms, and notes. It shows no ids, buyer email, or buyer address, and it says online payment is not enabled. The public endpoint is rate limited per IP, sends `Cache-Control: no-store`, and the page is `noindex` with no referrer.
- **Audit log.** Create, update, issue, cancel, and link rotation are recorded with the actor.

Pages: `/invoices` (search, status filter, pagination), `/invoices/new`, `/invoices/:id` (issue, cancel, copy link), `/invoices/:id/edit` (drafts), and the public `/invoices/public/:token`.

Setup needs nothing beyond the steps in [Database](#database): `pnpm db:deploy` applies the `invoice_management` migration. Endpoints are listed in [docs/API.md](docs/API.md).

## Currencies and exchange rates

A server-side registry lists the supported currencies (UGX, USD, EUR, GBP, KES, TZS, RWF, ZAR, NGN, plus SUI as a digital asset). Invoices must use an enabled fiat currency from it. Exchange quotes record the rate, its provider and time, the fee, the total and an expiry, and cannot be edited afterwards. Amounts are integers in minor units, and rates are 18-decimal fixed point, with no floating-point maths.

Rate providers are `none` (the default; conversion is disabled), `manual` (rates entered by an administrator with a named source) and `mock` (development and tests only, labelled simulated). No external rate provider and no real payout provider is connected. See [docs/MULTI_CURRENCY.md](docs/MULTI_CURRENCY.md) and [docs/EXCHANGE_RATE_MANAGEMENT.md](docs/EXCHANGE_RATE_MANAGEMENT.md).

## Disputes and refunds

Merchants can open disputes about payments verified on chain, upload private evidence and answer reviewers' questions. Risk reviewers and platform administrators work a dispute queue with assignment, internal notes, escalation and recorded decisions.

Refunds are full or partial and kept within the refundable balance using integer base units. Each one needs approval from a business approver other than the requester, and above configurable thresholds also from a platform reviewer. A refund is a new transaction the merchant signs in their own wallet. The API completes it only after verifying that transaction on chain. Refunds never reverse the original payment or a fiat payout.

This release is testnet and simulated only; Mainnet refunds are refused. See [docs/DISPUTE_MANAGEMENT.md](docs/DISPUTE_MANAGEMENT.md), [docs/REFUND_WORKFLOW.md](docs/REFUND_WORKFLOW.md) and [docs/BLOCKCHAIN_REFUNDS.md](docs/BLOCKCHAIN_REFUNDS.md).

## Merchant API and webhooks

A versioned merchant API at `/api/v1` (OpenAPI 3.1 at `/api/v1/openapi.json`) lets a business's systems create and read invoices and payment links and read payments and settlements, with hashed, permission-scoped, revocable API keys, per-key and per-business rate limits, and idempotent writes. Signed webhooks (HMAC-SHA256 with timestamp, retries with backoff, SSRF-checked URLs) report invoice, payment-link, settlement, dispute and refund events produced by backend services. The developer portal is at `/dashboard/developers`.

This release is **sandbox only**: TEST keys work against a separate, member-less sandbox business with simulated data; LIVE keys can be created but every request with one is refused, and `LIVE_API_KEYS_ENABLED=true` is rejected at start-up. Payment links cannot be paid yet. See [docs/MERCHANT_API.md](docs/MERCHANT_API.md), [docs/API_KEY_SECURITY.md](docs/API_KEY_SECURITY.md), [docs/WEBHOOKS.md](docs/WEBHOOKS.md), [docs/WEBHOOK_SIGNATURES.md](docs/WEBHOOK_SIGNATURES.md) and [docs/DEVELOPER_SANDBOX.md](docs/DEVELOPER_SANDBOX.md); sample receivers are in `examples/webhooks/`.

## Risk monitoring

Configurable, explainable monitoring rules (velocity, unusual amounts, failed attempts, wallet and payout-destination changes, possible duplicates, unsupported assets, frequency changes, repeated amounts, settlement activity, verification, country review list, wallet risk and sanctions screening) produce risk assessments, alerts and review cases for the new `RISK_REVIEWER` role and platform administrators. Fiat payouts are held until verification, required screening and open alerts are cleared; holds never move or freeze funds. Scores are review aids, thresholds are platform defaults rather than AML standards, and no real screening or blockchain analytics provider is connected (development uses clearly labelled mocks). See [docs/RISK_MANAGEMENT.md](docs/RISK_MANAGEMENT.md), [docs/TRANSACTION_MONITORING.md](docs/TRANSACTION_MONITORING.md), [docs/SCREENING_INTEGRATION.md](docs/SCREENING_INTEGRATION.md) and [docs/RISK_REVIEW_WORKFLOW.md](docs/RISK_REVIEW_WORKFLOW.md).

## Notifications

Members get in-app and email alerts for invoices, payments, settlements, reconciliation, and security events. The bell in the header shows the unread count and recent alerts. `/notifications` lists them all with type and read filters, and `/settings/notifications` sets channels, alert types, and the time zone.

- Business code raises an event after its transaction commits. A background handler reloads the record, checks its state, and notifies members whose role can see it. A notification problem never fails or delays the business action.
- A payment notice needs backend on-chain verification. A settlement-completed notice needs the payout provider's confirmation.
- Each event has a unique key per user, so retries and repeated scheduler runs never notify anyone twice.
- Email is sent by a BullMQ worker through Redis, with exponential-backoff retries. Without a provider, email is logged with a masked recipient and recorded as `SKIPPED`, never as sent. Emails contain no amounts, addresses, or buyer details.
- Hourly and 15-minute jobs send invoice due-soon and overdue reminders and payment-request expiry warnings.
- There is no API to create a notification. Users can only read, count, and mark their own as read.

Invoice, wallet, sign-in, and team events are wired now. Payment, settlement, and reconciliation modules are not built yet; their notification handlers are ready and tested. See [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md) for events, the schedule, and configuration.

| Variable | Purpose |
| --- | --- |
| `EMAIL_PROVIDER` | `log` (default, sends nothing) or `resend`. |
| `EMAIL_FROM`, `RESEND_API_KEY` | Required for `resend`. Keep the key in `.env` only. |
| `EMAIL_MAX_ATTEMPTS`, `EMAIL_RETRY_BASE_MS` | Retry limit and backoff base. Defaults `5` and `30000`. |
| `NOTIFICATION_WORKERS` | `inline` runs workers in the API. `off` leaves them to `pnpm --filter @suitrade/api worker`. |
| `REMINDER_INVOICE_CRON`, `REMINDER_PAYMENT_INTENT_CRON` | Reminder schedules in UTC. |
| `INVOICE_DUE_SOON_DAYS`, `INVOICE_OVERDUE_LOOKBACK_DAYS`, `PAYMENT_INTENT_WARNING_MINUTES` | Reminder windows. |
| `SENSITIVE_RATE_LIMIT_MAX` | Per-user limit on actions that notify others. Default `30` per 15 minutes. |

## Run

See [docs/SETUP.md](docs/SETUP.md).

```bash
copy .env.example .env
docker-compose up -d postgres redis
pnpm install
pnpm db:generate
pnpm db:deploy
pnpm dev
```

Open http://localhost:3000 and create an account.

## Security, compliance and deployment

Sign-in has per-account lockout, password reset by single-use email link, password change, sign-out of other sessions, data export and account deactivation. Audit rows carry request id, user agent and business id and cannot be edited or deleted. The web app sends a CSP and framing protection. See [docs/SECURITY.md](docs/SECURITY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) and [docs/COMPLIANCE_READINESS.md](docs/COMPLIANCE_READINESS.md). SuiTrade Africa is not licensed or certified, and no KYC or sanctions provider is integrated.

Production images: `infrastructure/docker/api.Dockerfile` (targets `api`, `worker`, `migrate`) and `infrastructure/docker/web.Dockerfile`, all non-root. `pnpm --filter @suitrade/api readiness` prints PASS, WARNING or BLOCKED per check without printing secrets. Payments are off unless `PAYMENTS_ENABLED`, the kill switch, the asset registry and, on Mainnet, `MAINNET_PAYMENTS_ENABLED` with an approval reference all allow them; payment processing itself is not built. See [docs/PRODUCTION_DEPLOYMENT.md](docs/PRODUCTION_DEPLOYMENT.md), [docs/STAGING_DEPLOYMENT.md](docs/STAGING_DEPLOYMENT.md), [docs/MAINNET_READINESS.md](docs/MAINNET_READINESS.md), [docs/DISASTER_RECOVERY.md](docs/DISASTER_RECOVERY.md) and [docs/INCIDENT_RESPONSE.md](docs/INCIDENT_RESPONSE.md).

## Move contracts

`contracts/suitrade` holds the `registry`, `payment` and `events` modules. Payments move the coin straight from the payer to the business wallet that confirmed itself on-chain; the package holds no funds. `sui move test` runs 19 tests. `apps/api/src/lib/sui` decodes events from BCS, checks a transaction against an expected payment, and builds unsigned transactions. See [contracts/README.md](contracts/README.md).

## Further reading

- [Architecture](docs/ARCHITECTURE.md)
- [API](docs/API.md)
- [Notifications](docs/NOTIFICATIONS.md)
- [Multi-currency](docs/MULTI_CURRENCY.md), [Exchange-rate management](docs/EXCHANGE_RATE_MANAGEMENT.md)
- [Risk management](docs/RISK_MANAGEMENT.md), [Transaction monitoring](docs/TRANSACTION_MONITORING.md), [Screening integration](docs/SCREENING_INTEGRATION.md), [Risk review workflow](docs/RISK_REVIEW_WORKFLOW.md)
- [Dispute management](docs/DISPUTE_MANAGEMENT.md), [Refund workflow](docs/REFUND_WORKFLOW.md), [Blockchain refunds](docs/BLOCKCHAIN_REFUNDS.md)
- [Merchant API](docs/MERCHANT_API.md), [API key security](docs/API_KEY_SECURITY.md), [Webhooks](docs/WEBHOOKS.md), [Webhook signatures](docs/WEBHOOK_SIGNATURES.md), [Developer sandbox](docs/DEVELOPER_SANDBOX.md)
- [Security](docs/SECURITY.md)
- [Database](infrastructure/database/README.md)
- [Move contract architecture](docs/MOVE_CONTRACT_ARCHITECTURE.md), [Move security](docs/MOVE_SECURITY.md), [Move deployment](docs/MOVE_DEPLOYMENT.md)

## Phase status

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Monorepo, schema, auth, dashboard shell | In this tree |
| 2 | Businesses, team, invoices, onboarding, checkout page | Businesses, team, invoices, notifications, and merchant onboarding with manual verification review done. Checkout page not started. |
| 3 | Move contracts, wallet, payment verification | Move package built and tested (19 Move tests); API event decoding, payment check and unsigned transaction builders done. Not published to any network. Payment endpoints not started. |
| 4 | Sandbox settlement and reconciliation | Not started |
| 5 | Hardening, Testnet demonstration | Security hardening, readiness checks, production images and deployment docs done. Not deployed anywhere. Testnet publish not done. |
