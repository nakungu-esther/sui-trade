# Transaction monitoring rules

This page covers the 14 seeded rules, their configuration and how they are evaluated, changed and tested. Scoring and payout holds are in [RISK_MANAGEMENT.md](RISK_MANAGEMENT.md).

**The thresholds below are platform defaults chosen as starting points. They are not universal AML standards.** Tune them with the compliance function before relying on them. A matched rule raises a request for review. It is never a finding of wrongdoing, and rule explanations are written that way: what was seen, and that review is suggested.

## How rules work

- A rule is a row in `risk_rules` with these fields:
  - a type;
  - a configuration, validated by the type's schema in `packages/validation/src/risk.ts`;
  - a severity;
  - a score weight from 0 to 100;
  - an enabled flag;
  - a version.
- Each type has an evaluator in `apps/api/src/modules/risk/rules.ts`. Evaluators are pure functions of a loaded context and the configuration, so they are tested without a database (`rules.test.ts`).
- An evaluator returns `TRIGGERED`, `NOT_TRIGGERED`, `NOT_APPLICABLE` or `UNAVAILABLE`, with an explanation and evidence.
- Look-back windows are measured back from the payment's or settlement's own creation time, so reassessing later gives the same window. They never exceed 90 days.
- Wherever this page says "configured maximum", a rule triggers only when the count is **above** the maximum.
- Amounts are compared with integer arithmetic, without division. No floating-point maths is used.
- A rule whose stored configuration no longer validates reports `UNAVAILABLE` with "configuration invalid". It never guesses.

## Seeded rules

| Rule | Type | Applies to | Default configuration | Severity | Weight |
| --- | --- | --- | --- | --- | --- |
| Many payments in a short period | `VELOCITY` | PAYMENT | `windowMinutes 60, maxTransactions 10` | MEDIUM | 20 |
| Payment much larger than usual | `LARGE_AMOUNT` | PAYMENT | `multiplier 5, minimumHistory 5, lookbackDays 90` | MEDIUM | 25 |
| Repeated failed payments | `FAILED_ATTEMPTS` | PAYMENT, BUSINESS | `windowMinutes 60, maxFailures 3` | MEDIUM | 20 |
| Repeated wallet changes | `WALLET_CHANGES` | BUSINESS, PAYMENT, PAYOUT | `windowDays 7, maxChanges 3, actions [wallet.create, wallet.delete]` | MEDIUM | 15 |
| Repeated payout destination changes | `PAYOUT_DESTINATION_CHANGES` | BUSINESS, PAYOUT | `windowDays 7, maxChanges 2, actions [payout_destination.*]` | HIGH | 25 |
| Possible duplicate payment | `DUPLICATE_TRANSACTION` | PAYMENT | `windowMinutes 1440` | MEDIUM | 20 |
| Payment in an unsupported asset | `UNSUPPORTED_ASSET` | PAYMENT | none | HIGH | 40 |
| Sudden rise in payment frequency | `FREQUENCY_CHANGE` | PAYMENT, BUSINESS | `recentDays 7, baselineDays 60, multiplier 5, minimumRecent 10` | LOW | 10 |
| Same amount paid repeatedly | `REPEATED_AMOUNT` | PAYMENT | `windowDays 7, minOccurrences 5` | LOW | 10 |
| Unexpected settlement activity | `UNEXPECTED_SETTLEMENT` | PAYOUT | `maxSettlementsPerDay 10, flagNewPayoutCurrency true, minimumHistory 3` | MEDIUM | 15 |
| Business not verified | `VERIFICATION_STATUS` | BUSINESS, PAYMENT, PAYOUT | none | MEDIUM | 20 |
| Country on review list | `COUNTRY_RISK` | BUSINESS, PAYMENT, PAYOUT | `countries [], source "Not configured"` | HIGH | 30 |
| Wallet risk indicators | `WALLET_RISK` | PAYMENT, WALLET | none | HIGH | 40 |
| Screening potential match | `SCREENING` | BUSINESS, PAYOUT | none | CRITICAL | 60 |

## What each rule checks

- **VELOCITY**: payments for the business, of any status, within the window, including this one.
- **LARGE_AMOUNT**: the payment is at least `multiplier` times the average of earlier `CONFIRMED` payments in the same asset within `lookbackDays`. If there are fewer than `minimumHistory` such payments, the rule is not applicable.
- **FAILED_ATTEMPTS**: `FAILED` payments for the business within the window.
- **WALLET_CHANGES** and **PAYOUT_DESTINATION_CHANGES**: audit events for the business whose action is in `actions`, within the window. Payout destinations are not built yet, so the second rule finds nothing until they are.
- **DUPLICATE_TRANSACTION**: triggers in either of two cases:
  - another `CONFIRMED` payment exists for the same invoice;
  - another payment within the window has the same sender, asset and amount and did not fail or expire.

  The explanation says it may be a legitimate repeat. Exact duplicates of a reference or transaction digest are already impossible, because of unique database constraints on `payments.reference` and `blockchain_transactions.digest`.
- **UNSUPPORTED_ASSET**: the payment intent's asset is not an active `supported_assets` entry for the same coin type and network. On Mainnet the entry must also be verified. Token symbols are never used.
- **FREQUENCY_CHANGE**: payments per day in the last `recentDays`, compared with the previous `baselineDays`. Not applicable without baseline activity. Only increases are detected.
- **REPEATED_AMOUNT**: the same asset and amount paid at least `minOccurrences` times within the window. Failed payments are not counted.
- **UNEXPECTED_SETTLEMENT**: triggers in either of two cases:
  - more than `maxSettlementsPerDay` settlements in the last 24 hours;
  - the business has at least `minimumHistory` earlier settlements and none of them used this payout currency.
- **VERIFICATION_STATUS**: business verification is not `APPROVED`.
- **COUNTRY_RISK**: the business country, or for payments the invoice buyer's country, is on the configured list. The list is empty by default and has to be chosen by the compliance function with a recorded `source`. SuiTrade does not supply a country list.
- **WALLET_RISK**: the wallet's sanctions and wallet-risk checks.
  - Triggered by a potential match that has no review decision, or by a confirmed match.
  - Unavailable when no check exists, a check is unavailable, or an inconclusive result has no review decision.
  - Not triggered when every check is clear or was marked a false positive.
- **SCREENING**: the latest business sanctions screening.
  - Triggered by an unreviewed potential match or a confirmed match.
  - Unavailable when the business was never screened, or the result was unavailable or inconclusive.
  - Not triggered when the result is clear or was marked a false positive.

## Changing rules

Only platform administrators can change rules, and every change needs a `reason`.

| Endpoint | Effect |
| --- | --- |
| `POST /api/admin/risk/rules` | Create a rule. The type is fixed after creation. |
| `PATCH /api/admin/risk/rules/:id` | Change the description, configuration, severity, weight or enabled flag. The version goes up by one, and the update fails with `409 RULE_CHANGED` if someone else changed the rule first. |
| `POST /api/admin/risk/rules/:id/disable` | Disable a rule. Rules are never deleted. |

Each change is audited (`risk.rule_created`, `risk.rule_updated` or `risk.rule_disabled`) with the previous and new values. An invalid configuration returns `422 INVALID_RULE_CONFIGURATION` with the failing fields. A new configuration applies to future assessments only; stored assessments keep the rule version they used.

## Testing rules

- **Unit tests:** `apps/api/src/modules/risk/rules.test.ts` covers every rule type, its window edges, rounding, bad configuration, and alert planning.
- **Integration tests:** `apps/api/src/modules/risk/risk.test.ts` builds payments with fixtures and checks velocity, duplicates, repeated amounts, scoring, de-duplication and reassessment.
