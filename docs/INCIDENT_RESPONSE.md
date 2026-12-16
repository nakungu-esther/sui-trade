# Incident response

## Severity

| Level | Examples | Response |
| --- | --- | --- |
| SEV1 | Funds at risk, wrong payment recipient, credential or key leak, data breach | Immediate. Page on-call and leads. |
| SEV2 | Payments or sign-in down, worker stuck, audit writes failing | Within 30 minutes |
| SEV3 | Degraded feature, email delays | Next business day |

## First steps for anything touching payments

1. **Stop payments.** Engage the API kill switch: `POST /api/platform/payments-kill-switch` with `{ "engaged": true, "reason": "…" }` as a platform administrator. If the API itself is compromised, call `registry::set_paused(cap, registry, true)` with the AdminCap multisig.
2. Preserve evidence. Do not delete or edit audit rows, logs or database records.
3. Open an incident record: time, reporter, what is known.

## Common cases

| Case | Action |
| --- | --- |
| Leaked JWT_SECRET or SESSION_SECRET | Rotate both; all sessions become invalid; force password resets if account takeover is possible |
| Leaked email provider key | Revoke in the provider; rotate; check sending logs |
| Suspected account takeover | Deactivate or suspend the user; revoke sessions; review audit rows by actor and request id |
| Unexpected `RecipientProposed` or `RecipientConfirmed` event | Kill switch; `set_business_active(false)` for that business; contact the business through a known channel |
| Malicious document upload | Remove access to the document; keep the file for analysis; review uploads by that user |
| Database outage | See [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) |

## Communication

Tell affected businesses what happened, what data or funds were involved, and what they should do. Whether regulators or data protection authorities must be notified, and how quickly, depends on the country and must be decided with counsel ([COMPLIANCE_READINESS.md](COMPLIANCE_READINESS.md)). Do not promise outcomes you cannot verify.

## Afterwards

Write a blameless review within five working days: timeline, cause, what worked, what changes. Release the kill switch only after the cause is fixed and a second person agrees.
