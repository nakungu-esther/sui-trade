# Merchant activation

Whether a merchant can accept payments is computed by the server in `apps/api/src/modules/onboarding/readiness.service.ts` from stored records and server configuration only. The browser displays the result. Nothing it sends can change it, and no request parameter is read to decide it.

## States

| State | When |
| --- | --- |
| `READY` | Every check below passes. |
| `UNDER_REVIEW` | Verification is `SUBMITTED` or `UNDER_REVIEW`. |
| `BLOCKED` | The account is not active, the verification was rejected, or the platform payments kill switch is engaged. |
| `INCOMPLETE` | Anything else. |

## Checks

| Key | Passes when |
| --- | --- |
| `account_active` | The signed-in user's account is active. |
| `email_verified` | The user confirmed their email address. |
| `business_approved` | A reviewer approved the business (`APPROVED`). |
| `documents` | The documents asked for in the business's country are uploaded and were not refused by a scanner. |
| `owners` | At least one owner, director or signatory is listed. |
| `wallet` | A wallet on the configured `SUI_NETWORK` passed the signed-message ownership challenge. Connecting or entering a wallet address is not proof of ownership. |
| `assets` | At least one active supported asset exists on that network. On Mainnet it must also carry verification evidence (see [MAINNET_READINESS.md](MAINNET_READINESS.md)). |
| `payments_enabled` | `paymentAvailability()` says payments are on: kill switch released, `PAYMENTS_ENABLED=true`, and for Mainnet the Mainnet gates. |
| `compliance_checks` | Production: identity and sanctions providers are configured. Testnet demonstration: not required, reported as "not performed". |

The compliance check reads configuration only. It does not call providers on every status read.

## Modes

- **Testnet demonstration** (default). Testnet tokens have no monetary value. `READY` means the merchant can run demonstration payments. The summary says so.
- **Production.** Only when `APP_ENV=production`, `SUI_NETWORK=mainnet` and `MAINNET_PAYMENTS_ENABLED=true`, each of which has its own startup gates. Production readiness also requires configured compliance providers, and none is integrated, so no merchant can currently reach `READY` in production.

Neither mode is a statement about licensing or regulatory compliance.

## Current state of this deployment

- Payments are off by default (`PAYMENTS_ENABLED=false`), and the payment flow itself is not implemented yet. `payments_enabled` therefore fails, and no merchant is `READY` today.
- Mainnet is not enabled anywhere. The Move package has not been published to Testnet or Mainnet.
