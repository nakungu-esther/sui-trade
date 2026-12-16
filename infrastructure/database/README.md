# Database

PostgreSQL 16 holds application state. Prisma 7 owns the schema in `apps/api/prisma/schema.prisma`. The connection string lives in `prisma7.config.ts` and comes from `DATABASE_URL`.

Money columns are `BIGINT` minor or token base units. Exchange rates, when a provider later supplies them, are stored as a numerator and denominator. There are no floating-point amount columns.

Account records:

- `users.email` is unique, and `users.status` is `ACTIVE`, `SUSPENDED`, or `DEACTIVATED`
- `businesses.owner_id` references `users`, and `businesses.registration_number` is unique when it is not null
- `business_members` references both a business and a user, and the role is an enum
- `wallets.wallet_address` is unique together with `network`
- wallet rows store the public address only

The initial migration adds database checks that Prisma cannot express:

- invoice and payment amounts cannot be negative
- a payment intent amount must be positive
- currency and token decimal scales stay between 0 and 18
- a settlement rate denominator must be positive
- only one primary wallet is allowed for a business on a given network

Transaction digests are unique. Invoice numbers are unique per business.

Notification records (migration `20261216090000_notifications`):

- `notifications` keeps one row per recipient per event. `(user_id, event_key)` is unique, which is what stops duplicate notifications. The migration renamed `body` to `message` and changed `ACCOUNT_CREATED` rows to `account.created`. `business_id` cascades when a business is deleted.
- `notification_preferences` has one row per user (`user_id` is unique). A missing row means every option is on and the time zone is `UTC`.
- `notification_deliveries` has one row per notification and channel (unique). It tracks status (`QUEUED`, `SENT`, `FAILED`, `SKIPPED`), attempts, the next attempt time, a worker lease, and the provider reference. The recipient address is not copied here; it is read from `users` at send time.

Verification documents (migration `20261216120000_verification_document_content`): `size_bytes` (positive), `sha256` and `uploaded_at` record that a file reached private storage.

Security (migration `20261216150000_security_hardening`):

- `login_throttles` counts failed sign-ins per SHA-256 of the email, so unknown emails lock like real ones.
- `password_reset_tokens` stores token hashes only; single use; cascades with the user.
- `users.password_changed_at` and `users.deactivated_at`.
- `audit_logs` gains `request_id`, `user_agent` and `business_id` (no foreign key, so rows outlive businesses), backfilled from existing rows. A trigger makes the table append-only: UPDATE and DELETE raise an error, except the foreign key clearing `actor_user_id`. Row triggers do not stop TRUNCATE; production database roles must.

Deployment controls (migrations `20261216170000_deployment_controls` and `20261216171000_asset_verification_check`):

- `supported_assets` gains `verified_at`, `verified_by_user_id` and `verification_reference`, with checks on network, decimals (0 to 18), and that a verified asset always has a reference.
- `platform_flags` holds the payment kill switch.

Apply migrations with:

```bash
docker-compose up -d postgres
pnpm db:deploy
```

Tests use a separate database named `suitrade_test`. The test setup creates it and refuses to truncate any other database.

In staging and production, migrations run only through the `migrate` image (`prisma migrate deploy`) from `infrastructure/deploy/deploy.sh`. Never run `migrate reset`, `db push` or manual drops there.
