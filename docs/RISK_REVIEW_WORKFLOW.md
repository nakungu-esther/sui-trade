# Risk review workflow

This page covers who reviews risk alerts, how a case moves from opening to decision, what each decision does to payouts, and how to test the workflow with simulated data. Scoring is in [RISK_MANAGEMENT.md](RISK_MANAGEMENT.md).

## Who reviews

| Role | Can |
| --- | --- |
| `RISK_REVIEWER` | See alerts, assessments, cases and screening results. Open cases. Take unassigned cases. Escalate. Resolve cases assigned to them. Record screening review decisions. Reassess. |
| `PLATFORM_ADMIN` | Everything a reviewer can, plus: assign or reassign anyone eligible, act on escalated cases, and change rules. |
| Merchants | Nothing in this workflow. A held payout tells them only that it is held for review. |

**Conflicts of interest.** A reviewer who is a member of a business never sees its risk records in lists. Opening, viewing or acting on them returns `403 REVIEWER_CONFLICT`. Only active users with a reviewer role who are not members of the business can be assigned.

## Lifecycle

**Assessment status:**

```
PENDING ─┐
ASSESSED │ (nothing to review)
FLAGGED ─┴─> UNDER_REVIEW ─> ESCALATED ─> RESOLVED | FALSE_POSITIVE ─> CLOSED
                         └──────────────> RESOLVED | FALSE_POSITIVE
```

**Case status** (`packages/shared/src/risk.ts`):

| From | Allowed next |
| --- | --- |
| `UNDER_REVIEW` | `ESCALATED`, `RESOLVED`, `FALSE_POSITIVE` |
| `ESCALATED` | `UNDER_REVIEW` (administrators only), `RESOLVED`, `FALSE_POSITIVE` |
| `RESOLVED`, `FALSE_POSITIVE` | `CLOSED` |
| `CLOSED` | Final |

A case can be closed only after a decision. Closing therefore can never clear a hold by itself.

**Alert status:** `OPEN` → `UNDER_REVIEW` when a case opens → `RESOLVED` or `FALSE_POSITIVE` when the case is decided. A resolved alert cannot reopen. If the rule matches again later, a new alert is raised.

## Steps

1. **Open a case.** `POST /api/admin/risk/cases` with `{ alertId, notes?, assignToUserId? }`.
   - Only an `OPEN` alert can get a case.
   - The case is assigned to the person opening it. Only administrators can assign it to someone else.
   - The due time is `RISK_CASE_REVIEW_HOURS` from now.
2. **Work the case.** `PATCH /api/admin/risk/cases/:id` with `{ notes }` adds notes. With `{ status: "ESCALATED", reason }` it escalates, which notifies administrators. With `{ status: "UNDER_REVIEW", reason }` an administrator returns an escalated case to review.
3. **Reassign.** `POST /api/admin/risk/cases/:id/assign` with `{ reviewerId, reason }`. A reviewer may take an unassigned case; only administrators can reassign one.
4. **Decide.** `POST /api/admin/risk/cases/:id/resolve` with `{ decision, reason }`. The reason must be at least 10 characters. Only the assigned reviewer or an administrator can decide, and only an administrator can decide an escalated case.
5. **Close.** `PATCH /api/admin/risk/cases/:id` with `{ status: "CLOSED", reason }`, after a decision.

## Decisions

| Decision | Case and alert | Effect on payouts |
| --- | --- | --- |
| `CLEARED` | `RESOLVED` | This alert no longer holds the payout. A later `CLEARED` case also lifts an earlier restriction on the business. |
| `FALSE_POSITIVE` | `FALSE_POSITIVE` | The alert no longer holds the payout. |
| `RESTRICTED` | `RESOLVED` | Payouts for the business stay held until a later case is `CLEARED`. |
| `REFERRED` | `RESOLVED` | Payouts stay held. The matter goes to a compliance officer outside the platform. |

**No decision moves, freezes, confiscates or returns funds, and nothing irreversible is ever automated from a score.** A decision only changes whether a fiat payout may be sent.

## Records

- **Case history.** Every action writes a `risk_case_history` row with the actor, action, previous and new status, and notes or reason. A database trigger makes history append-only, a decision final and a closed case frozen.
- **Audit log.** Every action also writes an audit row:
  - `risk.case_opened`, `risk.case_escalated`, `risk.case_returned_to_review`, `risk.case_notes_updated`, `risk.case_assigned`, `risk.case_resolved` and `risk.case_closed`;
  - `risk.alert_viewed` when someone opens an alert.
- **Earlier assessments.** Reassessing (`POST /api/admin/risk/assessments/:id/reassess` with a reason) writes a new assessment that points to the old one. The old one is never changed.

## Notifications

All of these are in-app only, never emailed, and carry no risk details.

| Event | Who is notified |
| --- | --- |
| A critical alert is raised | Every eligible reviewer and administrator |
| A case is escalated | Eligible administrators |
| A case needs reassignment (found by the hourly sweep: the reviewer lost the role, was suspended, or joined the business) | Eligible administrators |
| A review is overdue (hourly sweep; once per due time) | The assigned reviewer, or every eligible reviewer if nobody is assigned |
| A case is resolved | The assigned reviewer and whoever opened it, except the person who decided |

## Dashboard

The web app shows a **Risk review** link to reviewers and administrators:

| Page | Shows |
| --- | --- |
| `/risk` | Open alerts by severity, case counts, overdue, assigned to me, unassigned, payments under review, businesses that need review, resolution statistics, provider status, and the policy in force |
| `/risk/alerts`, `/risk/alerts/:id` | Alerts, filterable by severity, status, transaction reference, business and date. Each alert's detail shows its factors and any screening result. |
| `/risk/cases`, `/risk/cases/:id` | Cases, filterable by status, "assigned to me", business and date. A case page has its actions and full history. |
| `/risk/assessments` | Assessment history, filterable by type, level, reference, business and date. Explained factors and reassessment. |
| `/risk/screening` | Screening results, filterable by outcome, "needs review", business and date. Business and wallet screening, and review decisions. |
| `/risk/rules` | Rules, which administrators can edit |

## Testing simulated risk alerts

Use the local Docker database, never the hosted one, with:

```
APP_ENV=development SCREENING_PROVIDER=mock WALLET_RISK_PROVIDER=mock
```

Grant yourself `RISK_REVIEWER` or `PLATFORM_ADMIN` with `role:set` or `admin:create`.

1. **Screening match.** Create a business whose legal name contains `MOCK-MATCH`. Screen it on `/risk/screening`. A simulated potential match and a `CRITICAL` alert appear, and reviewers get an in-app notification.
2. **Case flow.** Open the alert, open a case, escalate it with a reason, and resolve it as an administrator. Check the case history.
3. **Payout hold.** With `PAYOUT_PROVIDER=mock` and `EXCHANGE_RATE_PROVIDER=mock`, call `requestSettlement` and then `submitSettlement` from a script or a test for a confirmed fixture payment. An unscreened or unverified business is refused with `PAYOUT_HELD_FOR_REVIEW`; the hold codes are in the `settlement.payout_held` audit row.
4. **Wallet risk.** Screen a wallet address ending in `bad0` (indicators), `cafe` (inconclusive) or `fa11` (provider failure).
5. **Automated tests.** Run `pnpm --filter @suitrade/api test -- src/modules/risk`.

Every simulated result is labelled SIMULATED. None of them is real screening or real risk intelligence.
