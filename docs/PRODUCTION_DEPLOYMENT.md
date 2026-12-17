# Production deployment

Written for the engineers who will run SuiTrade Africa. **The platform is not production ready.** Payment processing (Steps 6 to 9) is not built, the Move package is unaudited and unpublished, document storage is a local filesystem, and no KYC or sanctions provider is integrated. This document describes how the pieces that exist are built and deployed, and what must happen first.

## Architecture

| Component | Image | Notes |
| --- | --- | --- |
| Web | `web.Dockerfile` | Next.js standalone, non-root, proxies `/api` to the API |
| API | `api.Dockerfile --target api` | Bundled with esbuild, production dependencies only, non-root, health check on `/api/health` |
| Worker | `api.Dockerfile --target worker` | Email delivery and reminder schedules (BullMQ on Redis) |
| Migrate job | `api.Dockerfile --target migrate` | `prisma migrate deploy` only |
| PostgreSQL | managed service | TLS, automated backups and point-in-time recovery |
| Redis | managed service | TLS (`rediss://`) |
| Documents | encrypted private object storage | The filesystem store is for development and staging only |

Run API instances with `NOTIFICATION_WORKERS=off` and one or more worker containers with `inline`.

## Configuration

`infrastructure/deploy/production.env.example` lists every setting. Values come from a secret manager. The API refuses to start when `APP_ENV=production` and any of these hold: `NODE_ENV` is not production, `APP_URL` is not https, cookies are not secure, the email provider is `log`, secrets are placeholders. Mainnet payment settings are checked too (see [MAINNET_READINESS.md](MAINNET_READINESS.md)).

`GET /api/platform/status` shows the environment, network, contract ids, payment availability and usable assets. It is read only; nothing the browser sends changes it.

## Client addresses and rate limits

Sign-in, registration and password reset are rate limited per client address, and the API reads that address from `X-Forwarded-For`. The browser never reaches the API directly: the web container forwards `/api/*`, and it is the only place a client address is decided.

- The web container drops every address header the client sent (`X-Forwarded-For`, `Forwarded`, `X-Real-IP` and similar) and forwards one address: the one written by the outermost trusted reverse proxy. `WEB_TRUSTED_PROXY_HOPS` is the number of reverse proxies in front of it that append to `X-Forwarded-For` or overwrite it.
- The API runs with `TRUST_PROXY=true`, which trusts exactly one hop: the web container.
- The API port must be reachable only from the web container. Anything that can call the API directly can choose its own address. The production compose file publishes it on `127.0.0.1` only.

With `WEB_TRUSTED_PROXY_HOPS=0` no address is forwarded, and every client shares one limit. That is safe but fits only local development.

## Page protection

`apps/web/src/proxy.ts` (Next.js Proxy) checks the session with `GET /api/auth/me` before any protected page renders. Signed-out visitors are redirected to `/login?next=<path>`. If the API cannot be reached, protected pages return 503 rather than rendering. The web container holds no signing secret. The API still checks the session and permissions on every data request.

## Readiness

```bash
pnpm --filter @suitrade/api readiness            # from source
node dist/readiness.js                           # inside the API image
```

Each check prints PASS, WARNING or BLOCKED; the command exits 1 when anything is BLOCKED. Secrets are reported only as present and long enough. Checks: environment, secrets, https and cookies, proxy, email provider, database, migrations, audit log trigger, Redis, document storage, Sui RPC chain id, contract objects, payment availability, kill switch, asset registry. Passing does not mean production ready.

## Release process

1. A change merges after review. CI (`.github/workflows/ci.yml`) runs lint, typecheck, all tests, both builds, `pnpm audit --prod`, Move build and tests, and builds the four images tagged with the commit SHA.
2. Someone starts **Deploy** (`.github/workflows/deploy.yml`) by hand with that SHA. It deploys to staging first. Production runs only after staging succeeded and a required reviewer approves the `production` environment in GitHub. Nothing deploys automatically. The deploy steps are placeholders until a hosting target is chosen.
3. On the host, `infrastructure/deploy/deploy.sh` runs readiness, requires `CONFIRM=<sha>` and `BACKUP_CONFIRMED=yes` in production, runs the migrate job, runs readiness again, and starts the services.

Migrations are additive and reviewed. `prisma migrate reset`, `db push` and manual drops are never run against staging or production.

The repository is not under git yet, so the workflows have not run. Initialize the repository, push it to GitHub, and configure the `staging` and `production` environments with required reviewers before relying on them.

## Payment controls

| Control | Where | Default |
| --- | --- | --- |
| `PAYMENTS_ENABLED` | environment | `false` |
| `MAINNET_PAYMENTS_ENABLED` + `MAINNET_APPROVAL_REFERENCE` | environment | `false` / empty |
| Kill switch | `POST /api/platform/payments-kill-switch` (platform administrator, audited) | released |
| On-chain pause | `registry::set_paused` with the AdminCap | not paused |
| Asset registry | `supported_assets` per network; Mainnet rows need `verified_at` and `verification_reference` | empty |
| Implementation gate | `PAYMENT_FLOW_IMPLEMENTED` in code | `false` |

All of them must allow payments for a payment to be possible. Any one of them stops payments.

## Before production

- Payments, settlement and reconciliation (Steps 6 to 9) built, tested and reviewed.
- Third-party audit of the Move package and the API payment verification path.
- Document storage moved to encrypted private object storage.
- Database roles: the API role cannot TRUNCATE or alter `audit_logs`; audit rows exported to write-once storage.
- MFA for platform administrators.
- KYC/KYB and sanctions providers chosen and integrated, as advised by counsel ([COMPLIANCE_READINESS.md](COMPLIANCE_READINESS.md)).
- SPF, DKIM and DMARC for the sending domain.
- Monitoring and alerting on API errors, worker failures, queue depth, `RecipientProposed` events and kill switch changes.
- Restore drill completed ([DISASTER_RECOVERY.md](DISASTER_RECOVERY.md)).
- On-call and incident process agreed ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md)).
