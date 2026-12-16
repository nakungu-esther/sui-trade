/// Invoice payments. The payer's coin moves straight to the business's confirmed wallet in the
/// same transaction: the package never takes custody of funds, has no withdraw function, and holds
/// no balances.
///
/// The amount must equal `expected_amount`, which the payer's wallet shows before signing. The API
/// later checks the `InvoicePaid` event against the invoice (package id, registry, business,
/// invoice, payment reference, recipient, coin type and amount) before recording anything.
module suitrade::payment;

use sui::clock::Clock;
use sui::coin::Coin;
use suitrade::events;
use suitrade::registry::{Self, Registry};

const EZeroAmount: u64 = 100;
const EAmountMismatch: u64 = 101;

public fun pay_invoice<T>(
    registry: &mut Registry,
    business_ref: vector<u8>,
    invoice_ref: vector<u8>,
    payment_ref: vector<u8>,
    payment: Coin<T>,
    expected_amount: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    let amount = payment.value();
    assert!(amount > 0, EZeroAmount);
    assert!(amount == expected_amount, EAmountMismatch);
    registry::assert_reference(&invoice_ref);
    let recipient = registry.authorize_payment<T>(&business_ref, payment_ref);
    transfer::public_transfer(payment, recipient);
    events::invoice_paid(
        object::id(registry),
        business_ref,
        invoice_ref,
        payment_ref,
        ctx.sender(),
        recipient,
        amount,
        registry::coin_type_name<T>(),
        clock.timestamp_ms(),
    );
}
