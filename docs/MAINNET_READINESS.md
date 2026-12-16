# Mainnet readiness

**Status: not ready.** Mainnet payments are disabled by default and the API refuses to enable them unless every condition below is configured. This checklist is the approval record: each line needs an owner and evidence before `MAINNET_PAYMENTS_ENABLED=true` is set.

## Hard gates enforced in code

The API will not start with `MAINNET_PAYMENTS_ENABLED=true` unless all hold:

- `APP_ENV=production`
- `SUI_NETWORK=mainnet`
- `PAYMENTS_ENABLED=true`
- `MAINNET_APPROVAL_REFERENCE` set (the ticket or document that records sign-off)
- `SUI_PACKAGE_ID` and `SUI_REGISTRY_ID` set

Even then payments stay unavailable while `PAYMENT_FLOW_IMPLEMENTED` is false, the kill switch is engaged, or no verified Mainnet asset exists. Browser requests cannot change any of this.

## Checklist

| # | Item | Status |
| --- | --- | --- |
| 1 | Payments, settlement and reconciliation (Steps 6 to 9) built and tested | Not started |
| 2 | Move package audited by a third party; findings fixed | Not started |
| 3 | API payment verification reviewed in the same audit | Not started |
| 4 | Package published to Mainnet with a reviewed runbook | Not started |
| 5 | AdminCap and UpgradeCap held by a multisig with hardware keys; upgrade policy chosen | Not started |
| 6 | Each Mainnet coin type checked against the issuer's published package id; `verification_reference` recorded | Not started |
| 7 | Legal and compliance sign-off for each country served ([COMPLIANCE_READINESS.md](COMPLIANCE_READINESS.md)) | Not started |
| 8 | KYC/KYB and sanctions providers integrated | Not started |
| 9 | Monitoring and alerts on payments, recipient changes, verification failures and kill switch | Not started |
| 10 | Incident response and kill switch drill done ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md)) | Not started |
| 11 | Restore drill done ([DISASTER_RECOVERY.md](DISASTER_RECOVERY.md)) | Not started |
| 12 | Limited pilot plan (allowed businesses, per-payment cap) agreed | Not started |

No stablecoin or token is assumed trustworthy because of its name or symbol. Only the verified package id counts.
