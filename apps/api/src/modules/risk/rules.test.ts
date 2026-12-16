import { ruleConfigurationSchemas } from "@suitrade/validation";
import { describe, expect, it } from "vitest";
import { evaluateRule, planAlerts } from "./assessment.service";
import { evaluators, type PaymentFact, type RiskContext } from "./rules";

/** Rule evaluators are pure: these tests build contexts by hand and need no database. */

const AT = new Date("2026-12-10T12:00:00.000Z");
const minutesAgo = (n: number) => new Date(AT.getTime() - n * 60_000);
const daysAgo = (n: number) => new Date(AT.getTime() - n * 24 * 60 * 60_000);

let seq = 0;
function pay(overrides: Partial<PaymentFact> = {}): PaymentFact {
  seq += 1;
  return {
    id: `p${seq}`,
    reference: `PAY-${seq}`,
    status: "CONFIRMED",
    amountBase: 1_000n,
    tokenType: "0x2::sui::SUI",
    senderAddress: "0xsender",
    invoiceId: `inv${seq}`,
    createdAt: minutesAgo(seq),
    ...overrides,
  };
}

function context(overrides: Partial<RiskContext> = {}): RiskContext {
  const current = { ...pay({ id: "current", reference: "PAY-current", createdAt: AT }), assetSupported: true, buyerCountry: "KE", network: "testnet" };
  return {
    type: "PAYMENT",
    at: AT,
    business: { id: "b1", country: "UG", verificationStatus: "APPROVED" },
    payment: current,
    settlement: null,
    payments: [current],
    settlements: [],
    auditEvents: [],
    businessScreening: null,
    walletChecks: null,
    ...overrides,
  };
}

describe("velocity and failed attempts", () => {
  it("triggers only above the configured maximum inside the window", () => {
    const payments = [pay({ createdAt: minutesAgo(5) }), pay({ createdAt: minutesAgo(10) }), pay({ createdAt: minutesAgo(90) })];
    const ctx = context();
    ctx.payments = [...ctx.payments, ...payments];
    expect(evaluators.VELOCITY(ctx, { windowMinutes: 60, maxTransactions: 3 }).outcome).toBe("NOT_TRIGGERED");
    const hit = evaluators.VELOCITY(ctx, { windowMinutes: 60, maxTransactions: 2 });
    expect(hit.outcome).toBe("TRIGGERED");
    expect(hit.evidence).toMatchObject({ payments: 3, configuredMaximum: 2 });
    expect(hit.explanation).toMatch(/Review suggested/);
    expect(hit.explanation).not.toMatch(/fraud|launder|criminal|suspicious/i);
  });

  it("counts failed payments only", () => {
    const ctx = context();
    ctx.payments = [...ctx.payments, pay({ status: "FAILED" }), pay({ status: "FAILED" }), pay({ status: "EXPIRED" })];
    expect(evaluators.FAILED_ATTEMPTS(ctx, { windowMinutes: 60, maxFailures: 1 }).outcome).toBe("TRIGGERED");
    expect(evaluators.FAILED_ATTEMPTS(ctx, { windowMinutes: 60, maxFailures: 2 }).outcome).toBe("NOT_TRIGGERED");
  });
});

describe("large amounts compared with business history", () => {
  it("is not applicable without enough history and compares exactly with bigint maths", () => {
    const ctx = context();
    ctx.payment = { ...ctx.payment!, amountBase: 5_000n };
    ctx.payments = [ctx.payment, pay({ amountBase: 1_000n, createdAt: daysAgo(1) })];
    expect(evaluators.LARGE_AMOUNT(ctx, { multiplier: 5, minimumHistory: 3, lookbackDays: 90 }).outcome).toBe("NOT_APPLICABLE");
    ctx.payments.push(pay({ amountBase: 1_000n, createdAt: daysAgo(2) }), pay({ amountBase: 1_001n, createdAt: daysAgo(3) }));
    // average 1000.33, so 5x is 5001.67: 5001 is just below (no rounding hides it), 5002 is above.
    expect(evaluators.LARGE_AMOUNT(ctx, { multiplier: 5, minimumHistory: 3, lookbackDays: 90 }).outcome).toBe("NOT_TRIGGERED");
    ctx.payment = { ...ctx.payment!, amountBase: 5_001n };
    expect(evaluators.LARGE_AMOUNT(ctx, { multiplier: 5, minimumHistory: 3, lookbackDays: 90 }).outcome).toBe("NOT_TRIGGERED");
    ctx.payment = { ...ctx.payment!, amountBase: 5_002n };
    expect(evaluators.LARGE_AMOUNT(ctx, { multiplier: 5, minimumHistory: 3, lookbackDays: 90 }).outcome).toBe("TRIGGERED");
  });

  it("ignores other assets and unconfirmed payments in the history", () => {
    const ctx = context();
    ctx.payment = { ...ctx.payment!, amountBase: 10_000n };
    ctx.payments = [ctx.payment, ...[1, 2, 3].map((n) => pay({ amountBase: 100n, tokenType: "0xother::usd::USD", createdAt: daysAgo(n) })), pay({ status: "PENDING", createdAt: daysAgo(4) })];
    expect(evaluators.LARGE_AMOUNT(ctx, { multiplier: 2, minimumHistory: 3, lookbackDays: 90 }).outcome).toBe("NOT_APPLICABLE");
  });
});

describe("duplicate transaction detection", () => {
  it("flags another confirmed payment for the same invoice", () => {
    const ctx = context();
    ctx.payments.push(pay({ invoiceId: ctx.payment!.invoiceId, senderAddress: "0xother", amountBase: 7n }));
    const result = evaluators.DUPLICATE_TRANSACTION(ctx, { windowMinutes: 60 });
    expect(result.outcome).toBe("TRIGGERED");
    expect(result.explanation).toMatch(/invoice already has another confirmed payment/);
    expect(result.explanation).toMatch(/may be a legitimate/);
  });

  it("flags the same sender, asset and amount inside the window, but not outside it or after a failure", () => {
    const ctx = context();
    ctx.payments.push(pay({ createdAt: minutesAgo(120) }), pay({ status: "FAILED", createdAt: minutesAgo(1) }));
    expect(evaluators.DUPLICATE_TRANSACTION(ctx, { windowMinutes: 60 }).outcome).toBe("NOT_TRIGGERED");
    ctx.payments.push(pay({ createdAt: minutesAgo(30) }));
    const result = evaluators.DUPLICATE_TRANSACTION(ctx, { windowMinutes: 60 });
    expect(result.outcome).toBe("TRIGGERED");
    expect(result.evidence.sameSenderAmount).toBe(1);
  });
});

describe("account changes, assets, frequency and repeated amounts", () => {
  it("counts only the configured audit actions in the window", () => {
    const ctx = context({ auditEvents: [
      { action: "wallet.create", createdAt: daysAgo(1) },
      { action: "wallet.delete", createdAt: daysAgo(2) },
      { action: "wallet.verified", createdAt: daysAgo(1) },
      { action: "wallet.create", createdAt: daysAgo(30) },
    ] });
    expect(evaluators.WALLET_CHANGES(ctx, { windowDays: 7, maxChanges: 1, actions: ["wallet.create", "wallet.delete"] }).outcome).toBe("TRIGGERED");
    expect(evaluators.WALLET_CHANGES(ctx, { windowDays: 7, maxChanges: 2, actions: ["wallet.create", "wallet.delete"] }).outcome).toBe("NOT_TRIGGERED");
    expect(evaluators.PAYOUT_DESTINATION_CHANGES(ctx, { windowDays: 7, maxChanges: 0, actions: ["payout_destination.created"] }).outcome).toBe("NOT_TRIGGERED");
  });

  it("flags an asset that is not an enabled registry entry", () => {
    const ctx = context();
    expect(evaluators.UNSUPPORTED_ASSET(ctx, {}).outcome).toBe("NOT_TRIGGERED");
    ctx.payment = { ...ctx.payment!, assetSupported: false };
    expect(evaluators.UNSUPPORTED_ASSET(ctx, {}).outcome).toBe("TRIGGERED");
  });

  it("compares payment frequency with a baseline and needs a baseline", () => {
    const ctx = context();
    ctx.payments = [...Array.from({ length: 10 }, (_, i) => pay({ createdAt: daysAgo(i % 6) }))];
    const config = { recentDays: 7, baselineDays: 28, multiplier: 4, minimumRecent: 5 };
    expect(evaluators.FREQUENCY_CHANGE(ctx, config).outcome).toBe("NOT_APPLICABLE");
    ctx.payments.push(pay({ createdAt: daysAgo(20) }), pay({ createdAt: daysAgo(25) }));
    // 10 in 7 days vs 2 in 28 days: 10*28=280 >= 4*2*7=56
    expect(evaluators.FREQUENCY_CHANGE(ctx, config).outcome).toBe("TRIGGERED");
    ctx.payments.push(...Array.from({ length: 20 }, (_, i) => pay({ createdAt: daysAgo(8 + i) })));
    expect(evaluators.FREQUENCY_CHANGE(ctx, config).outcome).toBe("NOT_TRIGGERED");
  });

  it("flags the same amount repeated at the configured review threshold", () => {
    const ctx = context();
    ctx.payments.push(pay({ createdAt: daysAgo(1) }), pay({ createdAt: daysAgo(2) }));
    expect(evaluators.REPEATED_AMOUNT(ctx, { windowDays: 7, minOccurrences: 3 }).outcome).toBe("TRIGGERED");
    expect(evaluators.REPEATED_AMOUNT(ctx, { windowDays: 7, minOccurrences: 4 }).outcome).toBe("NOT_TRIGGERED");
  });

  it("flags unexpected settlement volume and a new payout currency after enough history", () => {
    const current = { id: "s-now", payoutCurrency: "KES", createdAt: AT };
    const ctx = context({ type: "PAYOUT", payment: null, settlement: current, settlements: [current, ...[1, 2, 3].map((n) => ({ id: `s${n}`, payoutCurrency: "UGX", createdAt: daysAgo(n) }))] });
    const result = evaluators.UNEXPECTED_SETTLEMENT(ctx, { maxSettlementsPerDay: 5, flagNewPayoutCurrency: true, minimumHistory: 3 });
    expect(result.outcome).toBe("TRIGGERED");
    expect(result.evidence.newPayoutCurrency).toBe(true);
    expect(evaluators.UNEXPECTED_SETTLEMENT(ctx, { maxSettlementsPerDay: 5, flagNewPayoutCurrency: true, minimumHistory: 4 }).outcome).toBe("NOT_TRIGGERED");
  });
});

describe("profile, country, wallet and screening rules", () => {
  it("country review list does nothing until configured", () => {
    const ctx = context();
    expect(evaluators.COUNTRY_RISK(ctx, { countries: [], source: "Not configured" }).outcome).toBe("NOT_APPLICABLE");
    const hit = evaluators.COUNTRY_RISK(ctx, { countries: ["KE"], source: "Compliance memo 1" });
    expect(hit.outcome).toBe("TRIGGERED");
    expect(hit.explanation).toMatch(/platform policy, not a finding/);
  });

  it("never treats a missing or unavailable wallet check as clean", () => {
    const check = { id: "c1", checkType: "WALLET_RISK" as const, simulated: true, summary: "x" };
    expect(evaluators.WALLET_RISK(context({ walletChecks: [] }), {}).outcome).toBe("UNAVAILABLE");
    expect(evaluators.WALLET_RISK(context({ walletChecks: [{ ...check, outcome: "UNAVAILABLE", reviewDecision: null }] }), {}).outcome).toBe("UNAVAILABLE");
    expect(evaluators.WALLET_RISK(context({ walletChecks: [{ ...check, outcome: "INCONCLUSIVE", reviewDecision: null }] }), {}).outcome).toBe("UNAVAILABLE");
    expect(evaluators.WALLET_RISK(context({ walletChecks: [{ ...check, outcome: "CLEAR", reviewDecision: null }] }), {}).outcome).toBe("NOT_TRIGGERED");
    const flagged = evaluators.WALLET_RISK(context({ walletChecks: [{ ...check, outcome: "POTENTIAL_MATCH", reviewDecision: null }] }), {});
    expect(flagged.outcome).toBe("TRIGGERED");
    expect(flagged.explanation).toMatch(/SIMULATED/);
    expect(evaluators.WALLET_RISK(context({ walletChecks: [{ ...check, outcome: "POTENTIAL_MATCH", reviewDecision: "FALSE_POSITIVE" }] }), {}).outcome).toBe("NOT_TRIGGERED");
  });

  it("distinguishes a potential match from a confirmed one and accepts reviewer false positives", () => {
    const base = { id: "s1", checkType: "SANCTIONS" as const, simulated: false, summary: "Potential match reported" };
    expect(evaluators.SCREENING(context(), {}).outcome).toBe("UNAVAILABLE");
    const potential = evaluators.SCREENING(context({ businessScreening: { ...base, outcome: "POTENTIAL_MATCH", reviewDecision: null } }), {});
    expect(potential.outcome).toBe("TRIGGERED");
    expect(potential.explanation).toMatch(/not a confirmed match/);
    const confirmed = evaluators.SCREENING(context({ businessScreening: { ...base, outcome: "POTENTIAL_MATCH", reviewDecision: "CONFIRMED_MATCH" } }), {});
    expect(confirmed.explanation).toMatch(/reviewer confirmed/);
    expect(evaluators.SCREENING(context({ businessScreening: { ...base, outcome: "POTENTIAL_MATCH", reviewDecision: "FALSE_POSITIVE" } }), {}).outcome).toBe("NOT_TRIGGERED");
    expect(evaluators.SCREENING(context({ businessScreening: { ...base, outcome: "UNAVAILABLE", reviewDecision: null } }), {}).outcome).toBe("UNAVAILABLE");
  });
});

describe("threshold configuration and alert planning", () => {
  const rule = { id: "r1", ruleName: "Velocity", ruleType: "VELOCITY", severity: "MEDIUM", scoreWeight: 20, version: 3 };

  it("records rule id, version and weight on each factor, and reports invalid configuration instead of guessing", () => {
    const ctx = context();
    const factor = evaluateRule({ ...rule, configuration: { windowMinutes: 60, maxTransactions: 0 } }, ctx);
    expect(factor).toMatchObject({ ruleId: "r1", ruleVersion: 3, outcome: "UNAVAILABLE", points: 0 });
    const ok = evaluateRule({ ...rule, configuration: { windowMinutes: 60, maxTransactions: 0 + 1 } }, { ...ctx, payments: [ctx.payment!, pay({ createdAt: minutesAgo(1) })] });
    expect(ok).toMatchObject({ outcome: "TRIGGERED", points: 20 });
  });

  it("rejects out-of-range or unknown configuration keys", () => {
    expect(ruleConfigurationSchemas.VELOCITY.safeParse({ windowMinutes: 0, maxTransactions: 5 }).success).toBe(false);
    expect(ruleConfigurationSchemas.VELOCITY.safeParse({ windowMinutes: 60, maxTransactions: 5, extra: 1 }).success).toBe(false);
    expect(ruleConfigurationSchemas.LARGE_AMOUNT.safeParse({ multiplier: 1, minimumHistory: 5, lookbackDays: 30 }).success).toBe(false);
    expect(ruleConfigurationSchemas.FREQUENCY_CHANGE.safeParse({ recentDays: 30, baselineDays: 10, multiplier: 3, minimumRecent: 2 }).success).toBe(false);
    expect(ruleConfigurationSchemas.COUNTRY_RISK.safeParse({ countries: ["Uganda"], source: "x" }).success).toBe(false);
  });

  it("raises alerts at the minimum severity, scopes business rules to the business, and adds a combined alert when quiet rules add up", () => {
    const factor = (ruleType: string, severity: string, points: number) => ({
      ruleId: `r-${ruleType}`, ruleName: ruleType, ruleType, ruleVersion: 1, outcome: "TRIGGERED", severity, points, explanation: "x", evidence: {},
    }) as never;
    const subject = { key: "payment:p1", businessKey: "business:b1", paymentId: "p1", settlementId: null };
    const policy = { alertMinimumSeverity: "MEDIUM" as const, payoutHoldLevels: ["HIGH", "CRITICAL"] as const };
    const alerts = planAlerts([factor("VELOCITY", "MEDIUM", 20), factor("VERIFICATION_STATUS", "MEDIUM", 20), factor("REPEATED_AMOUNT", "LOW", 10)], "HIGH", subject, policy);
    expect(alerts.map((alert) => alert.alertType)).toEqual(["VELOCITY", "VERIFICATION_STATUS", "COMBINED_SCORE"]);
    expect(alerts[0]).toMatchObject({ dedupeKey: "r-VELOCITY:payment:p1", paymentId: "p1" });
    expect(alerts[1]).toMatchObject({ dedupeKey: "r-VERIFICATION_STATUS:business:b1", paymentId: null });
    expect(alerts[2]).toMatchObject({ severity: "HIGH", dedupeKey: "combined:payment:p1" });
    expect(planAlerts([factor("REPEATED_AMOUNT", "LOW", 10)], "LOW", subject, policy)).toEqual([]);
  });
});
