# Setup

Requirements: Node.js 22 or newer, pnpm 10, and Docker Desktop.

## Run locally

From the repository root:

```bash
copy .env.example .env
```

Replace `JWT_SECRET` and `SESSION_SECRET` with long random values:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Start PostgreSQL and Redis:

```bash
docker-compose up -d postgres redis
```

If `docker compose` is available on your machine, that command is equivalent.

Install, generate the Prisma client, and apply migrations:

```bash
pnpm install
pnpm db:generate
pnpm db:deploy
```

Start the API and the web app:

```bash
pnpm dev
```

- Web: http://localhost:3000
- API health: http://localhost:4000/api/health

A healthy response has `"database": "up"`. If PostgreSQL is stopped, the same URL returns HTTP 503 and the migration must not be treated as applied. Start the database with `docker-compose up -d postgres`, confirm `DATABASE_URL` in `.env`, then run `pnpm db:deploy` again.

The web app proxies `/api` to `API_URL`. Sign-up and sign-in use that proxy, so the session cookie is set on port 3000.

Create a platform administrator only when you intend to review audit logs:

```bash
# set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD in .env first
pnpm admin:create
```

There is no default administrator password.

## Tests and checks

```bash
pnpm --filter @suitrade/shared test
pnpm --filter @suitrade/validation test
pnpm --filter @suitrade/api test
pnpm typecheck
pnpm lint
```

API tests create `suitrade_test` on the local Postgres server and migrate it. They do not use the development database. The BullMQ retry test also uses Redis on `localhost:6379` with a throwaway key prefix, and is skipped when Redis is not running.

## Notification worker

With `NOTIFICATION_WORKERS=inline` (the default) the API process sends email and runs reminder jobs. To run them separately, set `NOTIFICATION_WORKERS=off` for the API and start:

```bash
pnpm --filter @suitrade/api worker
```

With `EMAIL_PROVIDER=log` nothing is emailed. Deliveries are logged and marked `SKIPPED`. See [NOTIFICATIONS.md](NOTIFICATIONS.md).

## Full Docker stack

After `.env` exists and the lockfile is present:

```bash
docker-compose up --build
```

Inside Compose, the API reaches Postgres at `postgres:5432`. The browser still uses http://localhost:3000. `COOKIE_SECURE` stays false until the site is served over HTTPS.

## What this phase does not start

Sui contracts are not deployed. `SUI_PACKAGE_ID` can stay empty. `PAYMENT_PROVIDER=sandbox` is a label for the later adapter. No provider is called.
