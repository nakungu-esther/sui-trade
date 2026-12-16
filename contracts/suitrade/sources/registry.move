/// Maps SuiTrade Africa business references to the wallet that receives their payments, and holds
/// the package's safety switches.
///
/// Trust model:
/// - The holder of `AdminCap` (the SuiTrade Africa operator) registers businesses and proposes a
///   recipient. The proposed wallet must then confirm from its own address before it can receive
///   payments, so the operator cannot route a business's payments to a wallet that did not agree.
/// - The registry never holds funds. It stores addresses and flags only.
/// - Only coin types the operator allowed can be used, so a worthless coin cannot produce a
///   payment event. The off-chain asset registry must still check the type per network.
module suitrade::registry;

use std::ascii::String;
use std::type_name;
use sui::table::{Self, Table};
use suitrade::events;

/// Bumped when a package upgrade changes how the registry is used.
const VERSION: u64 = 1;
/// References are opaque ids from the API (UUIDs, 36 bytes). 64 leaves room without allowing bloat.
const MAX_REF_LENGTH: u64 = 64;

const EInvalidReference: u64 = 1;
const EBusinessExists: u64 = 2;
const EBusinessNotFound: u64 = 3;
const EBusinessInactive: u64 = 4;
const ENoRecipient: u64 = 5;
const ENotProposedRecipient: u64 = 6;
const EInvalidRecipient: u64 = 7;
const EPaused: u64 = 8;
const EPaymentRefUsed: u64 = 9;
const ECoinNotAllowed: u64 = 10;
const EWrongVersion: u64 = 11;

/// Authority to manage the registry. Keep it in a multisig or hardware-backed wallet in production.
public struct AdminCap has key, store {
    id: UID,
}

public struct Registry has key {
    id: UID,
    version: u64,
    paused: bool,
    businesses: Table<vector<u8>, Business>,
    allowed_coins: Table<String, bool>,
    used_payment_refs: Table<vector<u8>, bool>,
}

public struct Business has copy, drop, store {
    recipient: Option<address>,
    proposed_recipient: Option<address>,
    active: bool,
}

fun init(ctx: &mut TxContext) {
    transfer::share_object(new_registry(ctx));
    transfer::transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
}

fun new_registry(ctx: &mut TxContext): Registry {
    Registry {
        id: object::new(ctx),
        version: VERSION,
        paused: false,
        businesses: table::new(ctx),
        allowed_coins: table::new(ctx),
        used_payment_refs: table::new(ctx),
    }
}

// === Admin ===

/// Registers a business with a proposed recipient. Payments stay blocked until that wallet confirms.
public fun register_business(
    _: &AdminCap,
    registry: &mut Registry,
    business_ref: vector<u8>,
    proposed_recipient: address,
) {
    assert_version(registry);
    assert_reference(&business_ref);
    assert!(proposed_recipient != @0x0, EInvalidRecipient);
    assert!(!registry.businesses.contains(business_ref), EBusinessExists);
    registry.businesses.add(business_ref, Business {
        recipient: option::none(),
        proposed_recipient: option::some(proposed_recipient),
        active: true,
    });
    events::business_registered(object::id(registry), business_ref, proposed_recipient);
}

/// Proposes a new recipient. The current recipient keeps receiving until the new wallet confirms.
public fun propose_recipient(
    _: &AdminCap,
    registry: &mut Registry,
    business_ref: vector<u8>,
    proposed_recipient: address,
) {
    assert_version(registry);
    assert!(proposed_recipient != @0x0, EInvalidRecipient);
    let business = borrow_business_mut(registry, &business_ref);
    business.proposed_recipient = option::some(proposed_recipient);
    events::recipient_proposed(object::id(registry), business_ref, proposed_recipient);
}

public fun set_business_active(_: &AdminCap, registry: &mut Registry, business_ref: vector<u8>, active: bool) {
    assert_version(registry);
    let business = borrow_business_mut(registry, &business_ref);
    business.active = active;
    events::business_status_changed(object::id(registry), business_ref, active);
}

public fun allow_coin_type<T>(_: &AdminCap, registry: &mut Registry) {
    assert_version(registry);
    let coin_type = coin_type_name<T>();
    if (!registry.allowed_coins.contains(coin_type)) {
        registry.allowed_coins.add(coin_type, true);
    };
    events::coin_type_changed(object::id(registry), coin_type, true);
}

public fun disallow_coin_type<T>(_: &AdminCap, registry: &mut Registry) {
    assert_version(registry);
    let coin_type = coin_type_name<T>();
    if (registry.allowed_coins.contains(coin_type)) {
        registry.allowed_coins.remove(coin_type);
    };
    events::coin_type_changed(object::id(registry), coin_type, false);
}

/// Emergency stop for every payment through this registry.
public fun set_paused(_: &AdminCap, registry: &mut Registry, paused: bool) {
    assert_version(registry);
    registry.paused = paused;
    events::registry_pause_changed(object::id(registry), paused);
}

// === Business wallet ===

/// Called by the proposed wallet itself. The transaction sender is the proof of consent.
public fun confirm_recipient(registry: &mut Registry, business_ref: vector<u8>, ctx: &mut TxContext) {
    assert_version(registry);
    let sender = ctx.sender();
    let business = borrow_business_mut(registry, &business_ref);
    assert!(business.proposed_recipient == option::some(sender), ENotProposedRecipient);
    business.recipient = option::some(sender);
    business.proposed_recipient = option::none();
    events::recipient_confirmed(object::id(registry), business_ref, sender);
}

// === Reads ===

public fun is_paused(registry: &Registry): bool { registry.paused }

public fun version(registry: &Registry): u64 { registry.version }

public fun contains_business(registry: &Registry, business_ref: vector<u8>): bool {
    registry.businesses.contains(business_ref)
}

public fun recipient(registry: &Registry, business_ref: vector<u8>): Option<address> {
    assert!(registry.businesses.contains(business_ref), EBusinessNotFound);
    registry.businesses[business_ref].recipient
}

public fun proposed_recipient(registry: &Registry, business_ref: vector<u8>): Option<address> {
    assert!(registry.businesses.contains(business_ref), EBusinessNotFound);
    registry.businesses[business_ref].proposed_recipient
}

public fun is_active(registry: &Registry, business_ref: vector<u8>): bool {
    assert!(registry.businesses.contains(business_ref), EBusinessNotFound);
    registry.businesses[business_ref].active
}

public fun is_coin_allowed<T>(registry: &Registry): bool {
    registry.allowed_coins.contains(coin_type_name<T>())
}

public fun is_payment_ref_used(registry: &Registry, payment_ref: vector<u8>): bool {
    registry.used_payment_refs.contains(payment_ref)
}

public fun coin_type_name<T>(): String {
    type_name::with_defining_ids<T>().into_string()
}

// === Package ===

/// Checks everything a payment needs, records the payment reference, and returns the recipient.
public(package) fun authorize_payment<T>(
    registry: &mut Registry,
    business_ref: &vector<u8>,
    payment_ref: vector<u8>,
): address {
    assert_version(registry);
    assert!(!registry.paused, EPaused);
    assert_reference(&payment_ref);
    assert!(registry.allowed_coins.contains(coin_type_name<T>()), ECoinNotAllowed);
    assert!(registry.businesses.contains(*business_ref), EBusinessNotFound);
    let business = registry.businesses[*business_ref];
    assert!(business.active, EBusinessInactive);
    assert!(business.recipient.is_some(), ENoRecipient);
    assert!(!registry.used_payment_refs.contains(payment_ref), EPaymentRefUsed);
    registry.used_payment_refs.add(payment_ref, true);
    business.recipient.destroy_some()
}

public(package) fun assert_reference(reference: &vector<u8>) {
    let length = reference.length();
    assert!(length > 0 && length <= MAX_REF_LENGTH, EInvalidReference);
}

// === Internal ===

fun borrow_business_mut(registry: &mut Registry, business_ref: &vector<u8>): &mut Business {
    assert!(registry.businesses.contains(*business_ref), EBusinessNotFound);
    &mut registry.businesses[*business_ref]
}

fun assert_version(registry: &Registry) {
    assert!(registry.version == VERSION, EWrongVersion);
}

// === Tests ===

#[test_only]
public fun init_for_testing(ctx: &mut TxContext) {
    init(ctx);
}
