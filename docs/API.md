# API

Responses use one of these shapes:

```json
{ "success": true, "data": {} }
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [], "requestId": "..." } }
```

Authenticated changes require the `x-csrf-token` header. Login and registration return the token and also set the `st_csrf` cookie. The session itself is the HttpOnly `st_session` cookie. Send `credentials: "include"` from the browser.

Money fields, when they appear in later routes, are decimal strings or integer base-unit strings. They are not JSON numbers.

## Available now

| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/health` | Public. `503` when Postgres is down. |
| POST | `/api/auth/register` | Public. Rate limited. |
| POST | `/api/auth/login` | Public. Rate limited. Same error for an unknown email and a wrong password. Suspended and deactivated accounts are rejected after the password matches. |
| POST | `/api/auth/logout` | Session and CSRF. Revokes the current session only. |
| GET | `/api/auth/me` | Session. Returns `id`, `fullName`, `email`, `status`, `platformRole`, `emailVerified`, and `createdAt`. |
| POST | `/api/auth/email/verify` | Public, rate limited. Body `token` (from the emailed link's fragment). Single use, 48 hours. `VERIFICATION_TOKEN_INVALID` otherwise. |
| POST | `/api/auth/email/resend` | Session and CSRF. 202. `EMAIL_ALREADY_VERIFIED`, or `RESEND_TOO_SOON` within a minute of the last link. |
| POST | `/api/auth/password-reset/request` | Public. Body `email`. Always 202 with the same body. Emails a single-use link when the account exists. |
| POST | `/api/auth/password-reset/confirm` | Public. Body `token`, `password`. Revokes every session. `RESET_TOKEN_INVALID` when used, expired or unknown. |
| POST | `/api/auth/password` | Session and CSRF. Body `currentPassword`, `newPassword`. Signs out other sessions. |
| POST | `/api/auth/sessions/revoke-others` | Session and CSRF. Returns `revoked` count. |
| GET | `/api/account/export` | Session. JSON attachment of the caller's own data. No secrets. Audited. |
| POST | `/api/account/deactivate` | Session and CSRF. Body `password`, `confirm: "DEACTIVATE"`. `TRANSFER_OWNERSHIP_FIRST` while the caller owns a business. Records are kept. |

A non-browser client may send `Authorization: Bearer <jwt>` instead of the `st_session` cookie. State-changing requests still include `x-csrf-token` from the login response. The JWT does not contain a business role.
| GET | `/api/dashboard/summary` | Session. Counts for the caller's businesses, or the whole platform for a platform administrator. |
| GET | `/api/audit-logs` | Platform administrator. Cursor pagination via `limit` and `cursor`. Entries include `businessId`, `requestId` and `userAgent`. |
| POST | `/api/businesses` | Session and CSRF. Creates a business and an owner membership. |
| GET | `/api/businesses` | Session. Businesses where the caller is a member. |
| GET | `/api/businesses/me` | Session. Same membership list. |
| GET | `/api/businesses/:id` | Session. Members only. |
| PATCH | `/api/businesses/:id` | Owner or administrator, plus CSRF. |
| GET | `/api/businesses/:id/members` | Members only. |
| PATCH | `/api/businesses/:id/members/:memberId` | Owner or administrator. Cannot demote the current owner. |
| DELETE | `/api/businesses/:id/members/:memberId` | Owner or administrator. Cannot remove the current owner. |
| POST | `/api/businesses/:id/transfer-ownership` | Current owner. |
| GET | `/api/businesses/:id/invitations` | Owner or administrator. |
| POST | `/api/businesses/:id/invitations` | Owner or administrator. Returns the token once. |
| POST | `/api/invitations/accept` | Session and CSRF. The signed-in email must match the invitation. |
| POST | `/api/invitations/decline` | Session and CSRF. |
| GET | `/api/businesses/:id/verification` | Member, or a platform administrator. Latest submission and status. |
| GET | `/api/businesses/:id/verification/documents/:documentId/content` | Owner, administrator or platform administrator. Attachment download, audited. |
| POST | `/api/businesses/:id/verification/start-review` | Platform administrator who is not a member. `SUBMITTED` → `UNDER_REVIEW`. |
| POST | `/api/businesses/:id/verification/request-information` | Platform administrator who is not a member. Body `message`. → `REQUIRES_MORE_INFORMATION`. |
| POST | `/api/businesses/:id/verification/approve` | Platform administrator who is not a member. → `APPROVED`, which is final. |
| POST | `/api/businesses/:id/verification/reject` | Platform administrator who is not a member. Body `reason` (required). → `REJECTED`. |
| GET | `/api/verifications` | Platform administrator. Submissions in `SUBMITTED` or `UNDER_REVIEW`. |
| GET | `/api/onboarding/status?businessId=` | Owner, administrator, or platform administrator. Profile, missing fields and documents, owners, provider sessions, readiness. |
| PATCH | `/api/onboarding/profile` | Owner or administrator, CSRF. Body `businessId` plus any profile fields. Only while editable. |
| POST | `/api/onboarding/documents?businessId=&category=&fileName=` | Owner or administrator, CSRF. Raw PDF, JPEG or PNG body, 5 MB, file signature checked. |
| GET | `/api/onboarding/documents?businessId=` | Owner, administrator, or platform administrator. |
| DELETE | `/api/onboarding/documents/:id?businessId=` | Owner or administrator, CSRF. Drafts only; submitted documents are kept. |
| GET/POST | `/api/onboarding/owners` | Read: as status. Write: owner or administrator, CSRF. Ownership in basis points; total at most 10000. |
| PATCH/DELETE | `/api/onboarding/owners/:id` | Owner or administrator, CSRF. Removal keeps the record and its history. |
| POST | `/api/onboarding/submit` | Owner or administrator, CSRF. Body `businessId`, `confirmAccuracy: true`. `ONBOARDING_INCOMPLETE` lists what is missing. |
| GET | `/api/onboarding/history?businessId=` | As status. Every verification status change. |
| POST | `/api/webhooks/verification` | Provider only. HMAC signature in `x-suitrade-signature`. Records evidence; never changes the verification status. |
| GET | `/api/businesses/:id/wallets` | Members only. Public addresses. |
| POST | `/api/businesses/:id/wallets` | Owner or administrator. Body is `walletAddress` and `network` (`testnet` or `mainnet`). |
| DELETE | `/api/businesses/:id/wallets/:walletId` | Owner or administrator. |
| POST | `/api/businesses/:id/wallets/:walletId/challenge` | Owner or administrator. Returns a message to sign. |
| POST | `/api/businesses/:id/wallets/:walletId/verify` | Owner or administrator. Body is `nonce` and `signature`. |
| POST | `/api/invoices` | `invoice:manage` (owner, administrator, or finance officer), plus CSRF. Creates a draft. |
| GET | `/api/invoices` | Members with `invoice:view`. Query `businessId`, `status`, `q`, `page`, `limit`. |
| GET | `/api/invoices/:id` | Members with `invoice:view`. |
| PATCH | `/api/invoices/:id` | `invoice:manage`. Drafts only. |
| POST | `/api/invoices/:id/issue` | `invoice:manage`. Rate limited. Notifies members. |
| POST | `/api/invoices/:id/cancel` | `invoice:manage`. Rate limited. Notifies members. |
| POST | `/api/invoices/:id/public-link` | `invoice:manage`. Rate limited. Returns a new token once. |
| GET | `/api/invoices/public/:token` | Public. Read-only buyer view without ids, buyer email, or address. Rate limited per IP. `404` for an unknown or replaced token, `410` for an expired one. |
| GET | `/api/notifications` | Session. The caller's notifications. Query `page`, `limit`, `type`, `category`, `read`, `businessId`. |
| GET | `/api/notifications/unread-count` | Session. |
| PATCH | `/api/notifications/:id/read` | Session and CSRF. Another user's id returns `404`. |
| PATCH | `/api/notifications/read-all` | Session and CSRF. Optional `type`, `category`, `businessId`. |
| GET | `/api/notification-preferences` | Session. |
| PATCH | `/api/notification-preferences` | Session and CSRF. Toggles and `timezone`. |

Wallet creation and verification, role changes, member removal, ownership transfer, and invoice issue, cancel, and public-link share a per-user rate limit (`SENSITIVE_RATE_LIMIT_MAX` per 15 minutes) because they notify other people. See [NOTIFICATIONS.md](NOTIFICATIONS.md).

Registration body:

```json
{ "fullName": "Amina Nakato", "email": "amina@example.com", "password": "correct-horse-battery-1" }
```

Passwords need at least 12 characters, one letter, and one number. The API stores a bcrypt hash. Unknown fields, including `platformRole`, are rejected. Email addresses are stored in lowercase.

### Currencies and exchange quotes

See [MULTI_CURRENCY.md](MULTI_CURRENCY.md) and [EXCHANGE_RATE_MANAGEMENT.md](EXCHANGE_RATE_MANAGEMENT.md).

| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/currencies` | Public. Enabled registry: code, name, symbol, decimals, type. |
| GET | `/api/currencies/all` | `PLATFORM_ADMIN`. Includes disabled currencies. |
| PATCH | `/api/currencies/:code` | `PLATFORM_ADMIN`, CSRF. `{ enabled, reason }`. Audited. |
| GET | `/api/exchange-rates` | Session. Provider status and rate history. Optional `base`, `quote`, `limit`. |
| POST | `/api/exchange-rates` | `PLATFORM_ADMIN`, CSRF. Records a manual rate with a source reference (max 7 days). Audited. |
| POST | `/api/exchange-rates/:rateId/revoke` | `PLATFORM_ADMIN`, CSRF. `{ reason }`. Audited. |
| POST | `/api/exchange-quotes` | Session, CSRF, **`Idempotency-Key` required**, 60 per 15 minutes. `{ businessId, sourceCurrency, targetCurrency, sourceAmount }` only; creates a `PREVIEW` quote. Members with `business:view`; others get `404`. |
| GET | `/api/exchange-quotes/:id` | Session. Members of the quote's business; others get `404`. |
| GET | `/api/businesses/:businessId/exchange-quotes` | `business:view`. Optional `limit` (1–100). |
| GET | `/api/businesses/:businessId/currency-summary` | `report:view`. Per-currency totals; currencies are never summed together. |

Every rate and quote carries `provider` and `simulated`. A mock rate is never a market rate.

### Risk monitoring and screening (risk reviewers and platform administrators)

Every route needs a session with platform role `RISK_REVIEWER` or `PLATFORM_ADMIN`; merchants get `403`. Writes need CSRF and are rate limited. A reviewer never sees or acts on a business they are a member of (`403 REVIEWER_CONFLICT`). See [RISK_MANAGEMENT.md](RISK_MANAGEMENT.md), [TRANSACTION_MONITORING.md](TRANSACTION_MONITORING.md), [SCREENING_INTEGRATION.md](SCREENING_INTEGRATION.md) and [RISK_REVIEW_WORKFLOW.md](RISK_REVIEW_WORKFLOW.md).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/admin/risk/summary` | Dashboard counts, provider status, policy in force. |
| GET | `/api/admin/risk/reviewers` | Eligible reviewers; optional `businessId` excludes its members. |
| GET | `/api/admin/risk/alerts` | Filters: `severity`, `status`, `reference` (payment reference), `businessId`, `from`, `to`, `limit`. |
| GET | `/api/admin/risk/alerts/:id` | Alert with its assessment and screening result. Viewing is audited. |
| GET | `/api/admin/risk/assessments` | Filters: `assessmentType`, `riskLevel`, `reference`, `businessId`, `from`, `to`, `limit`. |
| POST | `/api/admin/risk/assessments/:id/reassess` | `{ reason }`. Writes a new assessment; the old one is kept. |
| POST | `/api/admin/risk/businesses/:businessId/assess` | `{ reason }`. On-demand business assessment. |
| GET | `/api/admin/risk/cases` | Filters: `status`, `assignedToMe`, `businessId`, `from`, `to`, `limit`. |
| GET | `/api/admin/risk/cases/:id` | Case with full history. |
| POST | `/api/admin/risk/cases` | `{ alertId, notes?, assignToUserId? }` (assigning others: administrators only). |
| PATCH | `/api/admin/risk/cases/:id` | `{ status?: UNDER_REVIEW \| ESCALATED \| CLOSED, notes?, reason? }`. A status change needs a reason. |
| POST | `/api/admin/risk/cases/:id/assign` | `{ reviewerId, reason }`. |
| POST | `/api/admin/risk/cases/:id/resolve` | `{ decision: CLEARED \| FALSE_POSITIVE \| RESTRICTED \| REFERRED, reason }`. |
| GET | `/api/admin/risk/rules` | All rules. |
| POST | `/api/admin/risk/rules` | Administrators only. Configuration validated per rule type; `reason` required. |
| PATCH | `/api/admin/risk/rules/:id` | Administrators only. Versioned and audited with before/after values. |
| POST | `/api/admin/risk/rules/:id/disable` | Administrators only. `{ reason }`. Rules are never deleted. |
| GET | `/api/admin/screening/results` | Filters: `outcome`, `pendingReview`, `businessId`, `from`, `to`, `limit`. Viewing is audited. |
| POST | `/api/admin/screening/results/:id/review` | `{ decision: CONFIRMED_MATCH \| FALSE_POSITIVE, reason }`. Once per result. |
| POST | `/api/admin/screening/businesses/:businessId` | Screens the business and current beneficial owners, then assesses the business. |
| POST | `/api/admin/screening/wallets` | `{ walletAddress, network, businessId? }`. Sanctions and wallet-risk checks. |

Risk error codes: `REVIEWER_CONFLICT` (403), `INELIGIBLE_REVIEWER` (422), `ALERT_NOT_OPEN`, `CASE_NOT_OPEN`, `CASE_CHANGED`, `INVALID_CASE_TRANSITION`, `ALREADY_REVIEWED`, `RULE_CHANGED` (409), `INVALID_RULE_CONFIGURATION` (422). The settlement service refuses a held payout with `PAYOUT_HELD_FOR_REVIEW` (409) and no risk details.

### Disputes and refunds

Merchant routes need a session and the business permission shown. Someone outside the business gets `404`. Reviewer routes need `RISK_REVIEWER` or `PLATFORM_ADMIN` and refuse reviewers who belong to the business (`403 REVIEWER_CONFLICT`). Writes need CSRF and are rate limited. See [DISPUTE_MANAGEMENT.md](DISPUTE_MANAGEMENT.md), [REFUND_WORKFLOW.md](REFUND_WORKFLOW.md) and [BLOCKCHAIN_REFUNDS.md](BLOCKCHAIN_REFUNDS.md).

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/disputes` | `{ paymentId, disputeType, description }`. `dispute:manage`. Verified payments only. |
| GET | `/api/disputes` | `businessId?`, `status?`, `paymentId?`, `limit?`. `dispute:view`. |
| GET | `/api/disputes/:id` | Merchant view: merchant-visible history, evidence, payment balance, linked refunds. |
| POST | `/api/disputes/:id/evidence` | Raw PDF/JPEG/PNG body, `?fileName=`. Max 5 MB, 10 files. |
| GET | `/api/disputes/:id/evidence/:evidenceId` | Streams the file (attachment, no-store). Audited. |
| POST | `/api/disputes/:id/respond` | `{ message }`. Answers an information request. |
| GET | `/api/admin/disputes` | Filters: `status`, `disputeType`, `priority`, `assignedToMe`, `reference`, `businessId`, `from`, `to`. |
| GET | `/api/admin/disputes/report` | Aggregate counts for `from`/`to`. |
| GET | `/api/admin/disputes/:id` | Full history including internal notes. Audited. |
| POST | `/api/admin/disputes/:id/assign` | `{ reviewerId, reason? }`. Assigning others: `PLATFORM_ADMIN`. |
| POST | `/api/admin/disputes/:id/request-information` | `{ message }` → `AWAITING_INFORMATION`. |
| POST | `/api/admin/disputes/:id/notes` | `{ note }`. Internal only. |
| POST | `/api/admin/disputes/:id/escalate` | `{ reason }`. |
| POST | `/api/admin/disputes/:id/resolve` | `{ outcome: RESOLVED \| REJECTED, resolution, notes }`. Escalated: `PLATFORM_ADMIN`. |
| POST | `/api/admin/disputes/:id/close` | `{ reason? }`. Decided disputes only. |
| POST/GET | `/api/admin/disputes/:id/evidence[/:evidenceId]` | Reviewer upload and download. |
| GET | `/api/refunds/payments` | Verified payments with original, refunded, reserved and remaining amounts. `payment:view`. |
| POST | `/api/refunds` | `{ paymentId, refundType: FULL \| PARTIAL, amount?, destinationAddress?, disputeId?, reason }`. `refund:request`. Accepts `Idempotency-Key`. |
| GET | `/api/refunds` | `businessId?`, `paymentId?`, `status?`. `payment:view`. |
| GET | `/api/refunds/:id` | Detail with history, balance and the actions the viewer may take. |
| POST | `/api/refunds/:id/approve` | Business approval. `refund:approve`, never the requester. |
| POST | `/api/refunds/:id/reject` | `{ reason }`. Business approver. |
| POST | `/api/refunds/:id/cancel` | `{ reason }`. Requester or approver, until a transaction is reported. |
| POST | `/api/refunds/:id/execute` | Approved → processing; returns the signing instruction. Signs nothing. Accepts `Idempotency-Key`. |
| POST | `/api/refunds/:id/transaction` | `{ transactionDigest }`. The API verifies the transaction itself. |
| POST | `/api/refunds/:id/verify` | Re-checks a reported transaction that was not final. |
| GET | `/api/admin/refunds` | Filters: `status`, `awaitingPlatformApproval`, `reference`, `businessId`, `from`, `to`. |
| GET | `/api/admin/refunds/:id` | Reviewer detail. |
| POST | `/api/admin/refunds/:id/approve` | Platform approval. |
| POST | `/api/admin/refunds/:id/reject` | `{ reason }`. |

Error codes:

- `PAYMENT_NOT_VERIFIED` (409), `DUPLICATE_DISPUTE` (409), `DISPUTE_NOT_ACTIVE` (409), `INVALID_DISPUTE_TRANSITION` (409);
- `NOT_ASSIGNED` (403), `ESCALATED_TO_ADMIN` (403);
- `INVALID_AMOUNT` (422), `REFUND_EXCEEDS_BALANCE` (422/409), `REFUND_EXISTS` (409), `DESTINATION_IS_SOURCE` (422);
- `SELF_APPROVAL` (403), `REFUND_NOT_PENDING`, `REFUND_NOT_APPROVED`, `REFUND_NOT_CANCELLABLE`, `REFUND_CHANGED` (409);
- `SETTLEMENT_IN_PROGRESS` (409), `REFUND_PROVIDER_UNAVAILABLE` (503), `PAYMENTS_PAUSED` (503), `MAINNET_REFUNDS_DISABLED` (403);
- `INVALID_DIGEST` (422), `TRANSACTION_NOT_FOUND` (422), `DIGEST_ALREADY_USED` (409), `REFUND_VERIFICATION_UNAVAILABLE` (503).

The settlement service now also refuses with `REFUND_IN_PROGRESS`, `PAYMENT_FULLY_REFUNDED`, `REFUNDS_CHANGED` and `SETTLEMENT_AMOUNT_STALE`.

## Merchant API (v1) and developer portal

The public merchant API is mounted at `/api/v1` and authenticated with API keys only
(`Authorization: Bearer sk_test_…`); session cookies are ignored there. It is described by
`GET /api/v1/openapi.json` (OpenAPI 3.1). Full reference: [MERCHANT_API.md](MERCHANT_API.md).

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/api/v1/business/profile` | `business:read` |
| POST, GET | `/api/v1/invoices` | `invoices:write`, `invoices:read` |
| GET | `/api/v1/invoices/:id` | `invoices:read` |
| POST | `/api/v1/invoices/:id/issue` | `invoices:write` |
| POST, GET | `/api/v1/payment-links` | `payment_links:write`, `payment_links:read` |
| GET | `/api/v1/payment-links/:id` | `payment_links:read` |
| GET | `/api/v1/payments`, `/api/v1/payments/:id` | `payments:read` |
| GET | `/api/v1/settlements`, `/api/v1/settlements/:id` | `settlements:read` |

Developer portal routes (session, CSRF, `developer:manage` for owners and administrators), all under
`/api/developer/businesses/:businessId`:

- `GET /overview`, `POST /sandbox`, `GET /sandbox/invoices`, `POST /sandbox/simulate`;
- `GET|POST /api-keys`, `POST /api-keys/:keyId/revoke`, `POST /api-keys/:keyId/rotate`;
- `GET|POST /webhook-endpoints`, `PATCH /webhook-endpoints/:endpointId`, `POST /webhook-endpoints/:endpointId/rotate-secret`, `POST /webhook-endpoints/:endpointId/test`;
- `GET /webhook-deliveries`, `GET /webhook-deliveries/:deliveryId`, `POST /webhook-deliveries/:deliveryId/retry`;
- `GET /usage?hours=`.

Platform administrators: `GET /api/admin/developer/monitoring?hours=`.

Error codes: `API_KEY_MISSING`, `API_KEY_INVALID`, `API_KEY_REVOKED`, `API_KEY_EXPIRED` (401);
`LIVE_KEYS_DISABLED`, `INSUFFICIENT_PERMISSION`, `LIVE_MODE_DISABLED` (403); `TOO_MANY_KEYS`,
`API_KEY_ALREADY_REVOKED`, `API_KEY_NOT_ACTIVE`, `TOO_MANY_ENDPOINTS`, `ENDPOINT_DISABLED`,
`DELIVERY_NOT_RETRYABLE`, `SANDBOX_NOT_CREATED`, `INVOICE_NOT_ISSUED` (409); `WEBHOOK_URL_NOT_ALLOWED`,
`INVALID_EXPIRY` (422); `RATE_LIMITED` (429). See also [API_KEY_SECURITY.md](API_KEY_SECURITY.md),
[WEBHOOKS.md](WEBHOOKS.md), [WEBHOOK_SIGNATURES.md](WEBHOOK_SIGNATURES.md) and
[DEVELOPER_SANDBOX.md](DEVELOPER_SANDBOX.md).

## Planned

These routes are not mounted. They will be added with the module that can enforce them:

- Business membership changes for buyers remain invitation-based. There is no open `POST /api/businesses/:id/members` route.
- `POST /api/payment-intents`, `GET /api/payment-intents/:id`, `POST /api/payments/verify`, `GET /api/payments`, `GET /api/payments/:id`
- `POST /api/settlements/quote`, `POST /api/settlements`, `GET /api/settlements`, `GET /api/settlements/:id`
- `GET /api/reports/payments`, `GET /api/reports/invoices`, `GET /api/reports/settlements`, `GET /api/reports/reconciliation`

Payment and settlement writes will require an `Idempotency-Key`. Replaying the same key and body returns the stored response. A different body for the same key returns `409 IDEMPOTENCY_CONFLICT`.

## Security error codes

| Code | Status | Meaning |
| --- | --- | --- |
| `ACCOUNT_LOCKED` | 429 | Too many failed sign-ins for this email. Same response whether or not the account exists. |
| `RESET_TOKEN_INVALID` | 400 | Reset link used, expired or unknown. |
| `MALFORMED_REQUEST` | 400 | Body could not be parsed. |
| `PAYLOAD_TOO_LARGE` | 413 | Body over the limit (512 KB JSON, 5 MB documents). |
| `DOCUMENT_TYPE` | 415 | Upload is not PDF/JPEG/PNG or does not match the declared type and file signature. |
| `COMPLIANCE_REVIEW_REQUIRED` | 409 | A configured screening or identity provider flagged the business. |
| `VERIFICATION_LOCKED` | 409 | Onboarding data or identity fields cannot change in the current verification status. |
| `INVALID_VERIFICATION_TRANSITION` | 409 | The state machine does not allow that change. |
| `VERIFICATION_CHANGED` | 409 | Another request changed the status first. Reload. |
| `REVIEWER_CONFLICT` | 403 | A reviewer tried to decide on a business they belong to. |
| `ONBOARDING_INCOMPLETE` | 422 | Submission refused; `details.problems` lists what is missing. |
| `OWNERSHIP_EXCEEDS_TOTAL` | 422 | Declared ownership would pass 100 %. |
| `DOCUMENT_REFUSED` | 422 | The configured malware scanner flagged the file or could not scan it. |
| `WEBHOOK_REJECTED` | 401 | Webhook signature missing, wrong, stale or body malformed. |
