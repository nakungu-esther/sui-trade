/// Events emitted by the SuiTrade Africa package. Sui only lets the module that defines an event
/// type emit it, so every event is emitted from here through package-only functions.
///
/// An event is a record that a transaction ran. Off-chain code must still confirm the transaction
/// succeeded, that the event came from the expected package id, and that every field matches the
/// invoice before treating it as a payment.
module suitrade::events;

use std::ascii::String;
use sui::event;

public struct BusinessRegistered has copy, drop {
    registry_id: ID,
    business_ref: vector<u8>,
    proposed_recipient: address,
}

public struct RecipientProposed has copy, drop {
    registry_id: ID,
    business_ref: vector<u8>,
    proposed_recipient: address,
}

public struct RecipientConfirmed has copy, drop {
    registry_id: ID,
    business_ref: vector<u8>,
    recipient: address,
}

public struct BusinessStatusChanged has copy, drop {
    registry_id: ID,
    business_ref: vector<u8>,
    active: bool,
}

public struct CoinTypeChanged has copy, drop {
    registry_id: ID,
    coin_type: String,
    allowed: bool,
}

public struct RegistryPauseChanged has copy, drop {
    registry_id: ID,
    paused: bool,
}

/// One per successful payment. `payment_ref` is unique per registry.
public struct InvoicePaid has copy, drop {
    registry_id: ID,
    business_ref: vector<u8>,
    invoice_ref: vector<u8>,
    payment_ref: vector<u8>,
    payer: address,
    recipient: address,
    amount: u64,
    coin_type: String,
    timestamp_ms: u64,
}

public(package) fun business_registered(registry_id: ID, business_ref: vector<u8>, proposed_recipient: address) {
    event::emit(BusinessRegistered { registry_id, business_ref, proposed_recipient });
}

public(package) fun recipient_proposed(registry_id: ID, business_ref: vector<u8>, proposed_recipient: address) {
    event::emit(RecipientProposed { registry_id, business_ref, proposed_recipient });
}

public(package) fun recipient_confirmed(registry_id: ID, business_ref: vector<u8>, recipient: address) {
    event::emit(RecipientConfirmed { registry_id, business_ref, recipient });
}

public(package) fun business_status_changed(registry_id: ID, business_ref: vector<u8>, active: bool) {
    event::emit(BusinessStatusChanged { registry_id, business_ref, active });
}

public(package) fun coin_type_changed(registry_id: ID, coin_type: String, allowed: bool) {
    event::emit(CoinTypeChanged { registry_id, coin_type, allowed });
}

public(package) fun registry_pause_changed(registry_id: ID, paused: bool) {
    event::emit(RegistryPauseChanged { registry_id, paused });
}

public(package) fun invoice_paid(
    registry_id: ID,
    business_ref: vector<u8>,
    invoice_ref: vector<u8>,
    payment_ref: vector<u8>,
    payer: address,
    recipient: address,
    amount: u64,
    coin_type: String,
    timestamp_ms: u64,
) {
    event::emit(InvoicePaid {
        registry_id,
        business_ref,
        invoice_ref,
        payment_ref,
        payer,
        recipient,
        amount,
        coin_type,
        timestamp_ms,
    });
}
