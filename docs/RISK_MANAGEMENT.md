# Risk management

This page describes the risk-monitoring infrastructure added in Step 20: how risk is assessed and scored, which data is stored, how a payout is held, and where the limits are. Related pages:

- [TRANSACTION_MONITORING.md](TRANSACTION_MONITORING.md): the rules;
- [SCREENING_INTEGRATION.md](SCREENING_INTEGRATION.md): screening and wallet risk providers;
- [RISK_REVIEW_WORKFLOW.md](RISK_REVIEW_WORKFLOW.md): alerts, cases and decisions.

**What this is not.** This infrastructure does not certify legal or regulatory compliance, and it is not an AML program by itself. A risk score does not show that a customer did anything wrong; an alert is a request for a person to look. No real screening or blockchain-analytics provider is connected. Everything runs on Testnet or with simulated providers, and no decision here moves, freezes or returns funds.

## Three separate processes

| Process | Question it answers | Where |
| --- | --- | --- |
| Blockchain verification | Did the expected payment arrive on chain? | `lib/sui` and the payments core (not built yet) |
| Risk assessment | Which configured rules match, and what should a person review? | `modules/risk/assessment.service.ts` |
| Fiat payout authorization | May this payout be sent to the payout provider now? | `modules/risk/payout-gate.ts`, called from `submitSettlement` |

Risk assessment never changes a payment's status or its blockchain verification. Payout authorization never moves funds: it only allows or refuses a call to the payout provider.

## RiskAssessmentService

`runAssessment(subject, trigger)` in `apps/api/src/modules/risk/assessment.service.ts` handles every assessment type:

| Type | Subject | Called from |
| --- | --- | --- |
| `BUSINESS` | A business | After screening a business; on demand by a reviewer |
| `PAYMENT` | A payment | `assessPayment(paymentId)`, a hook for the payments core |
| `PAYOUT` | A settlement | `requestSettlement`, automatically |
| `WALLET` | A wallet address | After screening a wallet linked to a business |

Each assessment:

1. loads the enabled rules that apply to its type;
2. loads a context: the business profile and verification status; its payments and settlements in the last 90 days; wallet and payout-destination audit events; the latest business screening; and, for payments, a fresh check of the paying wallet;
3. evaluates every rule and records one factor per rule: outcome, points, severity, rule id and version, explanation and evidence;
4. calculates the score and level;
5. decides on alerts and a status;
6. stores the assessment, its alerts and an audit row in one transaction, then notifies reviewers of any new critical alert.

### Scoring

- **Score** is the sum of the weights of the `TRIGGERED` rules, capped at 100.
- **Level** is the higher of two values:
  - the score band, set by `RISK_LEVEL_THRESHOLDS` (default `25,50,75` for MEDIUM, HIGH and CRITICAL);
  - the severity of the most severe triggered rule. One serious rule is never diluted by quiet ones.
- **`UNAVAILABLE` factors** add no points. They are listed in `incompleteChecks` and are never counted as clean.
- **`NOT_APPLICABLE` factors**, such as too little history or an empty country list, add nothing.

The thresholds are recorded on every assessment, and every factor records its rule version, so an old score can always be explained.

### Status

- `FLAGGED`: at least one alert was planned.
- `PENDING`: no alert, but at least one check could not run.
- `ASSESSED`: every check ran and nothing needed review.

Later statuses (`UNDER_REVIEW`, `ESCALATED`, `RESOLVED`, `FALSE_POSITIVE`, `CLOSED`) follow the review cases; see [RISK_REVIEW_WORKFLOW.md](RISK_REVIEW_WORKFLOW.md).

### Alerts

- Each triggered rule at or above `RISK_ALERT_MIN_SEVERITY` (default MEDIUM) raises an alert.
- If the overall level needs review but no single rule reached it, one `COMBINED_SCORE` alert is raised instead. This also happens whenever the level is a payout hold level, so a hold always has something to review.
- Alerts are de-duplicated by a partial unique index: one open alert per rule and subject. Rules about the business as a whole share one alert per business, not one per payment. Those rules are verification status, screening, wallet changes, payout-destination changes, frequency change and failed attempts.

## Payout authorization

`authorizePayout(settlementId)` returns `{ allowed, holds }`. `submitSettlement` calls it before calling the payout provider. When a hold applies:

- the settlement stays `QUOTED`;
- an audit row `settlement.payout_held` records the hold codes;
- the caller receives `409 PAYOUT_HELD_FOR_REVIEW` with no risk details.

| Hold | Cause |
| --- | --- |
| `BUSINESS_NOT_VERIFIED` | Business verification is not `APPROVED`. |
| `RISK_ASSESSMENT_MISSING` | No `PAYOUT` assessment exists for the settlement. |
| `RISK_ASSESSMENT_INCOMPLETE` | The latest payout assessment lists a check that could not run. |
| `RISK_LEVEL_HOLD` | The payout level is in `RISK_PAYOUT_HOLD_LEVELS` (default `HIGH,CRITICAL`), and alerts for this settlement, its payment or the business are still open, or a case on this assessment was decided `RESTRICTED` or `REFERRED`. |
| `OPEN_CRITICAL_ALERT` | The business has an unresolved `CRITICAL` alert. |
| `BUSINESS_RESTRICTED` | The latest decided case for the business is `RESTRICTED` or `REFERRED`, and no later case `CLEARED` it. |
| `SCREENING_REQUIRED` | `RISK_REQUIRE_SCREENING_FOR_PAYOUT=true` and the business or a current beneficial owner has no screening, or only an unavailable one. |
| `SCREENING_NOT_CLEARED` | The latest screening of the business or a beneficial owner is a potential match or inconclusive, and no reviewer has marked it a false positive; or a reviewer confirmed the match. |

A hold lifts only when people act: a reviewer resolves the alerts, or someone screens the business and runs a new assessment. A hold never expires on its own.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `SCREENING_PROVIDER` | `none` | `none` or `mock`. The mock works only in development and tests; the API refuses to start with it elsewhere. |
| `WALLET_RISK_PROVIDER` | `none` | `none` or `mock`, with the same restriction. |
| `RISK_LEVEL_THRESHOLDS` | `25,50,75` | Score bands for MEDIUM, HIGH and CRITICAL. Three ascending integers from 1 to 100. |
| `RISK_PAYOUT_HOLD_LEVELS` | `HIGH,CRITICAL` | Levels that hold a payout. Must include `CRITICAL`. |
| `RISK_ALERT_MIN_SEVERITY` | `MEDIUM` | The lowest triggered-rule severity that raises an alert. |
| `RISK_REQUIRE_SCREENING_FOR_PAYOUT` | `true` | Whether payouts need clear or reviewer-cleared sanctions screening. |
| `RISK_CASE_REVIEW_HOURS` | `72` | Time from opening a case until it counts as overdue. |

These settings are read once at startup and cannot be changed from the web app. Rule thresholds are stored in `risk_rules` and only platform administrators can change them; see [TRANSACTION_MONITORING.md](TRANSACTION_MONITORING.md).

## Database

The migration `20261219090000_risk_monitoring` adds these tables. Each has a database trigger that blocks the listed changes.

| Table | Purpose | Immutability |
| --- | --- | --- |
| `risk_rules` | Configurable rules, seeded with 14 defaults | No delete; rule type cannot change |
| `risk_assessments` | Scores, levels, factors, incomplete checks, thresholds | No delete; only the status may change, and a closed assessment cannot reopen |
| `risk_alerts` | Items for review | No delete; the facts cannot change; a resolved alert cannot reopen |
| `risk_cases` | Reviews, one per alert | No delete; the subject cannot change; a decision is final; a closed case is frozen |
| `risk_case_history` | Every case action | Append-only |
| `screening_results` | Sanctions and wallet-risk results as returned | No delete; provider fields cannot change; a review decision is set once |

The migration also adds the platform role `RISK_REVIEWER`. Grant it with the operator command below; there is no API for it.

```bash
PLATFORM_ROLE_EMAIL=reviewer@example.com PLATFORM_ROLE=RISK_REVIEWER PLATFORM_ROLE_REASON="Joined the risk team" \
  pnpm --filter @suitrade/api role:set
```

## Security boundaries

- **Who has access.**
  - All `/api/admin/risk/*` and `/api/admin/screening/*` routes require `RISK_REVIEWER` or `PLATFORM_ADMIN`.
  - Only `PLATFORM_ADMIN` can change rules.
  - No merchant route returns risk or screening data.
- **Conflicts of interest.** Reviewers never see or act on businesses they are members of. Lists leave those businesses out, and detail views and actions return `403 REVIEWER_CONFLICT`.
- **What is audited.** Viewing an alert and listing screening results are logged, as is every case action, rule change, screening, review decision and payout hold.
- **Logging limits.** Screening subject names are stored only in `screening_results`. They are not written to audit metadata or application logs, and provider errors log only the provider name and the error class.
- **Notifications.** Reviewer notifications are in-app only, never emailed, and contain no risk details.
- **Writes.** Every write requires CSRF and is rate limited.

## Limitations

- No real sanctions-screening or blockchain-analytics provider is connected. The mock providers depend only on test markers; see [SCREENING_INTEGRATION.md](SCREENING_INTEGRATION.md).
- The payments core is not built, so nothing calls `assessPayment` in normal operation yet. Payment rules are tested with database fixtures.
- Payout destinations are not built, so the `PAYOUT_DESTINATION_CHANGES` rule has no events to read.
- Settlements have no HTTP endpoints. The payout gate runs inside the settlement service.
- Default thresholds are starting points chosen by the engineering team. They have not been calibrated against real traffic or reviewed by a compliance officer.
- The country review list is empty until the compliance function sets it and records its source.
- Assessments run synchronously in the request that triggers them. A worker queue would be needed at volume.
- Risk tables are migrated only in the local development database.
