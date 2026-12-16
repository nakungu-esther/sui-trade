# Move contract architecture

## Goal

Let a buyer pay a SuiTrade Africa invoice from their own wallet, straight to the seller's wallet, and leave an on-chain record that the API can check. The package never holds customer funds.

## Objects

| Object | Kind | Owner | Holds |
| --- | --- | --- | --- |
| `Registry` | shared | nobody | businesses (`Table<vector<u8>, Business>`), allowed coin types, used payment references, `paused`, `version` |
| `AdminCap` | owned | publisher, then the operator multisig | authority to register businesses, propose recipients, allow coins, pause |
| `UpgradeCap` | owned | publisher, then the operator multisig | authority to upgrade the package |

`Business` is `{ recipient: Option<address>, proposed_recipient: Option<address>, active: bool }`.

References (`business_ref`, `invoice_ref`, `payment_ref`) are the API's UUIDs as UTF-8 bytes, 1 to 64 bytes. The chain stores no names, amounts owed or other business data.

## Flows

### Register a business wallet

1. The business proves wallet ownership to the API with a signed personal message (Phase 4, `POST /api/businesses/:id/wallets/:walletId/verify`).
2. The operator calls `registry::register_business(cap, registry, business_ref, wallet)`. The wallet is only *proposed*.
3. The business wallet itself calls `registry::confirm_recipient(registry, business_ref)`. The transaction sender is the consent. Only now can the business receive payments.

Changing the wallet repeats steps 2 and 3 with `propose_recipient`. The old wallet keeps receiving until the new one confirms.

### Pay an invoice

`payment::pay_invoice<T>(registry, business_ref, invoice_ref, payment_ref, coin, expected_amount, clock)`:

1. `coin.value()` must be non-zero and equal `expected_amount` exactly.
2. The registry checks: not paused, `T` allowed, business exists and is active, recipient confirmed, `payment_ref` never used. It records `payment_ref`.
3. The coin is transferred to the recipient in the same transaction.
4. `InvoicePaid` is emitted with the registry id, all three references, payer, recipient, amount, coin type and clock time.

The API builds the unsigned transaction (`apps/api/src/lib/sui/transactions.ts`). The payer signs it in their wallet.

### Verify a payment (API)

`apps/api/src/lib/sui/payment-verification.ts` `checkInvoicePayment(tx, expected)` accepts a payment only when:

- the transaction was fetched by digest from a full node the API trusts (`chain.ts`), not supplied by the client;
- it succeeded and is in a checkpoint (final);
- exactly one `InvoicePaid` event for the expected `payment_ref` has a type defined by the configured package id (another package's look-alike struct is ignored);
- the registry id, business, invoice, recipient (the business's verified wallet), coin type (from the server's asset registry) and amount in base units all match the API's own records.

The event is decoded from its BCS bytes, whose layout mirrors `events.move` and is tested byte by byte, not from the transport's JSON view.

## Events

| Event | Emitted by |
| --- | --- |
| `BusinessRegistered` | `register_business` |
| `RecipientProposed` | `propose_recipient` |
| `RecipientConfirmed` | `confirm_recipient` |
| `BusinessStatusChanged` | `set_business_active` |
| `CoinTypeChanged` | `allow_coin_type`, `disallow_coin_type` |
| `RegistryPauseChanged` | `set_paused` |
| `InvoicePaid` | `pay_invoice` |

## What is not built

Payment intents, the payment endpoints, invoice status updates from payments, settlement and reconciliation (Steps 6 to 9) do not exist yet. The verification function and transaction builders are ready for them but are not wired to any endpoint. There is no escrow module: payments are direct.

## Known limits

- Every payment writes to the one shared `Registry`, so payments are ordered through consensus on that object. That is fine for early volume. Splitting used payment references into per-business objects is the path if contention shows up.
- `used_payment_refs` grows by one entry per payment. Storage cost is paid by the payer as part of gas.
- Coin type names use defining ids (`type_name::with_defining_ids`). If a coin's package is upgraded, its type name does not change.
