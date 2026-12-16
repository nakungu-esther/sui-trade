# Blockchain refunds on Sui

## Principles

- **A refund is a new transaction.** Sui transactions are final. Nothing reverses the original payment. A refund is a separate transfer from the business wallet to the payer.
- **No custody.** SuiTrade never stores private keys or seed phrases, never asks for them, and never signs. The merchant signs in their own wallet, or later through a custody provider they control. There is no automatic wallet custody.
- **Server-side verification.** A refund is `COMPLETED` only after the API reads the transaction from a full node and checks it. A digest typed or returned by a browser is a claim, not proof.
- **Testnet only.** `REFUND_PROVIDER` other than `none` is refused at start-up when `SUI_NETWORK=mainnet`. Every request on a Mainnet payment is refused, and the payments kill switch also pauses refund execution.

## Provider interface

`apps/api/src/lib/refunds/provider.ts`:

```ts
interface RefundProvider {
  readonly name: string;
  readonly simulated: boolean;
  createRefund(instruction): Promise<{ providerReference: string; simulatedDigest: string | null }>;
  getRefundStatus(instruction, digest | null): Promise<"awaiting_signature" | "pending_finality" | "confirmed" | "failed" | "unknown">;
  verifyRefundTransaction(digest, instruction): Promise<RefundVerification>;
  isDigest(value: string): boolean;
}
```

The instruction is built only from the API's records:

- `sender`: the business wallet that received the payment;
- `recipient`;
- `coinType` and `amountBase`: from the payment intent;
- `network`.

| `REFUND_PROVIDER` | Behaviour |
| --- | --- |
| `none` (default) | Refunds can be requested and approved but not executed (`503 REFUND_PROVIDER_UNAVAILABLE`). |
| `mock` | **SIMULATED.** Allowed only in development and tests. `createRefund` derives one simulated digest (`MOCK-TX-…`) per refund, and only that digest verifies. A destination ending in `fa11` simulates a failed transaction. No transaction exists. |
| `sui-wallet` | The merchant signs in their own wallet. `verifyRefundTransaction` fetches the transaction by digest through the existing `TransactionSource` (gRPC full node) and applies `checkRefundTransaction`. |

## The on-chain check

`checkRefundTransaction(tx, expected)` is pure and unit-tested. In order:

1. The execution status is success. Otherwise `TRANSACTION_FAILED`, which is final.
2. The transaction is in a checkpoint. Otherwise `NOT_FINAL`, which is retried.
3. Sender and balance changes are present. Otherwise `DETAILS_UNAVAILABLE`, which is retried.
4. The sender is the expected business wallet. Otherwise `SENDER_MISMATCH`, which is final.
5. The net balance change for the destination address in the refund's coin type is positive (otherwise `RECIPIENT_NOT_CREDITED`) and **exactly** the refund amount (otherwise `AMOUNT_MISMATCH`). Both are final.

The checks use integer base units only. Coin types and addresses are normalised before comparison, so formatting differences do not matter.

A transaction that cannot be found returns `422 TRANSACTION_NOT_FOUND` and stores nothing, so a mistyped digest does not lock the refund. A digest already recorded for a payment or another refund is refused.

The digest and checkpoint are stored on the refund. The recipient is the stored `destination_address`.

## Integrating a real custody or wallet provider

1. Implement `RefundProvider`. `createRefund` may create a signing request at the custody provider and return its reference. `verifyRefundTransaction` must still read the transaction independently from a full node; a provider's "success" callback alone is not enough.
2. Read credentials from environment variables only, and never log them.
3. Add the provider to `REFUND_PROVIDER` in `config/env.ts`. Keep the Mainnet refusal until a production approval exists.
4. Add tests with a fake `TransactionSource`, like `disputes.test.ts`.

Do not add a provider that asks merchants for keys or seed phrases, and do not introduce platform-held wallets.

## Testing

- `disputes.test.ts` covers the `sui-wallet` path against fake transactions. A wrong amount fails, a wrong sender fails, a non-final transaction waits and then completes, and payment digests cannot be reused. The mock path covers success, simulated failure, idempotent execution and audit history.
- To try it on testnet: set `REFUND_PROVIDER=sui-wallet` with `SUI_NETWORK=testnet`. Seed a simulated payment whose wallet you control (`SIMULATION_WALLET_ADDRESS`), then send the exact testnet transfer shown on the refund page from that wallet and paste the digest. Testnet coins have no value.
