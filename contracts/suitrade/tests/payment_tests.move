#[test_only]
module suitrade::payment_tests;

use sui::clock;
use sui::coin::{Self, Coin};
use sui::test_scenario::{Self as ts, Scenario};
use suitrade::payment;
use suitrade::registry::{Self, AdminCap, Registry};

const ADMIN: address = @0xA;
const BUSINESS_WALLET: address = @0xB0B;
const PAYER: address = @0xCAFE;
const ATTACKER: address = @0xBAD;

public struct TEST_USD has drop {}
public struct JUNK has drop {}

fun business(): vector<u8> { b"5b1d7c1e-8a7e-4bb4-9c0e-2b7f0f7a1a01" }
fun invoice(): vector<u8> { b"0d6f7f3e-1b2c-4e1a-9f51-6a0c2f1d9e02" }
fun intent(): vector<u8> { b"8e9a3c4d-5f60-4a71-8b92-0c1d2e3f4a03" }

/// Publishes, allows TEST_USD, registers the business and confirms its wallet.
fun setup(): Scenario {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    {
        let cap = scenario.take_from_sender<AdminCap>();
        let mut reg = scenario.take_shared<Registry>();
        registry::allow_coin_type<TEST_USD>(&cap, &mut reg);
        registry::register_business(&cap, &mut reg, business(), BUSINESS_WALLET);
        ts::return_shared(reg);
        scenario.return_to_sender(cap);
    };
    scenario.next_tx(BUSINESS_WALLET);
    {
        let mut reg = scenario.take_shared<Registry>();
        registry::confirm_recipient(&mut reg, business(), scenario.ctx());
        ts::return_shared(reg);
    };
    scenario
}

fun pay<T>(scenario: &mut Scenario, amount: u64, expected: u64, payment_ref: vector<u8>) {
    scenario.next_tx(PAYER);
    let mut reg = scenario.take_shared<Registry>();
    let clock = clock::create_for_testing(scenario.ctx());
    let coin = coin::mint_for_testing<T>(amount, scenario.ctx());
    payment::pay_invoice(&mut reg, business(), invoice(), payment_ref, coin, expected, &clock, scenario.ctx());
    clock.destroy_for_testing();
    ts::return_shared(reg);
}

#[test]
fun pays_the_confirmed_wallet_directly() {
    let mut scenario = setup();
    pay<TEST_USD>(&mut scenario, 1_500_000, 1_500_000, intent());
    let effects = scenario.next_tx(ADMIN);
    assert!(effects.num_user_events() == 1);
    let received = scenario.take_from_address<Coin<TEST_USD>>(BUSINESS_WALLET);
    assert!(received.value() == 1_500_000);
    ts::return_to_address(BUSINESS_WALLET, received);
    let reg = scenario.take_shared<Registry>();
    assert!(reg.is_payment_ref_used(intent()));
    ts::return_shared(reg);
    scenario.end();
}

#[test, expected_failure(abort_code = registry::EPaymentRefUsed)]
fun rejects_a_replayed_payment_reference() {
    let mut scenario = setup();
    pay<TEST_USD>(&mut scenario, 100, 100, intent());
    pay<TEST_USD>(&mut scenario, 100, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = payment::EAmountMismatch)]
fun rejects_an_underpayment() {
    let mut scenario = setup();
    pay<TEST_USD>(&mut scenario, 99, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = payment::EAmountMismatch)]
fun rejects_an_overpayment() {
    let mut scenario = setup();
    pay<TEST_USD>(&mut scenario, 101, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = payment::EZeroAmount)]
fun rejects_a_zero_payment() {
    let mut scenario = setup();
    pay<TEST_USD>(&mut scenario, 0, 0, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = registry::ECoinNotAllowed)]
fun rejects_a_coin_type_that_is_not_allowed() {
    let mut scenario = setup();
    pay<JUNK>(&mut scenario, 100, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = registry::ECoinNotAllowed)]
fun rejects_a_coin_type_after_it_is_disallowed() {
    let mut scenario = setup();
    scenario.next_tx(ADMIN);
    {
        let cap = scenario.take_from_sender<AdminCap>();
        let mut reg = scenario.take_shared<Registry>();
        registry::disallow_coin_type<TEST_USD>(&cap, &mut reg);
        assert!(!reg.is_coin_allowed<TEST_USD>());
        ts::return_shared(reg);
        scenario.return_to_sender(cap);
    };
    pay<TEST_USD>(&mut scenario, 100, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = registry::EPaused)]
fun rejects_payments_while_paused() {
    let mut scenario = setup();
    scenario.next_tx(ADMIN);
    {
        let cap = scenario.take_from_sender<AdminCap>();
        let mut reg = scenario.take_shared<Registry>();
        registry::set_paused(&cap, &mut reg, true);
        ts::return_shared(reg);
        scenario.return_to_sender(cap);
    };
    pay<TEST_USD>(&mut scenario, 100, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = registry::EBusinessInactive)]
fun rejects_payments_to_a_deactivated_business() {
    let mut scenario = setup();
    scenario.next_tx(ADMIN);
    {
        let cap = scenario.take_from_sender<AdminCap>();
        let mut reg = scenario.take_shared<Registry>();
        registry::set_business_active(&cap, &mut reg, business(), false);
        ts::return_shared(reg);
        scenario.return_to_sender(cap);
    };
    pay<TEST_USD>(&mut scenario, 100, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = registry::EInvalidReference)]
fun rejects_an_empty_invoice_reference() {
    let mut scenario = setup();
    scenario.next_tx(PAYER);
    let mut reg = scenario.take_shared<Registry>();
    let clock = clock::create_for_testing(scenario.ctx());
    let coin = coin::mint_for_testing<TEST_USD>(100, scenario.ctx());
    payment::pay_invoice(&mut reg, business(), b"", intent(), coin, 100, &clock, scenario.ctx());
    abort 0
}

#[test, expected_failure(abort_code = registry::EBusinessNotFound)]
fun rejects_an_unknown_business() {
    let mut scenario = setup();
    scenario.next_tx(PAYER);
    let mut reg = scenario.take_shared<Registry>();
    let clock = clock::create_for_testing(scenario.ctx());
    let coin = coin::mint_for_testing<TEST_USD>(100, scenario.ctx());
    payment::pay_invoice(&mut reg, b"unknown", invoice(), intent(), coin, 100, &clock, scenario.ctx());
    abort 0
}

#[test, expected_failure(abort_code = registry::ENoRecipient)]
fun blocks_payments_until_the_wallet_confirms() {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    {
        let cap = scenario.take_from_sender<AdminCap>();
        let mut reg = scenario.take_shared<Registry>();
        registry::allow_coin_type<TEST_USD>(&cap, &mut reg);
        registry::register_business(&cap, &mut reg, business(), BUSINESS_WALLET);
        ts::return_shared(reg);
        scenario.return_to_sender(cap);
    };
    pay<TEST_USD>(&mut scenario, 100, 100, intent());
    scenario.end();
}

#[test, expected_failure(abort_code = registry::ENotProposedRecipient)]
fun only_the_proposed_wallet_can_confirm() {
    let mut scenario = setup();
    scenario.next_tx(ATTACKER);
    let mut reg = scenario.take_shared<Registry>();
    registry::confirm_recipient(&mut reg, business(), scenario.ctx());
    abort 0
}

#[test]
fun a_new_recipient_takes_over_only_after_confirming() {
    let new_wallet = @0xB0B2;
    let mut scenario = setup();
    scenario.next_tx(ADMIN);
    {
        let cap = scenario.take_from_sender<AdminCap>();
        let mut reg = scenario.take_shared<Registry>();
        registry::propose_recipient(&cap, &mut reg, business(), new_wallet);
        assert!(reg.recipient(business()) == option::some(BUSINESS_WALLET));
        assert!(reg.proposed_recipient(business()) == option::some(new_wallet));
        ts::return_shared(reg);
        scenario.return_to_sender(cap);
    };
    pay<TEST_USD>(&mut scenario, 100, 100, b"first-payment");
    scenario.next_tx(new_wallet);
    {
        let mut reg = scenario.take_shared<Registry>();
        registry::confirm_recipient(&mut reg, business(), scenario.ctx());
        assert!(reg.recipient(business()) == option::some(new_wallet));
        assert!(reg.proposed_recipient(business()).is_none());
        ts::return_shared(reg);
    };
    pay<TEST_USD>(&mut scenario, 200, 200, b"second-payment");
    scenario.next_tx(ADMIN);
    let old = scenario.take_from_address<Coin<TEST_USD>>(BUSINESS_WALLET);
    let fresh = scenario.take_from_address<Coin<TEST_USD>>(new_wallet);
    assert!(old.value() == 100 && fresh.value() == 200);
    ts::return_to_address(BUSINESS_WALLET, old);
    ts::return_to_address(new_wallet, fresh);
    scenario.end();
}
