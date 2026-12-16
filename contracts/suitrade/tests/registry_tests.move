#[test_only]
module suitrade::registry_tests;

use sui::test_scenario as ts;
use suitrade::registry::{Self, AdminCap, Registry};

const ADMIN: address = @0xA;
const WALLET: address = @0xB0B;

#[test]
fun publishing_shares_an_unpaused_registry_and_gives_the_cap_to_the_publisher() {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    assert!(ts::has_most_recent_for_sender<AdminCap>(&scenario));
    let reg = scenario.take_shared<Registry>();
    assert!(!reg.is_paused());
    assert!(reg.version() == 1);
    assert!(!reg.contains_business(b"anything"));
    ts::return_shared(reg);
    scenario.end();
}

#[test, expected_failure(abort_code = registry::EBusinessExists)]
fun rejects_a_duplicate_business() {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    let cap = scenario.take_from_sender<AdminCap>();
    let mut reg = scenario.take_shared<Registry>();
    registry::register_business(&cap, &mut reg, b"business-1", WALLET);
    registry::register_business(&cap, &mut reg, b"business-1", WALLET);
    abort 0
}

#[test, expected_failure(abort_code = registry::EInvalidRecipient)]
fun rejects_the_zero_address() {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    let cap = scenario.take_from_sender<AdminCap>();
    let mut reg = scenario.take_shared<Registry>();
    registry::register_business(&cap, &mut reg, b"business-1", @0x0);
    abort 0
}

#[test, expected_failure(abort_code = registry::EInvalidReference)]
fun rejects_an_oversized_reference() {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    let cap = scenario.take_from_sender<AdminCap>();
    let mut reg = scenario.take_shared<Registry>();
    let mut reference = vector[];
    65u64.do!(|_| reference.push_back(0x61));
    registry::register_business(&cap, &mut reg, reference, WALLET);
    abort 0
}

#[test]
fun pause_and_resume() {
    let mut scenario = ts::begin(ADMIN);
    registry::init_for_testing(scenario.ctx());
    scenario.next_tx(ADMIN);
    let cap = scenario.take_from_sender<AdminCap>();
    let mut reg = scenario.take_shared<Registry>();
    registry::set_paused(&cap, &mut reg, true);
    assert!(reg.is_paused());
    registry::set_paused(&cap, &mut reg, false);
    assert!(!reg.is_paused());
    ts::return_shared(reg);
    scenario.return_to_sender(cap);
    scenario.end();
}
