# Business verification

Business verification at SuiTrade Africa is a **manual review** by a platform administrator. No identity-verification (KYC/KYB) or sanctions-screening provider is integrated. An approval means a reviewer looked at the submitted details and documents. It is not a licence, not a regulatory approval, and not a statement that SuiTrade Africa is licensed or compliant.

## State machine

```
NOT_STARTED ──► IN_PROGRESS ──► SUBMITTED ──► UNDER_REVIEW ──► APPROVED   (final)
                     ▲              │  │            │
                     │              │  └────────────┼──► REJECTED ──► IN_PROGRESS (new submission)
                     │              │               │
                     │              └───────────────┴──► REQUIRES_MORE_INFORMATION ──► SUBMITTED
```

The allowed moves are in `packages/shared/src/onboarding.ts` (`verificationTransitions`) and tested there. `transitionVerification` in `apps/api/src/modules/businesses/verification.service.ts` is the only code that changes the status. In one transaction it:

1. checks the move against the state machine (`INVALID_VERIFICATION_TRANSITION`),
2. updates the business only if its status is still the expected one, so two concurrent requests cannot both win (`VERIFICATION_CHANGED`),
3. writes a `business_verification_events` row and an audit row.

`APPROVED` has no exits. Changing an approved business needs a new, explicit process; it is never an edit of the existing decision.

## Reviewer actions

| Action | From | Requires |
| --- | --- | --- |
| Start review | `SUBMITTED` | |
| Request more information | `SUBMITTED`, `UNDER_REVIEW` | A message the merchant sees |
| Reject | `SUBMITTED`, `UNDER_REVIEW` | A reason the merchant sees |
| Approve | `SUBMITTED`, `UNDER_REVIEW` | No configured check returning `review_required` |

Reviewers must be platform administrators and must not be members of the business (`REVIEWER_CONFLICT`). Every decision records the reviewer, the time, and an audit row. Approval also records which automated checks ran: with no provider configured that is `not_performed`, so a manual approval is never recorded as screened.

After "request more information" the merchant can edit and resubmit. The same submission row is reused, and newly uploaded documents are attached to it. After a rejection the next submission is a new row, and documents from the rejected one do not count toward it.

## Verification providers

`apps/api/src/lib/verification/provider.ts` defines the provider interface: `createVerificationSession`, `submitVerification`, `getVerificationStatus`, `processVerificationWebhook`.

- `VERIFICATION_PROVIDER=none` (default): no sessions are created. Review is manual.
- `VERIFICATION_PROVIDER=mock`: a simulated provider for development and automated tests. The API refuses to start with it unless `APP_ENV=development` and `NODE_ENV` is not `production`. Every session it creates is stored with `simulated = true`, and the web app labels it "Simulated, not a real verification".

No real provider adapter exists. Adding one means implementing the interface against that provider's documented API; none is assumed here.

A provider result is evidence for the reviewer. It **never** changes the verification status: a `COMPLETED_CLEAR` result does not approve anything.

### Webhooks

`POST /api/webhooks/verification` is mounted before the JSON parser and reads the raw body (64 KB limit).

- Authentication: `x-suitrade-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` with `VERIFICATION_WEBHOOK_SECRET` (at least 32 characters). Comparison is constant-time. Signatures older or newer than 5 minutes are refused. Without a secret every webhook is refused.
  This is the format of the mock adapter. A real provider adapter would verify that provider's own signature scheme.
- Idempotency: `(provider, event_id)` is unique in `webhook_events`, inserted inside the processing transaction. A retry after a failure is processed; a duplicate after success is acknowledged and ignored.
- A session already in a final state (`COMPLETED_CLEAR`, `COMPLETED_REVIEW`, `FAILED`) is not overwritten; the attempt is audited.
- Unknown references are audited, not silently dropped.

## Compliance providers

`lib/compliance/providers.ts` keeps separate identity and sanctions-screening interfaces from the Phase 4 work. Neither is configured. They report `not_performed`, which nothing treats as clear.

Which checks are legally required depends on the jurisdictions, licences and partners involved. That is a decision for qualified counsel. This code does not assert any legal requirement.
