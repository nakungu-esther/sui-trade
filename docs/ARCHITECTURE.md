# SuiTrade Africa architecture

SuiTrade Africa is a monorepo for cross-border business payments. Uganda is the first market. The product records invoices, verifies stablecoin payments on Sui, and tracks local-currency payout status from a licensed partner. Phase 1 delivers the running application shell, authentication, and the financial schema. It does not verify chain transactions or pay out fiat.

## Layout

```text
apps/web          Next.js account UI
apps/api          Express API and Prisma schema
packages/shared   Money, roles, permissions, status transitions
packages/validation
packages/types
contracts/        Sui Move, added when it can be compiled
infrastructure/   Docker and database notes
docs/
```

The web app calls `/api/*` on its own origin. A route handler proxies those requests to the API, so the session cookie stays first-party. The API is the authority for every protected action. Hiding a link in the browser is not access control.

## Phase 1 boundaries

Working now:

- Registration, login, logout, and the current-user endpoint.
- HttpOnly session cookie, server-side revocation, and a CSRF token for cookie-authenticated changes.
- Platform role `USER` or `PLATFORM_ADMIN`.
- Business permissions for owner, administrator, finance officer, and buyer. The middleware is tested. Business registration screens are not built yet.
- Dashboard counts read from PostgreSQL. A new account returns zeros.
- Audit log reads for platform administrators.
- Idempotency reservations for later payment routes.
- Normalized schema for invoices, payments, chain records, and settlements.

Not built yet, and not simulated as if they were:

- Business profiles, invoices, and buyer checkout.
- Sui wallet connection and transaction verification.
- Move contracts.
- A fiat provider. The schema can store a rational exchange rate and a `simulated` flag. No quote is invented in this phase.

## Money

Amounts are integers. Invoice totals are minor units of the invoice currency. Token amounts are base units of that token. Exchange rates, when a provider supplies them, are a numerator and denominator. JavaScript `number` is not used for money. `packages/shared` parses and formats decimal strings with `bigint`.

## Payment truth

A later verification service must check all of the following before a payment becomes `CONFIRMED`:

- the transaction executed successfully
- the recipient matches the payment intent snapshot
- the token type and network match
- the base-unit amount matches
- the digest has not been used

`CONFIRMED` does not mean a local-currency payout is complete. Settlement reaches `COMPLETED` only from `PROCESSING`, and only after the provider says so.

Status graphs live in `packages/shared/src/transitions.ts`. Callers cannot jump to an arbitrary status.

## Roles

Business permissions are enforced in `requireBusinessPermission`. A platform administrator is not a member of every business and cannot manage staff unless they have that membership. Platform monitoring, such as the audit log, checks `PLATFORM_ADMIN` separately.

## Sessions

New passwords are hashed with bcrypt. The session cookie holds a signed JWT whose claims are the user id, session id, and token id. Roles are loaded from the database, not from the token. The database stores a hash of the token id and a revocation time. Logout sets that time. The CSRF token is an HMAC of the session id and is required on authenticated changes, including requests that also send a bearer token.

The API never stores wallet seed phrases or private keys. Wallet rows, when they exist, store public addresses only.

## Dependencies chosen for this phase

- Node.js 22 or newer, pnpm workspaces, TypeScript 5.9
- Next.js 16, React 19, Tailwind CSS 4
- Express 5, Zod 4, Prisma ORM 7.10 with the PostgreSQL driver adapter
- PostgreSQL 16 and Redis 7 via Docker Compose
- Vitest and Supertest

Prisma 8 is still a release candidate, so the API stays on the 7.10 line. Sui integration will use `@mysten/sui` 3.x (`SuiGrpcClient`) when Phase 3 starts. The older JSON-RPC `getTransactionBlock` client is not the API this project will call.

## Risks

- Docker Desktop must be running before migrations and API tests. The test suite uses a separate database named `suitrade_test` and refuses to truncate anything else.
- Rate limits are in memory. More than one API instance would need a shared Redis store before those limits are meaningful.
- The browser proxy must keep forwarding `Set-Cookie`. A cross-origin cookie setup is intentionally avoided on local HTTP.
- Fiat payout, custody, and foreign-exchange remain partner problems. The sandbox adapter in a later phase has to label itself as simulated.
- Move contracts and the Sui RPC must be compiled and read against the installed SDK, not copied from older examples.
