# Screening and wallet risk integration

This page describes the boundary for sanctions and watchlist screening and for blockchain wallet risk: the interfaces, how results are stored, how they are reviewed, and how a real provider would be added.

**No real screening or analytics provider is connected.** SuiTrade does not keep, scrape or build a sanctions list. The only implementations are:

- the "not configured" defaults, which report that the check was not performed;
- simulated mocks for development and automated tests.

## ScreeningProvider

The interface is in `apps/api/src/lib/compliance/providers.ts`. It extends the provider used since Step 11, so there is one screening abstraction:

```ts
interface ScreeningProvider {
  readonly name: string;
  readonly simulated: boolean;
  screenBusiness(subject: { businessId; name; country; registrationNumber }): Promise<ComplianceCheckOutcome>;
  screenBeneficialOwner(subject: { ownerId; fullName; country }): Promise<ComplianceCheckOutcome>;
  screenWallet(subject: { address; network }): Promise<ComplianceCheckOutcome>;
  getScreeningStatus(): Promise<{ available: boolean; detail: string }>;
}
```

`ComplianceCheckOutcome` is one of four results. The provider reference and check time are preserved.

| Result | Meaning |
| --- | --- |
| `clear` | The provider found nothing that needs review. |
| `review_required` | A potential match, with the provider's reasons and the matches as the provider described them. |
| `inconclusive` | The provider answered but could not decide. |
| `not_performed` | The check did not run. |

**A provider can only report a potential match. Only a reviewer can confirm one.** Business verification approval uses the same provider: a potential match or an inconclusive answer blocks approval with `COMPLIANCE_REVIEW_REQUIRED`. When the screening provider is simulated, the approval's audit row records that.

## WalletRiskProvider

The interface is in `apps/api/src/lib/risk/wallet-risk-provider.ts`:

```ts
interface WalletRiskProvider {
  readonly name: string;
  readonly simulated: boolean;
  assessWallet(subject: { address; network }): Promise<WalletRiskOutcome>;
  assessTransaction(subject: { digest; network; senderAddress; recipientAddress; tokenType; amountBase }): Promise<WalletRiskOutcome>;
  getProviderStatus(): Promise<{ available: boolean; detail: string }>;
}
```

`WalletRiskOutcome` is one of `no_indicators`, `risk_indicators` (the indicators as the provider described them), `inconclusive` or `unavailable`.

## Stored results

Every call is stored in `screening_results`, including failures:

| Provider answer | Stored outcome | Provider reference |
| --- | --- | --- |
| clear, or no indicators | `CLEAR` | required |
| review required, or risk indicators | `POTENTIAL_MATCH` | required |
| inconclusive | `INCONCLUSIVE` | required |
| not performed, unavailable, or a thrown error | `UNAVAILABLE` | none |

- **Never treated as clear.** `UNAVAILABLE` and `INCONCLUSIVE` are never treated as clear. Assessments list them as incomplete checks, and the payout gate holds payouts on them.
- **Sensitive data stays in one table.** Subject names and provider details are kept only in this table, which only risk reviewers can read. Audit rows record counts and outcomes, never names. A provider error logs only the provider name and the error class.
- **Immutable rows.** A database trigger blocks deletes and any change to the provider fields.
- **One review decision per result.** A reviewer records `CONFIRMED_MATCH` or `FALSE_POSITIVE` with a reason, once, through `POST /api/admin/screening/results/:id/review`. Only potential matches and inconclusive results accept a decision. To get a new result, screen again.

## When screening runs

| Trigger | What is screened |
| --- | --- |
| `POST /api/admin/screening/businesses/:businessId` | The business (by legal name) and each current beneficial owner. A `BUSINESS` assessment follows, so a potential match raises a `CRITICAL` `SCREENING` alert. |
| `POST /api/admin/screening/wallets` | A wallet address, for sanctions and wallet risk. The wallet's business is taken from the request or from the wallets table. If the business is known, a `WALLET` assessment follows. |
| Each `PAYMENT` assessment | The paying wallet, for sanctions and wallet risk. Results are stored with the payment id. |
| Business verification approval | The business, for sanctions. This existing behaviour is unchanged; its result is in the approval audit row. |

## Mock providers (development and tests only)

Setting `SCREENING_PROVIDER=mock` or `WALLET_RISK_PROVIDER=mock` is refused unless `APP_ENV=development` and `NODE_ENV` is not `production`. Mock results:

- are marked `simulated: true`;
- have a reference that starts with `MOCK-SCREEN-` or `MOCK-WALLET-RISK-`;
- say "SIMULATED" in their text;
- name their list "SIMULATED TEST LIST (not a real list)".

The mocks have no data. Their result depends only on explicit test markers, so they can never match a real person or business:

| Input | Mock screening | Mock wallet risk |
| --- | --- | --- |
| Name contains `MOCK-MATCH` | Potential match | — |
| Name contains `MOCK-INCONCLUSIVE` | Inconclusive | — |
| Name contains `MOCK-UNAVAILABLE` | Provider failure, stored as `UNAVAILABLE` | — |
| Address ends in `bad0` | Potential match | Risk indicators |
| Address ends in `cafe` | Clear | Inconclusive |
| Address ends in `fa11` | Provider failure | Provider failure |
| Anything else | Clear (simulated) | No indicators (simulated) |

## Adding an approved provider

Only after the provider and its contract have been approved:

1. Implement `ScreeningProvider` or `WalletRiskProvider` in its own module, using only the provider's published API. Never guess an API.
2. Read credentials from environment variables. Never log them, and never put them in an error message or in stored `details`.
3. Map the provider's answers onto the outcomes above. A potential match stays potential. A timeout or error must reach the caller as a thrown error or an `unavailable` result, never as clear.
4. Document the provider on this page: what it checks, which lists, data retention, rate limits and known limitations.
5. Register it at startup with `setComplianceProviders({ screening })` or `setWalletRiskProvider(provider)`, behind a new value of `SCREENING_PROVIDER` or `WALLET_RISK_PROVIDER`.
6. Write a test showing that its failures are stored as `UNAVAILABLE`.

Data protection, retention and the legal basis for screening must be decided with qualified counsel. This code does not decide them.
