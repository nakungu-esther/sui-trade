# Move package security

This is the threat review for `contracts/suitrade`. It has not been audited by a third party. An external audit is required before Mainnet.

## Properties the package enforces

| Property | How | Test |
| --- | --- | --- |
| No custody | `pay_invoice` transfers the coin to the recipient in the same call. No function stores a `Coin` or `Balance`, and none withdraws. | `pays_the_confirmed_wallet_directly` |
| Exact amount | `amount == expected_amount`, non-zero | `rejects_an_underpayment`, `rejects_an_overpayment`, `rejects_a_zero_payment` |
| No replay | `payment_ref` stored on first use; reuse aborts with `EPaymentRefUsed` | `rejects_a_replayed_payment_reference` |
| Recipient consent | Only the proposed wallet can confirm itself; payments abort until then | `only_the_proposed_wallet_can_confirm`, `blocks_payments_until_the_wallet_confirms` |
| Safe recipient change | Old wallet receives until the new one confirms | `a_new_recipient_takes_over_only_after_confirming` |
| Coin allowlist | Only coin types the operator allowed | `rejects_a_coin_type_that_is_not_allowed`, `rejects_a_coin_type_after_it_is_disallowed` |
| Emergency stop | `set_paused` blocks all payments | `rejects_payments_while_paused` |
| Business off switch | `set_business_active(false)` | `rejects_payments_to_a_deactivated_business` |
| Bounded input | References 1 to 64 bytes; recipient not `0x0` | `rejects_an_oversized_reference`, `rejects_the_zero_address`, `rejects_an_empty_invoice_reference` |
| Upgrade guard | `version` checked on every mutating call | built in; exercised when an upgrade bumps `VERSION` |
| Event authenticity | Event structs can only be emitted by this package (`public(package)` emitters) | API test `rejects a look-alike event from another package` |

## Trust in the operator

The `AdminCap` holder can:

- propose a different recipient for any business. It cannot make it receive payments without that wallet's own confirmation, but an operator that controls the proposed wallet could confirm it. Mitigation: the API only proposes wallets that passed the signed-message ownership check, every change emits `RecipientProposed` and `RecipientConfirmed`, and the API verifies the event recipient equals the wallet in its database before recording a payment.
- pause payments, deactivate a business or disallow a coin. These stop payments; they cannot move funds.

The `UpgradeCap` holder can publish new code. Compatible upgrades can change function bodies, including `pay_invoice`.

Before Mainnet, both caps must move to a multisig (for example 2-of-3 with hardware keys) and upgrades should be restricted with `package::only_additive_upgrades` or `only_dep_upgrades` once the code is stable. Neither has been done.

## Off-chain responsibilities

The package cannot know what an invoice is worth. The API must:

- compute `expected_amount` from the invoice and the asset's decimals on the server;
- take the coin type from its own per-network asset registry, never from the client, and never assume a token is issued by a trusted issuer without checking its package id;
- fetch transactions by digest from a trusted full node and run `checkInvoicePayment`;
- wait for checkpoint inclusion before treating a payment as final.

## Not covered

- No escrow, refunds or disputes on-chain.
- No KYC or sanctions screening on-chain or off-chain. The package does not make a payment compliant.
- No formal verification. No third-party audit.
