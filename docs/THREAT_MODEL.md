# Threat model

Scope: the web app, API, worker, PostgreSQL, Redis, private document storage, and the `suitrade` Move package. Method: list what is worth protecting, who might attack it, where trust changes hands, then the threats per boundary with the control and what remains open. Reviewed December 2026. Revisit when payments (Steps 6 to 9) are built.

## Assets

| Asset | Why it matters |
| --- | --- |
| Customer funds in transit | A redirected or faked payment is direct financial loss |
| Business wallet mapping | Decides where buyers' money goes |
| Accounts and sessions | Access to businesses, invoices, wallets |
| Verification documents | Identity and company documents; sensitive personal data |
| Invoices and amounts | Commercial data; basis for payment amounts |
| Audit trail | Evidence for disputes, investigations and regulators |
| AdminCap / UpgradeCap | Control of the on-chain registry and package code |
| Secrets (JWT, session, email, database) | Full compromise if leaked |

## Actors

- Anonymous internet user, including bots doing credential stuffing.
- Buyer opening a public invoice link.
- Business member with a lower role trying to act above it.
- Malicious or compromised business owner.
- Platform administrator (insider risk).
- Attacker with a stolen session or a leaked reset email.
- On-chain attacker deploying look-alike packages or coins.
- Compromised dependency or CI.

## Trust boundaries

1. Browser → Next.js (same origin) → API proxy
2. API → PostgreSQL, Redis, private document storage
3. API → email provider
4. API → Sui full node (read only)
5. Payer wallet → Sui (signs `pay_invoice`)
6. Operator wallet (AdminCap) → Sui

## Threats

| Boundary | Threat (STRIDE) | Control | Open |
| --- | --- | --- | --- |
| 1 | Credential stuffing (S) | Per-IP limit, per-account lockout, generic errors | MFA; breached-password check |
| 1 | Account enumeration (I) | Same response and timing for reset; lockout for unknown emails | Registration still reveals "email in use" |
| 1 | Session theft via XSS (S, E) | HttpOnly cookies, CSP, React escaping, no `dangerouslySetInnerHTML` | `script-src 'unsafe-inline'` until nonces |
| 1 | CSRF (T) | Session-bound CSRF token on every state change, SameSite cookies | — |
| 1 | Clickjacking (T) | `frame-ancestors 'none'`, `X-Frame-Options: DENY` | — |
| 1 | Reset link leak (S) | Token in URL fragment, single use, 30 min, `no-referrer`, sessions revoked on use | Email account compromise is out of our control |
| 1 | Role escalation inside a business (E) | Role checked per request; owner protected; audit | — |
| 1 | Cross-business data access (I) | Membership-scoped queries; 404 for outsiders | — |
| 1 | Malicious upload (T, E) | Type allowlist, signature check, size limit, stored outside web root, attachment download with nosniff | Malware scanning |
| 1 | Public invoice scraping (I) | 256-bit tokens, hash stored, rate limit, `noindex`, minimal fields | — |
| 2 | Audit tampering (R) | Append-only trigger; actor/request/business ids on each row | DB roles without TRUNCATE; off-site write-once copy |
| 2 | SQL injection (T) | Prisma parameterized queries; raw SQL uses tagged templates | — |
| 2 | Secret leakage in logs (I) | No secrets logged; masked emails | Log retention policy |
| 2 | Database loss (D) | — | Backups, PITR, restore drills (Step 12) |
| 3 | Email spoofing of SuiTrade (S) | Emails never ask for passwords or keys | SPF, DKIM, DMARC on the sending domain |
| 4 | Fake payment proof (S, T) | API fetches the transaction itself by digest, requires success and checkpoint, matches package id, registry, references, recipient, coin type and amount | Not wired to endpoints until payments are built |
| 4 | Malicious or lagging RPC node (T) | Configurable trusted RPC URL | Cross-check against a second provider for large amounts |
| 5 | Look-alike event or coin (S) | Event type must come from the configured package; coin allowlist on-chain and server-side asset registry | Asset registry per network (Step 12) |
| 5 | Replay of a payment (R) | `payment_ref` single use on-chain | — |
| 5 | Wrong amount (T) | Exact amount enforced on-chain and checked off-chain | — |
| 6 | Operator redirects payouts (E) | Recipient must confirm from its own wallet; events for every change; API compares with verified wallet | Multisig for AdminCap; alerting on `RecipientProposed` |
| 6 | Malicious package upgrade (E) | — | UpgradeCap in multisig; restrictive upgrade policy; audit |
| All | Dependency compromise (T) | Lockfile, pinned versions, `pnpm audit` | CI audit gate, provenance checks |
| All | Insider admin abuse (E, R) | Admin actions audited; verification review recorded | Two-person review for high-risk actions |

## Out of scope today

Fiat payouts, payment intents, settlement and reconciliation flows do not exist, so their threats (provider callback forgery, double payout, FX manipulation) are not assessed here. They must be added when those modules are designed.
