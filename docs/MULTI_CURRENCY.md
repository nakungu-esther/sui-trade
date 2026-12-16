# Multi-currency support

This page covers the currency registry, how amounts are stored and converted, exchange quotes, and how currencies appear on invoices, settlements and reports. Exchange-rate providers and rate administration are in [EXCHANGE_RATE_MANAGEMENT.md](EXCHANGE_RATE_MANAGEMENT.md).

Everything here runs on Testnet or in development. No real fiat conversion or payout happens, and mock rates are not market rates.

## Currency registry

The `currencies` table is the only list of supported currencies. The `20261218090000_multi_currency` migration seeds it. The API reads it through `apps/api/src/lib/currencies.ts` (`listCurrencies`, `requireCurrency`), and the web app loads it from `GET /api/currencies`. No other code keeps a hardcoded currency list.

| Code | Name | Symbol | Decimals | Type |
| --- | --- | --- | --- | --- |
| UGX | Ugandan shilling | USh | 0 | FIAT |
| USD | US dollar | $ | 2 | FIAT |
| EUR | Euro | € | 2 | FIAT |
| GBP | Pound sterling | £ | 2 | FIAT |
| KES | Kenyan shilling | KSh | 2 | FIAT |
| TZS | Tanzanian shilling | TSh | 0 | FIAT |
| RWF | Rwandan franc | FRw | 0 | FIAT |
| ZAR | South African rand | R | 2 | FIAT |
| NGN | Nigerian naira | ₦ | 2 | FIAT |
| SUI | Sui | SUI | 9 | DIGITAL |

All are enabled. GBP and ZAR were already supported for invoices, so they stay enabled.

**TZS uses 0 decimals.** ISO 4217 gives TZS two minor units, but shilling cents are not used in practice and invoices already stored TZS as whole shillings. Changing the decimals of a currency that has stored amounts would change the meaning of those amounts, so the registry does not allow it. To move TZS to 2 decimals, write a data migration that rescales every stored TZS amount.

Each row has a code, name, symbol, decimals, type (FIAT or DIGITAL) and an enabled flag. Platform administrators can enable or disable a currency with `PATCH /api/currencies/:code`. A reason is required and the change is audited (`currency.enabled` or `currency.disabled`). Currencies are never deleted.

Disabling a currency:

- blocks new invoices and new quotes in that currency (`422 UNSUPPORTED_CURRENCY`);
- leaves existing invoices in that currency unchanged, and they can still be edited as drafts in it.

Stablecoins such as USDC or USDT are not in the registry as currencies. On-chain assets are in `supported_assets`, and each asset links to the registry through `currency_code`. A token's symbol does not establish its identity, and SuiTrade does not assume any token is worth exactly one unit of USD, UGX or any other currency. See [Assets and stablecoins](#assets-and-stablecoins).

## Amounts and arithmetic

- Amounts are stored as integers in minor units (`BIGINT`), using the registry's decimals. For example, `USD 12.34` is stored as `1234` and `UGX 5000` as `5000`.
- Rates are stored as `NUMERIC(38,18)`. In code they are `bigint` values scaled by 10^18 (`parseRate` and `formatRate` in `packages/shared/src/exchange.ts`).
- Conversion uses `convertMinor`, which works only on integers. JavaScript floating-point numbers are never used for money.
- `parseRate` rejects zero, negative values, exponents and more than 18 decimal places. The database also requires `rate > 0`.
- Rounding is explicit and depends on who bears it:

| Purpose | Converted amount | Fee | Total |
| --- | --- | --- | --- |
| `PREVIEW`, `PAYMENT` | rounded up | rounded up | converted + fee |
| `PAYOUT` | rounded down | rounded up | converted − fee |

A payer is never asked for less than the converted amount, and a payout never promises more. A database check enforces each total rule for its purpose.

## Exchange quotes

A quote fixes a conversion for a short time. Each row in `exchange_quotes` records:

- source currency and amount; target currency and the converted amount;
- the rate used, the `exchange_rates` row it came from, the rate's provider and when it took effect;
- fee basis points, the fee amount and the total;
- purpose: `PREVIEW`, `PAYMENT` or `PAYOUT`, plus an optional invoice link;
- an expiry time;
- status: `ACTIVE`, `USED` or `CANCELLED`. `EXPIRED` is not stored; it is worked out from `expires_at` when a quote is displayed.

### Lifecycle

1. **Create.** The server takes the current rate from the configured provider and records it in `exchange_rates`. It then calculates every amount and stores the quote. The client sends only the business, the two currencies and the source amount: the request schema is strict, so a rate, total or expiry sent by the client is rejected.
2. **Expire.** `expires_at` is `now + EXCHANGE_QUOTE_TTL_SECONDS` (default 300) or the rate's own expiry, whichever comes first. A rate needs at least 30 seconds of validity left before it can be quoted.
3. **Use.** A payment or payout flow calls `useQuote(tx, id, expectation)` inside its own transaction. It checks that:
   - the quote belongs to the expected business and purpose;
   - the currencies and source amount match what the server expects;
   - the quote is `ACTIVE` and not expired;
   - the rate it used has not been revoked.

   If every check passes, the quote moves to `USED` with a conditional update, so it can be used only once. Any mismatch returns `422 QUOTE_UNUSABLE`, and a quote from another business returns `404`.
4. **Immutable.** A database trigger (`exchange_quotes_guard`) blocks deletes and any change to amounts, rates, currencies or expiry. The only allowed change is from `ACTIVE` to `USED` or `CANCELLED`.

`POST /api/exchange-quotes` creates `PREVIEW` quotes only. It requires an `Idempotency-Key` header (`400 IDEMPOTENCY_KEY_REQUIRED` without one), and repeating the same key returns the same quote. Payment and payout quotes are created by the server flows that use them.

Every quote creation is audited (`exchange_quote.created`).

## Invoices

- The invoice currency must be an enabled FIAT currency in the registry. Validation checks only the format (`/^[A-Z]{3}$/`); the API checks the registry (`requireCurrency`).
- The totals calculation (`quoteInvoice` in `packages/shared`) takes the currency's decimals from the registry.
- An invoice's currency never changes on its own. Updating a draft keeps its stored currency unless the merchant changes it. A draft in a currency that was later disabled can still be saved in that currency.
- Invoice totals are always in the invoice currency. Converted amounts are never written onto an invoice.

## Checkout conversion (not built yet)

The checkout page and payment intents are not built yet; they are planned for the payments core and Step 15. When they are built:

- a payment intent in a token different from the invoice currency will need a `PAYMENT` quote, re-checked with `useQuote` when the intent is created;
- if no rate provider is configured, or no valid rate exists for the pair, that payment option will be disabled and the reason shown, with no one-to-one fallback;
- the checkout page will show the rate, its source and time, the fee, the total and a countdown to expiry.

Today the business **Currencies** page shows the same details for preview quotes.

## Settlements

The settlements table gained these columns:

- `invoice_currency` and `invoice_amount_minor`: the invoice side of the payment;
- `exchange_quote_id`: the `PAYOUT` quote, one per settlement;
- `net_payout_minor`: the payout amount after the provider fee.

The existing columns `payout_currency`, `rate_numerator`/`rate_denominator`, `estimated_payout_minor`, `expected_payout_minor` and `provider_fee_minor` are now filled in. `rate_numerator`/`rate_denominator` hold the applied rate as a reduced fraction; if it does not fit in 64 bits it is left empty, and the exact rate stays on the quote.

`apps/api/src/modules/settlements/settlement.service.ts` records a settlement:

| Function | What it does |
| --- | --- |
| `requestSettlement` | Requires a confirmed payment and a priced asset. Creates a `PAYOUT` quote, uses it, applies the payout provider's fee and records the settlement as `QUOTED`. |
| `submitSettlement` | Moves a settlement from `QUOTED` to `PROCESSING` with a provider reference. |
| `recordPayoutResult` | Records `COMPLETED` or `FAILED`, only from `PROCESSING` and only with a matching provider reference. |

Blockchain confirmation and fiat settlement are tracked separately. A confirmed on-chain payment never marks a payout complete.

**No settlement endpoints are mounted, and no real payout provider exists.** `PAYOUT_PROVIDER=mock` is accepted only in development and tests, and every mock payout is labelled simulated. `settlements.invoice_amount_minor` stays empty until payment intents record their quotes.

## Reports

`GET /api/businesses/:businessId/currency-summary` (permission `report:view`) groups:

- invoices by currency and status;
- confirmed payments by asset and network;
- settlements by payout currency and status (net payout where recorded);
- quotes by status.

**Amounts in different currencies are never added together.** No converted grand total is calculated, because combining currencies would need a recorded, valid rate for every amount and a clear disclosure of it.

## Assets and stablecoins

- Coin types are kept in `supported_assets` and are never accepted from the client.
- A `supported_assets.currency_code` value means only that the asset is priced against that currency for quoting. It does not mean the token's issuer guarantees a one-to-one value.
- If an asset has no price against the payout currency, `requestSettlement` refuses with `ASSET_NOT_PRICED`.

## Web pages

| Page | Shows |
| --- | --- |
| Invoice form | Currency picker from the registry, with totals in that currency's precision. |
| `/businesses/:id/currencies` | Quote preview, with the rate, source, fee, total, expiry countdown and a simulated label. Totals per currency. Recent quotes with status and expiry. |
| `/exchange-rates` | Rate history with provider status, source, effective and expiry times, revocations and simulated labels. |

If no provider is configured, the quote button is disabled and the page explains why.

## Limitations

- No external exchange-rate provider is connected. The only sources are rates entered by administrators and the development mock.
- Checkout conversion and payment-intent quotes are not built.
- No settlement API, and no real payouts.
- The Neon database has not had this migration applied; it has been applied only to the local development database.
- TZS uses 0 decimals (see above).
