# Refund workflow

A refund sends part or all of a **verified on-chain payment** back to the payer. On Sui, that is a **new outgoing transaction** from the business wallet that received the payment. It does not reverse the original transaction, and it does not reverse any fiat payout.

This release supports testnet and simulated refunds only:

- no real-money refunds;
- refund execution is refused on Mainnet, both at start-up and per request.

## Data model

`refunds` holds one row per refund request:

| Field | Meaning |
| --- | --- |
| `refund_reference` | `RF-YYYYMMDD-XXXXXXXX` |
| `refund_type` | `FULL` (the whole payment, only when nothing else was refunded or is in flight) or `PARTIAL` (less than the payment) |
| `amount_base` | Integer base units of the paid coin (BIGINT). Requests send a decimal string such as `"1.5"`, parsed without floating point. |
| `currency`, `asset_type`, `network`, `decimals` | Copied from the payment intent and asset registry, never from the client |
| `source_address` | The business wallet that received the original payment; it must sign the refund |
| `destination_address`, `destination_is_original_sender` | Defaults to the payer address from the verified payment record |
| `initiated_by`, `approved_by`, `platform_approved_by`, `rejected_by`, `cancelled_by` | Who did what |
| `platform_approval_required` | Decided when the refund is requested |
| `provider`, `provider_reference`, `simulated` | Which refund provider ran it; `simulated` is true for the mock |
| `blockchain_transaction_digest`, `blockchain_checkpoint`, `verified_at` | The transaction the merchant reported and when the API verified it |
| `failure_reason`, `rejection_reason` | Codes or reviewer text |

`refund_status_history` records every status change with its actor and reason. It is append-only.

Database protections:

- refunds cannot be deleted;
- amount, asset, addresses, type and reason cannot change after the request;
- finished refunds are frozen;
- a recorded digest or approval cannot be replaced;
- `COMPLETED` requires a digest and `verified_at`;
- a `BEFORE INSERT` trigger locks the payment row and refuses any refund that would take completed plus in-flight refunds past the payment amount.

## Balance

For each payment:

- **refunded**: the sum of `COMPLETED` refunds, which are verified on chain.
- **reserved**: the sum of `REQUESTED`, `PENDING_APPROVAL`, `APPROVED` and `PROCESSING` refunds.
- **remaining**: the original amount minus refunded minus reserved.

`FAILED`, `REJECTED` and `CANCELLED` refunds release their reservation, so a failed refund never reduces the refundable balance.

The balance is checked three times while the payment row is locked: when the refund is requested, at insert (by the trigger), and immediately before execution. Two concurrent requests that together exceed the balance cannot both succeed.

## Statuses

```
REQUESTED ─▶ PENDING_APPROVAL ─▶ APPROVED ─▶ PROCESSING ─▶ COMPLETED
     │              │                │            │
     └──────────────┴─▶ REJECTED     │            ├─▶ FAILED
                    └──────────────────────────────┴─▶ CANCELLED (no transaction reported yet)
```

1. **REQUESTED → PENDING_APPROVAL**: the original payment is checked against its verified on-chain record. The checks are:
   - the payment is confirmed and its chain execution succeeded;
   - amount, network, coin type and recipient match the intent;
   - the wallet belongs to the business.
2. **PENDING_APPROVAL → APPROVED**: when every required approval is recorded (see below). The original payment is checked again at each approval.
3. **APPROVED → PROCESSING**: `POST /api/refunds/:id/execute`. This re-checks the balance with the payment locked and refuses if a payout for the payment is in progress. The refund provider then prepares the transfer and returns what the wallet must sign. Calling it again while waiting returns the same instruction and starts nothing new. The route also accepts an `Idempotency-Key`.
4. **PROCESSING → COMPLETED / FAILED**: `POST /api/refunds/:id/transaction` takes the digest the wallet returned, and the provider checks the transaction (see [BLOCKCHAIN_REFUNDS.md](BLOCKCHAIN_REFUNDS.md)).
   - If the digest is not found, nothing is stored (`422 TRANSACTION_NOT_FOUND`).
   - If the transaction is not final yet, the digest is stored and the refund stays `PROCESSING`. `POST /:id/verify` or the 5-minute background sweep checks it again.
   - A transaction that failed, came from the wrong wallet, credited the wrong address or the wrong amount marks the refund `FAILED`, and the amount becomes refundable again.

A digest already used by a payment or another refund is refused.

Cancelling is allowed for the requester (`refund:request`) or an approver (`refund:approve`), with a reason. It is possible until a transaction digest is reported; after that the refund must be verified.

## Approval rules

| Rule | Detail |
| --- | --- |
| Business approval | Always required. A business `OWNER` or `ADMINISTRATOR` (`refund:approve`) who is **not the requester**. Finance officers can request but not approve. |
| Platform approval | Also required when any of these apply: <br>• the amount is at or above `REFUND_PLATFORM_APPROVAL_THRESHOLDS` for the asset's registry currency; <br>• the asset has no configured threshold, or is not linked to a registry currency; <br>• the destination is not the original payer; <br>• the linked dispute is `ESCALATED`; <br>• the payment's fiat payout already completed. <br>It must come from a `RISK_REVIEWER` or `PLATFORM_ADMIN` who is not a member of the business. |
| Single-approver businesses | When the business has no active owner or administrator other than the requester, a platform approval stands in for the business approval. The history records that. |
| Rejection | Needs a reason of at least 10 characters. The requester cannot reject their own refund; they cancel it instead. |

`REFUND_PLATFORM_APPROVAL_THRESHOLDS` looks like `USDC:500,SUI:100` (major units). These are platform policy settings, not legal or regulatory limits. With no setting, every refund needs platform approval.

## Settlement integration

Refunds and fiat payouts are separate records with separate lifecycles:

- **Pricing a settlement.** A settlement converts the payment minus refunds completed before it. `requestSettlement` refuses while a refund is in flight (`409 REFUND_IN_PROGRESS`) and refuses a fully refunded payment. Refund requests and settlement requests lock the same payment row.
- **Refunds during a payout.** A refund cannot be requested or executed while that payment's settlement is `QUOTED` or `PROCESSING` (`409 SETTLEMENT_IN_PROGRESS`). `submitSettlement` re-checks that refunds have not changed the amount since the quote.
- **Refunds after a payout.** A blockchain refund after a **completed** payout does not reverse the payout. Such refunds always need platform approval. When refunded plus settled exceeds the payment, the payment view sets `needsRecoveryReview`. Recovering a completed payout needs a separate workflow supported by the payout provider, and none is built.
- **Failed refunds** never change what can be settled.

## Notifications

| Type | Recipients |
| --- | --- |
| `refund.approval_required` | Business approvers other than the requester; eligible reviewers when platform approval is needed |
| `refund.approved` | Requester and approvers |
| `refund.failed` | Requester and approvers |
| `refund.completed` | Requester and approvers. Sent only after independent verification; labelled SIMULATED for the mock. |

Messages contain the refund reference only: no addresses or amounts.

## Audit

Audit actions:

- `refund.requested`, `refund.request_refused`;
- `refund.business_approved`, `refund.platform_approved`, `refund.rejected`, `refund.platform_rejected`, `refund.cancelled`, `refund.payment_check_failed`;
- `refund.execution_started`, `refund.execution_refused`;
- `refund.transaction_not_found`, `refund.transaction_submitted`, `refund.completed`, `refund.failed`.

## Limitations

- No payments core exists yet (`PAYMENT_FLOW_IMPLEMENTED=false`), so real verified payments are not created. Use the simulated seed script below.
- The web app has no wallet SDK. The merchant signs the transfer in their own wallet and pastes the digest; the API verifies it either way.
- One coin per refund: the payment's own coin. No cross-currency refunds.
- No chargebacks and no fiat payout reversal.
- Thresholds are uncalibrated platform defaults.

## Trying it locally

1. Use the local Docker database. In `.env` for development, set:
   ```
   REFUND_PROVIDER=mock
   REFUND_PLATFORM_APPROVAL_THRESHOLDS=SUI:2
   ```
2. Create a simulated verified payment for a business you own:
   ```
   SIMULATION_SEED_CONFIRM=yes SIMULATION_BUSINESS_ID=<business uuid> pnpm --filter @suitrade/api simulate:payment
   ```
   The script refuses to run outside development, on Mainnet, or without the confirmation variable. It labels everything SIMULATED.
   - Add `SIMULATION_PAYER_SUFFIX=fa11` to make the mock fail the refund transaction.
3. **Dispute flow.** In the web app, open **Disputes**, pick the payment, open a dispute and upload a PNG or PDF. As a `RISK_REVIEWER` who is not a member of the business, use **Risk review → Disputes**: assign it, ask a question, reply as the merchant, then resolve.
4. **Refund flow.**
   1. In **Refunds**, request `1` SUI as a finance officer or owner.
   2. Approve it as a different owner or administrator. A refund of `2` or more also needs **Risk review → Refunds → Approve**.
   3. Choose **Prepare refund for signing**, then **Use the simulated wallet digest**, then **Submit for verification**.
   4. The refund becomes `COMPLETED (SIMULATED)` and the remaining balance drops.

Automated tests: `pnpm --filter @suitrade/api exec vitest run src/modules/disputes`.
