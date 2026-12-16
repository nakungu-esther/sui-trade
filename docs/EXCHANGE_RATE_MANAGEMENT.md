# Exchange-rate management

This page covers where exchange rates come from, how they are recorded and checked, and how administrators manage them. For currencies, quotes and amounts, see [MULTI_CURRENCY.md](MULTI_CURRENCY.md).

## Provider architecture

The provider code is in `apps/api/src/lib/exchange-rates/provider.ts`. Each provider implements:

```ts
interface ExchangeRateProvider {
  readonly name: string;
  readonly simulated: boolean;
  getRate(base: string, quote: string): Promise<ProviderRate | null>;
  getRates(base: string, quotes: string[]): Promise<ProviderRate[]>;
  getProviderStatus(): Promise<{ available: boolean; detail: string }>;
}
```

Application code never calls a provider directly. It goes through `currentRate` in `apps/api/src/modules/exchange/rate.service.ts`, which:

1. returns `422 RATE_UNAVAILABLE` when no provider is configured;
2. rejects the provider's answer if:
   - the pair is wrong;
   - the rate is not a positive decimal, or is zero, negative or malformed;
   - the rate is not yet effective, has already expired, or has less than 30 seconds of validity left;

   in every case it returns `RATE_UNAVAILABLE`. A stale rate is never substituted, and there is no one-to-one fallback;
3. records the rate in `exchange_rates`, with the provider, source reference, effective time and expiry. An identical valid row is reused instead of written twice.

Every quote points to the `exchange_rates` row it used, so the provider and time of every quoted rate are recorded.

## Configuration

| Variable | Values | Default | Notes |
| --- | --- | --- | --- |
| `EXCHANGE_RATE_PROVIDER` | `none`, `manual`, `mock` | `none` | `mock` is refused at startup unless `APP_ENV=development` and `NODE_ENV` is not `production`. |
| `EXCHANGE_QUOTE_TTL_SECONDS` | 60–3600 | 300 | Upper limit on quote life. The rate's own expiry can make it shorter. |
| `EXCHANGE_QUOTE_FEE_BPS` | 0–1000 | 0 | Platform conversion fee in basis points, rounded up. |
| `PAYOUT_PROVIDER` | `none`, `mock` | `none` | Used only by the settlement service. `mock` is limited to development, like the rate provider. |

None of these are secrets. No external provider is integrated, so there are no provider credentials. A future provider must read its credentials from environment variables, must never log them, and must be documented here before it is enabled.

## Providers

### `none` (default)

Conversion is unavailable:

- quote creation returns `RATE_UNAVAILABLE`;
- the web app disables the quote button and explains why;
- payment options that need a conversion must stay disabled.

### `manual`

Platform administrators record rates from a named source, such as a bank's published rate sheet.

- `POST /api/exchange-rates` (session, CSRF, `PLATFORM_ADMIN`) takes:
  - `baseCurrency` and `quoteCurrency`;
  - `rate`, as a decimal string;
  - `sourceReference`, which is required: say where the rate came from;
  - an optional `effectiveAt`, and `expiresAt`.

  A rate can be valid for at most 7 days. The request is audited as `exchange_rate.recorded`.
- `POST /api/exchange-rates/:rateId/revoke` takes a `reason`. It is audited as `exchange_rate.revoked`. A revoked rate cannot be reinstated, and quotes based on it can no longer be used.
- The provider uses only the **latest effective** manual row for a pair. If that row is revoked or expired, the pair has no rate. It never falls back to an older row.

### `mock` (development and tests only)

- Fixed rates against USD: 1 USD = 3700 UGX, 0.9 EUR, 0.8 GBP, 130 KES, 2600 TZS, 1400 RWF, 18 ZAR, 1500 NGN, 0.5 SUI. Cross rates are calculated with integer arithmetic.
- Each rate is valid for 15 minutes.
- Every mock rate is `simulated: true`, with the source reference "MOCK RATE - development and tests only, not a market rate". The API returns the `simulated` flag on every rate and quote, and the web app shows "Simulated rate, not a market rate".
- **These numbers are illustrations, not market prices.**

## Rate records

`exchange_rates` rows are append-only. The `exchange_rates_guard` trigger:

- blocks `DELETE`;
- blocks changes to the pair, rate, provider, source and times;
- allows only `ACTIVE` → `REVOKED`, which requires a reason, a time and the revoking user;
- blocks un-revoking.

A table check also requires `rate > 0` and `expires_at > effective_at`.

`GET /api/exchange-rates` (any signed-in user) returns the provider status and the rate history. It takes optional `base`, `quote` and `limit` (1–100) filters. `EXPIRED` is worked out from `expires_at` when the rate is displayed.

## Errors

| Code | Status | Meaning |
| --- | --- | --- |
| `RATE_UNAVAILABLE` | 422 | No provider is configured, or no valid, current rate exists for the pair. |
| `UNSUPPORTED_CURRENCY` | 422 | The currency is not in the registry, is disabled, or is the wrong type for this use. |
| `SAME_CURRENCY` | 422 | Source and target currencies are the same. |
| `INVALID_AMOUNT` | 422 | The amount is not positive or has too many decimals. |
| `QUOTE_UNUSABLE` | 422 | The quote has expired, was already used, does not match what the server expected, or its rate was revoked. |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | Quote creation needs an `Idempotency-Key` header. |

## Testing quotes safely

1. Use the local Docker database, not the hosted one: `DATABASE_URL=postgresql://suitrade:suitrade@localhost:5432/suitrade?schema=public`.
2. Set `APP_ENV=development`, `EXCHANGE_RATE_PROVIDER=mock` and optionally `EXCHANGE_QUOTE_FEE_BPS=50`, then start the API and web app.
3. Open a business, then **Currencies**. Request a USD → UGX quote. Check that the rate is labelled simulated, the total is rounded up, and the countdown runs out.
4. Open **Exchange rates** to see the recorded rate.
5. Automated tests: `pnpm --filter @suitrade/api test -- src/modules/exchange`. Tests use the `suitrade_test` database with the mock providers.
6. To try manual rates, set `EXCHANGE_RATE_PROVIDER=manual`. Then record a rate as a platform administrator, quote with it, revoke it, and check that new quotes fail with `RATE_UNAVAILABLE`.

Never set `mock` in staging or production; the API refuses to start if you do. Never enter a rate copied from an unknown source into a production database.
