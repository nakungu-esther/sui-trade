# API key security

## Format and storage

```
sk_test_Ab12Cd34Ef56_<43 base64url characters>
└──── prefix (20) ─────┘└──── 256-bit secret ────┘
```

* The prefix (`sk_test_` or `sk_live_` plus 12 random letters and digits, drawn without modulo bias)
  is public: it is stored as is, shown in the portal and in usage records, and used to look the key
  up.
* The secret is 32 bytes from `crypto.randomBytes`.
* The database stores only `SHA-256(full key)` as 64 hex characters (`api_keys.hashed_secret`). A slow
  password hash adds nothing here: the secret is random, so it cannot be guessed from its hash.
  Comparison uses `timingSafeEqual`.
* The full key is returned once, by create or rotate, with `Cache-Control: no-store`. It is not in
  list responses, audit logs, usage records or application logs. The request logger records paths
  only and the pino logger redacts the `Authorization` header.

## Lifecycle

| Action | Who | Effect |
| --- | --- | --- |
| Create | Owner or administrator (`developer:manage`) | TEST keys go to the sandbox business (created on first use); LIVE keys to the real business. At most 20 active keys per environment. Optional expiry of 1–730 days. |
| Revoke | Same | Immediate: the next request with the key gets `401 API_KEY_REVOKED`. Permanent: a database trigger refuses to clear `revoked_at`. A reason is required. |
| Rotate | Same | Issues a new key with the same name, environment, permissions and expiry, and retires the old one: revoked at once (overlap 0) or expiring after up to 24 hours (overlap minutes). |
| Expire | Automatic | After `expires_at`, requests get `401 API_KEY_EXPIRED`. |

Create, revoke and rotate are written to the audit log (`api_key.create`, `api_key.revoke`,
`api_key.rotate`) with the key prefix, environment and actor, never the secret. `last_used_at` is
updated at most once a minute per key.

## Enforcement on every request

`authenticateApiKey` runs on each `/api/v1` route, then the per-key and per-business rate limits,
then `requireApiPermission`:

1. read `Authorization: Bearer …` only (cookies are never accepted);
2. parse the format; look up the prefix; compare the hash in constant time;
3. refuse revoked or expired keys;
4. refuse LIVE keys while live keys are disabled (always, in this release);
5. check the endpoint's permission against the key's list.

Permissions: `business:read`, `invoices:read`, `invoices:write`, `payment_links:read`,
`payment_links:write`, `payments:read`, `settlements:read`. A database CHECK limits stored
permissions to this list.

## Test and live isolation

* TEST keys belong to the sandbox business, LIVE keys to the real one. The `api_keys_guard` trigger
  refuses any other combination and a prefix that does not match the environment, so the rule holds
  even if application code is wrong.
* A key's business, prefix, hash, environment and creation time cannot be changed (trigger).
* The sandbox business has no members, is never verified (trigger), and cannot become a real business.

## Live keys

`LIVE_API_KEYS_ENABLED` defaults to `false` and `true` is refused at start-up in this release. LIVE
keys can be created so the flow can be reviewed, but every request returns `403 LIVE_KEYS_DISABLED`,
and LIVE webhook endpoints cannot be registered. Enabling live access needs a later, reviewed change.

## Guidance for merchants

* Keep keys on servers, in a secret manager. Never in browsers, mobile apps, repositories or tickets.
* Give each system its own key with the fewest permissions it needs.
* Set an expiry and rotate regularly; use the overlap to switch without downtime.
* Revoke immediately if a key may have leaked, then check the usage tab for requests you do not
  recognise.

## Monitoring

Platform administrators see, at `/dashboard/developers/monitoring`: request volume, errors,
rate-limit refusals, rejected authentication, key creations and revocations, active keys by
environment, and signals such as a revoked key still in use, LIVE key attempts and bursts of invalid
keys. These are signals for review, not findings. Merchants see only their own usage.
