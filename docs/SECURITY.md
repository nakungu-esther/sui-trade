# Security

Written for engineers working on SuiTrade Africa. It describes the controls in the code today and the work still open. It is not a certification and does not claim the platform is secure enough for production payments. See [THREAT_MODEL.md](THREAT_MODEL.md) for the threats behind these controls and [COMPLIANCE_READINESS.md](COMPLIANCE_READINESS.md) for regulatory readiness.

## Assessment (December 2026)

Prioritized findings from the Step 11 review and what was done about them.

| # | Priority | Finding | Status |
| --- | --- | --- | --- |
| 1 | High | Sign-in throttled per IP only; password guessing spread across IPs was unlimited | Fixed: per-account lockout (5 failures in 15 min locks for 15 min), keyed by email hash so unknown emails behave the same |
| 2 | High | No password reset or change; a leaked password could not be rotated by the user | Fixed: reset by single-use emailed link (hash stored, 30 min, sessions revoked); change requires current password and signs out other sessions |
| 3 | High | Audit rows could be edited or deleted by anything with database access | Fixed for UPDATE/DELETE by a trigger. TRUNCATE and superusers are not blocked: restrict with database roles in production (open) |
| 4 | Medium | Audit rows lacked request id, user agent and business id | Fixed: filled automatically for every audit write |
| 5 | Medium | Web pages sent no CSP or framing protection | Fixed: CSP, `frame-ancestors 'none'`, nosniff, referrer and permissions policies, HSTS in production. `script-src` still needs `'unsafe-inline'` (open: nonces) |
| 6 | Medium | Malformed or oversized request bodies returned 500 | Fixed: 400 / 413 / 415 with stable codes |
| 7 | Medium | No way for a person to export their data or close their account | Fixed: JSON export and deactivation (records kept, see below) |
| 8 | Medium | Verification documents were metadata only, with no safe file path | Fixed: private storage, type and signature checks, owner/admin-only audited download |
| 9 | Medium | Verification approval could look like KYC/sanctions screening | Fixed: provider interfaces report `not_performed`; approvals record that in the audit row; a provider flag blocks approval |
| 10 | Medium | Dev dependency advisories (vitest/tinypool, prisma CLI's `effect`) | Open: fixes need major upgrades; see Dependencies |
| 11 | Low | Sessions are not bound to device; no session list in the UI | Open |
| 12 | Low | No MFA | Open: recommended before production, required for platform administrators |

Payment, settlement and reconciliation controls (idempotent payment intents, on-chain verification wiring, payout provider callbacks, reconciliation alerts) cannot be hardened yet because those modules (Steps 6 to 9) do not exist. The on-chain payment check itself exists and is tested (`apps/api/src/lib/sui/payment-verification.ts`).

## Controls

### Accounts and sessions

- Passwords: bcrypt; 12 to 128 characters with a letter and a number; never logged or returned.
- Sign-in: per-IP limit (`AUTH_RATE_LIMIT_MAX` per 15 min) and per-account lockout (`LOGIN_MAX_FAILURES`, `LOGIN_FAILURE_WINDOW_MINUTES`, `LOGIN_LOCK_MINUTES`). The lockout response is the same for real and unknown emails.
- Password reset: `POST /api/auth/password-reset/request` always answers 202 with the same body and does the work after responding, so neither content nor timing reveals whether an account exists. The token is 32 random bytes, sent in the URL fragment (not sent to servers or in Referer), stored as SHA-256, valid `PASSWORD_RESET_TTL_MINUTES` (30), single use, claimed atomically. One email per account per minute. A reset revokes every session and sends a `security.password_changed` notification.
- Password change: `POST /api/auth/password` needs the current password and CSRF; other sessions are revoked.
- `POST /api/auth/sessions/revoke-others` signs out everywhere else.
- Sessions are server-side rows (revocable), JWT in an HttpOnly cookie, CSRF token bound to the session for every state change.
- Deactivated and suspended accounts cannot sign in or use existing sessions.

### Authorization

- Business access is checked per request from membership and role; platform administrators do not inherit membership.
- Hiding a button is never the check.
- Sensitive actions (wallet changes, role changes, invoice issue/cancel, document upload, data export) have a per-user rate limit.

### Data handling

- Verification documents: PDF/JPEG/PNG up to 5 MB, file signature must match the declared type, stored outside the web root under an opaque key that the API never returns, downloaded only by the business owner or a platform administrator as an attachment with `nosniff`, every read audited.
- Wallets: public addresses only. No private keys or seed phrases are requested or stored. Ownership is proven by a signed, single-use, 15-minute challenge.
- Logs: request logs carry method, path, status, duration and request id. Passwords, tokens, cookies and secrets are not logged. Email addresses in delivery logs are masked.

### Audit trail

- Every security-relevant action writes an `audit_logs` row with actor, action, entity, IP, user agent, request id and business id.
- The table is append-only at the database level: UPDATE and DELETE raise an error. The only permitted change is the foreign key clearing `actor_user_id` when a user row is deleted.
- Production must also: run the API as a role without TRUNCATE or DDL rights on `audit_logs`, and ship audit rows to separate write-once storage.

### HTTP

- API: Helmet defaults (CSP `default-src 'self'`, HSTS, nosniff, frame protection), `x-powered-by` off, `Cache-Control: no-store`, JSON body limit 512 KB, strict CORS to `APP_URL`, request ids validated.
- Web: CSP, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy, COOP, HSTS in production. Reset and public invoice pages are `noindex` and `no-referrer`.

### Privacy

- `GET /api/account/export`: the signed-in person's profile, memberships, sessions, notifications, preferences and activity as JSON. No secrets. Audited and rate limited.
- `POST /api/account/deactivate`: needs the password and the word DEACTIVATE; refused while the person owns a business. It revokes access and keeps records. Business records, invoices and audit rows are not deleted, because the business and the law may require them. Erasure requests need a reviewed process; none is automated.

## Dependencies

`pnpm audit` on 2026-12-16 reported six advisories, all in development tooling:

| Package | Severity | Via | Fix | Decision |
| --- | --- | --- | --- | --- |
| tinypool | critical (2) | vitest 3 | vitest 4 | Dev-only test runner, not in production images. Upgrade vitest to 4.x after checking test compatibility. |
| vitest, @vitest/mocker | moderate (3) | direct dev dependency | vitest ≥ 4.1.12 | Same as above. |
| effect | high | prisma CLI 7.10.1 → @prisma/config | prisma release that pins effect ≥ 3.22.1 | CLI only (migrations). Not loaded by the running API. Update when Prisma ships a fix. |

No advisories were reported for runtime dependencies. Re-run `pnpm audit` in CI and before each release.

## Secrets

- Secrets come from the environment. `.env` files are git-ignored. `.env.example` holds placeholders only, and production startup rejects placeholder secrets.
- Email provider credentials (`RESEND_API_KEY`) are environment-only.
- The Sui publish script uses the local CLI keystore and never reads or prints keys. AdminCap and UpgradeCap must move to a multisig before Mainnet.

## Reporting

Until a public security contact exists, report issues privately to the maintainers. Do not open public issues for vulnerabilities.
