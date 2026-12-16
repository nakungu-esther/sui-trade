import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { env } from "../../config/env";
import { NotConfiguredScreeningProvider, setComplianceProviders } from "../../lib/compliance/providers";
import { MockScreeningProvider } from "../../lib/compliance/mock-screening";
import { prisma } from "../../lib/prisma";
import { MockWalletRiskProvider, NotConfiguredWalletRiskProvider, setWalletRiskProvider } from "../../lib/risk/wallet-risk-provider";
import { createBusiness, createInvoice, createPayment, registerAgent } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { drainNotificationEvents } from "../notifications/events";
import { requestSettlement, submitSettlement } from "../settlements/settlement.service";
import { assessPayment } from "./assessment.service";
import { runRiskReviewSweep } from "./case.service";
import { authorizePayout } from "./payout-gate";
import { screenBusinessAndOwners } from "./screening.service";

const app = createApp();
const META = { ipAddress: null, userAgent: null };
type Agent = Awaited<ReturnType<typeof registerAgent>>;

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  setComplianceProviders({ screening: new MockScreeningProvider() });
  setWalletRiskProvider(new MockWalletRiskProvider());
  env.risk.payoutHoldLevels = ["HIGH", "CRITICAL"];
  env.risk.requireScreeningForPayout = true;
});

async function person(name: string, role: "USER" | "RISK_REVIEWER" | "PLATFORM_ADMIN" = "USER") {
  const agent = await registerAgent(app, name);
  if (role !== "USER") await prisma.user.update({ where: { id: agent.userId }, data: { platformRole: role } });
  return agent;
}

async function merchant(name = "Nakato Exports", options: { approved?: boolean } = {}) {
  const owner = await person("Amina Nakato");
  const business = await createBusiness(owner.userId, name);
  if (options.approved) await prisma.business.update({ where: { id: business.id }, data: { verificationStatus: "APPROVED" } });
  return { owner, business };
}

const post = (who: Agent, path: string, body: unknown = {}) => who.agent.post(path).set("x-csrf-token", who.csrf).send(body as object);
const patch = (who: Agent, path: string, body: unknown) => who.agent.patch(path).set("x-csrf-token", who.csrf).send(body as object);

async function supportedSuiPayment(businessId: string, overrides: Parameters<typeof createPayment>[2] = {}) {
  const invoice = await createInvoice(businessId);
  const payment = await createPayment(businessId, invoice.id, { amount: 4_000_000_000n, expected: 4_000_000_000n, ...overrides });
  const asset =
    (await prisma.supportedAsset.findFirst({ where: { tokenType: "0x2::sui::SUI", network: "testnet" } })) ??
    (await prisma.supportedAsset.create({ data: { symbol: "SUI", tokenType: "0x2::sui::SUI", network: "testnet", decimals: 9, currencyCode: "SUI" } }));
  await prisma.paymentIntent.update({ where: { id: payment.paymentIntentId }, data: { supportedAssetId: asset.id } });
  return payment;
}

async function notificationTypes(userId: string) {
  await drainNotificationEvents();
  return (await prisma.notification.findMany({ where: { userId } })).map((row) => row.type);
}

describe("screening and wallet risk providers", () => {
  it("records simulated potential and inconclusive results, raises a critical review alert, and notifies reviewers only", async () => {
    const { owner, business } = await merchant("MOCK-MATCH Traders");
    await prisma.businessOwner.create({ data: { businessId: business.id, fullName: "MOCK-INCONCLUSIVE Person", roles: ["DIRECTOR"], isBeneficialOwner: true } });
    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const screened = await post(reviewer, `/api/admin/screening/businesses/${business.id}`);
    expect(screened.status).toBe(201);
    const [businessResult, ownerResult] = screened.body.data.results;
    expect(businessResult).toMatchObject({ subjectType: "BUSINESS", outcome: "POTENTIAL_MATCH", simulated: true, provider: "mock-screening", reviewDecision: null });
    expect(businessResult.providerReference).toMatch(/^MOCK-SCREEN-/);
    expect(businessResult.details.matches[0].listName).toMatch(/SIMULATED TEST LIST/);
    expect(ownerResult).toMatchObject({ subjectType: "BENEFICIAL_OWNER", outcome: "INCONCLUSIVE", simulated: true });

    const alert = await prisma.riskAlert.findFirstOrThrow({ where: { businessId: business.id, alertType: "SCREENING" } });
    expect(alert).toMatchObject({ severity: "CRITICAL", status: "OPEN", screeningResultId: businessResult.id });
    expect(alert.description).toMatch(/not a confirmed match/);
    expect(await notificationTypes(reviewer.userId)).toContain("risk.critical_alert");
    expect(await notificationTypes(owner.userId)).not.toContain("risk.critical_alert");

    // Names stay out of the audit log.
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "screening.business_screened" } });
    expect(JSON.stringify(audit.metadata)).not.toMatch(/MOCK-MATCH|MOCK-INCONCLUSIVE/);

    // Only a reviewer confirms a match, once.
    const confirm = await post(reviewer, `/api/admin/screening/results/${businessResult.id}/review`, { decision: "CONFIRMED_MATCH", reason: "Confirmed in simulated review" });
    expect(confirm.status).toBe(200);
    expect(confirm.body.data.result.reviewDecision).toBe("CONFIRMED_MATCH");
    const again = await post(reviewer, `/api/admin/screening/results/${businessResult.id}/review`, { decision: "FALSE_POSITIVE", reason: "Changing my mind now" });
    expect(again.body.error.code).toBe("ALREADY_REVIEWED");
    await expect(prisma.screeningResult.delete({ where: { id: businessResult.id } })).rejects.toThrow();
  });

  it("records unavailable providers as UNAVAILABLE, never as clear", async () => {
    const { business } = await merchant("Plain Traders");
    setComplianceProviders({ screening: new NotConfiguredScreeningProvider() });
    const [notConfigured] = await screenBusinessAndOwners(business.id, null);
    expect(notConfigured).toMatchObject({ outcome: "UNAVAILABLE", providerReference: null, provider: "not-configured" });

    setComplianceProviders({ screening: new MockScreeningProvider() });
    await prisma.business.update({ where: { id: business.id }, data: { legalName: "MOCK-UNAVAILABLE Traders" } });
    const [failed] = await screenBusinessAndOwners(business.id, null);
    expect(failed).toMatchObject({ outcome: "UNAVAILABLE", summary: "The provider could not be reached" });

    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const wallet = await post(reviewer, "/api/admin/screening/wallets", { walletAddress: `0x${"ab".repeat(30)}fa11`, network: "testnet" });
    expect(wallet.status).toBe(201);
    expect(wallet.body.data.results.map((row: { outcome: string }) => row.outcome)).toEqual(["UNAVAILABLE", "UNAVAILABLE"]);
    // A bad marker on a known wallet links to its business and raises a wallet alert.
    const flaggedAddress = `0x${"ab".repeat(30)}bad0`;
    await prisma.wallet.create({ data: { businessId: business.id, walletAddress: flaggedAddress, network: "testnet" } });
    const flagged = await post(reviewer, "/api/admin/screening/wallets", { walletAddress: flaggedAddress, network: "testnet" });
    expect(flagged.body.data.results.map((row: { outcome: string }) => row.outcome)).toEqual(["POTENTIAL_MATCH", "POTENTIAL_MATCH"]);
    expect(await prisma.riskAlert.count({ where: { businessId: business.id, alertType: "WALLET_RISK" } })).toBe(1);
  });

  it("marks a payment assessment PENDING with incomplete checks when wallet risk is unavailable", async () => {
    const { business } = await merchant("Calm Traders", { approved: true });
    await screenBusinessAndOwners(business.id, null);
    setWalletRiskProvider(new NotConfiguredWalletRiskProvider());
    const payment = await supportedSuiPayment(business.id);
    const assessment = await assessPayment(payment.id);
    expect(assessment.assessmentStatus).toBe("PENDING");
    expect(assessment.incompleteChecks).toEqual([expect.stringMatching(/^Wallet risk indicators: Wallet check could not complete/)]);
    const factors = assessment.riskFactors as Array<{ ruleType: string; outcome: string }>;
    expect(factors.find((factor) => factor.ruleType === "WALLET_RISK")?.outcome).toBe("UNAVAILABLE");
    const stored = await prisma.screeningResult.findFirstOrThrow({ where: { paymentId: payment.id, checkType: "WALLET_RISK" } });
    expect(stored.outcome).toBe("UNAVAILABLE");
    // The payment itself is untouched: risk assessment never changes blockchain verification.
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("CONFIRMED");
  });
});

describe("transaction monitoring", () => {
  it("flags velocity and duplicates, keeps assessments immutable, and does not duplicate open alerts on reassessment", async () => {
    const { business } = await merchant("Busy Traders", { approved: true });
    await screenBusinessAndOwners(business.id, null);
    const payments = [];
    for (let i = 0; i < 11; i += 1) payments.push(await supportedSuiPayment(business.id));
    const last = payments[payments.length - 1]!;
    const assessment = await assessPayment(last.id);
    expect(assessment.assessmentStatus).toBe("FLAGGED");
    const factors = assessment.riskFactors as Array<{ ruleType: string; outcome: string; points: number; ruleVersion: number }>;
    expect(factors.find((factor) => factor.ruleType === "VELOCITY")).toMatchObject({ outcome: "TRIGGERED", points: 20, ruleVersion: 1 });
    expect(factors.find((factor) => factor.ruleType === "DUPLICATE_TRANSACTION")?.outcome).toBe("TRIGGERED");
    expect(factors.find((factor) => factor.ruleType === "REPEATED_AMOUNT")?.outcome).toBe("TRIGGERED");
    expect(assessment.riskScore).toBe(50);
    expect(assessment.riskLevel).toBe("HIGH");
    const alerts = await prisma.riskAlert.findMany({ where: { assessmentId: assessment.id }, orderBy: { alertType: "asc" } });
    expect(alerts.map((alert) => alert.alertType)).toEqual(["COMBINED_SCORE", "DUPLICATE_TRANSACTION", "VELOCITY"]);

    await expect(prisma.riskAssessment.update({ where: { id: assessment.id }, data: { riskScore: 0 } })).rejects.toThrow();
    await expect(prisma.riskAssessment.delete({ where: { id: assessment.id } })).rejects.toThrow();

    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const short = await post(reviewer, `/api/admin/risk/assessments/${assessment.id}/reassess`, { reason: "short" });
    expect(short.status).toBe(422);
    const again = await post(reviewer, `/api/admin/risk/assessments/${assessment.id}/reassess`, { reason: "Recheck after the merchant explained the batch" });
    expect(again.status).toBe(201);
    expect(again.body.data.assessment).toMatchObject({ supersedesId: assessment.id, triggeredBy: "REVIEWER", riskScore: 50 });
    expect(await prisma.riskAlert.count({ where: { businessId: business.id, status: "OPEN" } })).toBe(3);
    expect((await prisma.riskAssessment.findUniqueOrThrow({ where: { id: assessment.id } })).riskScore).toBe(50);

    const byReference = await reviewer.agent.get(`/api/admin/risk/alerts?reference=${encodeURIComponent(last.reference)}`);
    expect(byReference.body.data.alerts.map((row: { alertType: string }) => row.alertType).sort()).toEqual(["COMBINED_SCORE", "DUPLICATE_TRANSACTION", "VELOCITY"]);
    const history = await reviewer.agent.get(`/api/admin/risk/assessments?businessId=${business.id}&assessmentType=PAYMENT&riskLevel=HIGH`);
    expect(history.body.data.assessments).toHaveLength(2);
  });
});

describe("access control and business isolation", () => {
  it("keeps risk data away from merchants and from reviewers who belong to the business", async () => {
    const { owner, business } = await merchant("MOCK-MATCH Isolated");
    await screenBusinessAndOwners(business.id, null);
    const { assessBusiness } = await import("./assessment.service");
    await assessBusiness(business.id);
    const alert = await prisma.riskAlert.findFirstOrThrow({ where: { businessId: business.id } });

    expect((await owner.agent.get("/api/admin/risk/alerts")).status).toBe(403);
    expect((await owner.agent.get("/api/admin/risk/summary")).status).toBe(403);
    expect((await owner.agent.get("/api/admin/screening/results")).status).toBe(403);
    expect((await post(owner, `/api/admin/screening/businesses/${business.id}`)).status).toBe(403);

    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const listed = await reviewer.agent.get("/api/admin/risk/alerts");
    expect(listed.body.data.alerts.map((row: { id: string }) => row.id)).toContain(alert.id);

    const insider = await person("Insider Reviewer", "RISK_REVIEWER");
    await prisma.businessMember.create({ data: { businessId: business.id, userId: insider.userId, role: "FINANCE_OFFICER" } });
    expect((await insider.agent.get("/api/admin/risk/alerts")).body.data.alerts).toEqual([]);
    expect((await insider.agent.get("/api/admin/screening/results")).body.data.results).toEqual([]);
    const conflict = await insider.agent.get(`/api/admin/risk/alerts/${alert.id}`);
    expect(conflict.status).toBe(403);
    expect(conflict.body.error.code).toBe("REVIEWER_CONFLICT");
    expect((await post(insider, "/api/admin/risk/cases", { alertId: alert.id })).body.error.code).toBe("REVIEWER_CONFLICT");

    // Viewing an alert is logged.
    expect((await reviewer.agent.get(`/api/admin/risk/alerts/${alert.id}`)).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "risk.alert_viewed", actorUserId: reviewer.userId } })).toBe(1);
  });

  it("lets only platform administrators change rules, validates configuration, and audits before and after", async () => {
    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const adminUser = await person("Platform Admin", "PLATFORM_ADMIN");
    const rules = await reviewer.agent.get("/api/admin/risk/rules");
    expect(rules.status).toBe(200);
    const velocity = rules.body.data.rules.find((rule: { ruleType: string }) => rule.ruleType === "VELOCITY");
    expect(velocity.appliesTo).toEqual(["PAYMENT"]);

    expect((await patch(reviewer, `/api/admin/risk/rules/${velocity.id}`, { scoreWeight: 0, reason: "Turn it down please" })).status).toBe(403);
    const invalid = await patch(adminUser, `/api/admin/risk/rules/${velocity.id}`, { configuration: { windowMinutes: 60, maxTransactions: -1 }, reason: "Tune the velocity rule" });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe("INVALID_RULE_CONFIGURATION");
    const missingReason = await patch(adminUser, `/api/admin/risk/rules/${velocity.id}`, { scoreWeight: 30 });
    expect(missingReason.status).toBe(422);

    const updated = await patch(adminUser, `/api/admin/risk/rules/${velocity.id}`, { configuration: { windowMinutes: 30, maxTransactions: 5 }, reason: "Tune the velocity rule" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.rule).toMatchObject({ version: 2, configuration: { windowMinutes: 30, maxTransactions: 5 } });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "risk.rule_updated", entityId: velocity.id } });
    expect(audit.metadata).toMatchObject({ before: { version: 1, configuration: { maxTransactions: 10 } }, after: { version: 2 }, reason: "Tune the velocity rule" });

    const disabled = await post(adminUser, `/api/admin/risk/rules/${velocity.id}/disable`, { reason: "Too noisy during the pilot" });
    expect(disabled.body.data.rule.enabled).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "risk.rule_disabled" } })).toBe(1);
    await expect(prisma.riskRule.delete({ where: { id: velocity.id } })).rejects.toThrow();

    const created = await post(adminUser, "/api/admin/risk/rules", {
      ruleName: "Review list pilot",
      description: "Pilot country list chosen by compliance.",
      ruleType: "COUNTRY_RISK",
      configuration: { countries: ["ug"], source: "Compliance memo 2026-12" },
      severity: "HIGH",
      scoreWeight: 30,
      reason: "Start the country review pilot",
    });
    expect(created.status).toBe(201);
    expect(created.body.data.rule.configuration.countries).toEqual(["UG"]);
  });
});

describe("case workflow", () => {
  async function velocityAlert() {
    const { business } = await merchant("Busy Traders", { approved: true });
    await screenBusinessAndOwners(business.id, null);
    let last;
    for (let i = 0; i < 11; i += 1) last = await supportedSuiPayment(business.id, { amount: BigInt(1_000_000_000 + i) });
    const assessment = await assessPayment(last!.id);
    const alert = await prisma.riskAlert.findFirstOrThrow({ where: { assessmentId: assessment.id, alertType: "VELOCITY" } });
    return { business, assessment, alert };
  }

  it("moves through review, escalation and resolution with reasons, permissions and immutable history", async () => {
    const { assessment, alert } = await velocityAlert();
    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const adminUser = await person("Platform Admin", "PLATFORM_ADMIN");

    const opened = await post(reviewer, "/api/admin/risk/cases", { alertId: alert.id, notes: "Looking at the batch" });
    expect(opened.status).toBe(201);
    const caseId = opened.body.data.case.id as string;
    expect(opened.body.data.case).toMatchObject({ caseStatus: "UNDER_REVIEW", assignedReviewer: { id: reviewer.userId }, overdue: false });
    expect((await prisma.riskAlert.findUniqueOrThrow({ where: { id: alert.id } })).status).toBe("UNDER_REVIEW");
    expect((await prisma.riskAssessment.findUniqueOrThrow({ where: { id: assessment.id } })).assessmentStatus).toBe("UNDER_REVIEW");
    expect((await post(reviewer, "/api/admin/risk/cases", { alertId: alert.id })).body.error.code).toBe("ALERT_NOT_OPEN");

    expect((await patch(reviewer, `/api/admin/risk/cases/${caseId}`, { status: "ESCALATED" })).status).toBe(422);
    expect((await patch(reviewer, `/api/admin/risk/cases/${caseId}`, { status: "CLOSED", reason: "Nothing more to do here" })).body.error.code).toBe("INVALID_CASE_TRANSITION");
    const escalated = await patch(reviewer, `/api/admin/risk/cases/${caseId}`, { status: "ESCALATED", reason: "Needs an administrator decision" });
    expect(escalated.body.data.case.caseStatus).toBe("ESCALATED");
    expect(await notificationTypes(adminUser.userId)).toContain("risk.case_escalated");

    const blocked = await post(reviewer, `/api/admin/risk/cases/${caseId}/resolve`, { decision: "CLEARED", reason: "Looks like a payroll batch" });
    expect(blocked.status).toBe(403);
    expect((await post(adminUser, `/api/admin/risk/cases/${caseId}/resolve`, { decision: "CLEARED", reason: "short" })).status).toBe(422);
    const resolved = await post(adminUser, `/api/admin/risk/cases/${caseId}/resolve`, { decision: "FALSE_POSITIVE", reason: "Confirmed payroll batch with the merchant" });
    expect(resolved.body.data.case).toMatchObject({ caseStatus: "FALSE_POSITIVE", decision: "FALSE_POSITIVE" });
    expect(await prisma.riskAlert.findUniqueOrThrow({ where: { id: alert.id } })).toMatchObject({ status: "FALSE_POSITIVE", resolutionReason: "Confirmed payroll batch with the merchant" });
    expect(await notificationTypes(reviewer.userId)).toContain("risk.case_resolved");
    expect((await post(adminUser, `/api/admin/risk/cases/${caseId}/resolve`, { decision: "CLEARED", reason: "Trying to decide again" })).body.error.code).toBe("CASE_NOT_OPEN");

    const closed = await patch(adminUser, `/api/admin/risk/cases/${caseId}`, { status: "CLOSED", reason: "Review complete and filed" });
    expect(closed.body.data.case.caseStatus).toBe("CLOSED");
    const detail = await reviewer.agent.get(`/api/admin/risk/cases/${caseId}`);
    expect(detail.body.data.case.history.map((entry: { action: string }) => entry.action)).toEqual(["opened", "escalated", "resolved", "closed"]);

    const historyRow = await prisma.riskCaseHistory.findFirstOrThrow({ where: { caseId } });
    await expect(prisma.riskCaseHistory.update({ where: { id: historyRow.id }, data: { notes: "rewritten" } })).rejects.toThrow();
    await expect(prisma.riskCaseHistory.delete({ where: { id: historyRow.id } })).rejects.toThrow();
    await expect(prisma.riskCase.update({ where: { id: caseId }, data: { decision: "CLEARED" } })).rejects.toThrow();

    const actions = (await prisma.auditLog.findMany({ where: { entityId: caseId } })).map((row) => row.action).sort();
    expect(actions).toEqual(["risk.case_closed", "risk.case_escalated", "risk.case_opened", "risk.case_resolved"]);
  });

  it("lets reviewers take only unassigned cases and refuses ineligible assignees", async () => {
    const { business, alert } = await velocityAlert();
    const adminUser = await person("Platform Admin", "PLATFORM_ADMIN");
    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const other = await person("Other Reviewer", "RISK_REVIEWER");
    const plainUser = await person("Plain User");
    const opened = await post(adminUser, "/api/admin/risk/cases", { alertId: alert.id, assignToUserId: reviewer.userId });
    const caseId = opened.body.data.case.id as string;
    expect(opened.body.data.case.assignedReviewer.id).toBe(reviewer.userId);
    expect((await post(other, `/api/admin/risk/cases/${caseId}/assign`, { reviewerId: other.userId, reason: "I will take this one" })).status).toBe(403);
    expect((await post(other, `/api/admin/risk/cases/${caseId}/resolve`, { decision: "CLEARED", reason: "Not my case but clearing" })).status).toBe(403);
    expect((await post(adminUser, `/api/admin/risk/cases/${caseId}/assign`, { reviewerId: plainUser.userId, reason: "Wrong person entirely" })).body.error.code).toBe("INELIGIBLE_REVIEWER");
    const moved = await post(adminUser, `/api/admin/risk/cases/${caseId}/assign`, { reviewerId: other.userId, reason: "Workload balancing" });
    expect(moved.body.data.case.assignedReviewer.id).toBe(other.userId);
    void business;
  });

  it("notifies overdue reviews once and asks administrators to reassign when the reviewer loses access", async () => {
    const { alert } = await velocityAlert();
    const adminUser = await person("Platform Admin", "PLATFORM_ADMIN");
    const reviewer = await person("Risk Reviewer", "RISK_REVIEWER");
    const opened = await post(reviewer, "/api/admin/risk/cases", { alertId: alert.id });
    const caseId = opened.body.data.case.id as string;
    await prisma.riskCase.update({ where: { id: caseId }, data: { dueAt: new Date(Date.now() - 60_000) } });
    expect(await runRiskReviewSweep()).toMatchObject({ overdue: 1 });
    expect(await runRiskReviewSweep()).toMatchObject({ overdue: 0 });
    expect((await notificationTypes(reviewer.userId)).filter((type) => type === "risk.review_overdue")).toHaveLength(1);

    await prisma.user.update({ where: { id: reviewer.userId }, data: { platformRole: "USER" } });
    expect(await runRiskReviewSweep()).toMatchObject({ reassignment: 1 });
    expect(await notificationTypes(adminUser.userId)).toContain("risk.case_reassignment_required");
  });
});

describe("payout hold policy", () => {
  async function quotedSettlement(name = "Payout Traders", options: { approved?: boolean; screen?: boolean } = { approved: true, screen: true }) {
    const { owner, business } = await merchant(name, { approved: options.approved });
    if (options.screen) await screenBusinessAndOwners(business.id, null);
    const payment = await supportedSuiPayment(business.id);
    const settlement = await requestSettlement({ paymentId: payment.id, businessId: business.id, payoutCurrency: "UGX", actorUserId: owner.userId }, META);
    return { owner, business, payment, settlement };
  }

  it("authorizes a verified, screened, low-risk payout", async () => {
    const { settlement, owner } = await quotedSettlement();
    expect(await authorizePayout(settlement.id)).toEqual({ allowed: true, holds: [] });
    const assessment = await prisma.riskAssessment.findFirstOrThrow({ where: { settlementId: settlement.id } });
    expect(assessment).toMatchObject({ assessmentType: "PAYOUT", assessmentStatus: "ASSESSED", riskLevel: "LOW" });
    expect((await submitSettlement(settlement.id, owner.userId, META)).status).toBe("PROCESSING");
  });

  it("holds an unverified or unscreened business without giving the merchant risk details", async () => {
    const { settlement, owner } = await quotedSettlement("Unverified Traders", { approved: false, screen: false });
    const authorization = await authorizePayout(settlement.id);
    expect(authorization.allowed).toBe(false);
    expect(authorization.holds.map((hold) => hold.code).sort()).toEqual(["BUSINESS_NOT_VERIFIED", "RISK_ASSESSMENT_INCOMPLETE", "SCREENING_REQUIRED"]);
    await expect(submitSettlement(settlement.id, owner.userId, META)).rejects.toMatchObject({
      code: "PAYOUT_HELD_FOR_REVIEW",
      message: "This payout is held for review and cannot be sent yet",
    });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "settlement.payout_held", entityId: settlement.id } });
    expect(audit.metadata).toMatchObject({ holds: expect.arrayContaining(["BUSINESS_NOT_VERIFIED", "SCREENING_REQUIRED"]) });
    expect((await prisma.settlement.findUniqueOrThrow({ where: { id: settlement.id } })).status).toBe("QUOTED");
  });

  it("holds a HIGH-risk payout until a reviewer clears its alerts, and keeps a restriction in force", async () => {
    const adminUser = await person("Platform Admin", "PLATFORM_ADMIN");
    const rule = await prisma.riskRule.findFirstOrThrow({ where: { ruleType: "COUNTRY_RISK" } });
    await patch(adminUser, `/api/admin/risk/rules/${rule.id}`, { configuration: { countries: ["UG"], source: "Simulated test list" }, reason: "Simulated scenario for tests" });
    const { settlement, owner, business } = await quotedSettlement();
    const assessment = await prisma.riskAssessment.findFirstOrThrow({ where: { settlementId: settlement.id } });
    expect(assessment).toMatchObject({ riskLevel: "HIGH", assessmentStatus: "FLAGGED" });
    expect((await authorizePayout(settlement.id)).holds.map((hold) => hold.code)).toEqual(["RISK_LEVEL_HOLD"]);
    await expect(submitSettlement(settlement.id, owner.userId, META)).rejects.toMatchObject({ code: "PAYOUT_HELD_FOR_REVIEW" });

    const alert = await prisma.riskAlert.findFirstOrThrow({ where: { settlementId: settlement.id, alertType: "COUNTRY_RISK" } });
    const opened = await post(adminUser, "/api/admin/risk/cases", { alertId: alert.id });
    await post(adminUser, `/api/admin/risk/cases/${opened.body.data.case.id}/resolve`, { decision: "CLEARED", reason: "Simulated scenario: reviewed and cleared" });
    expect(await authorizePayout(settlement.id)).toEqual({ allowed: true, holds: [] });

    // A later restriction on the same business holds payouts until another case clears it.
    const second = await quotedSettlement("Second Traders");
    void second;
    const anotherAlert = await prisma.riskAlert.create({
      data: { businessId: business.id, alertType: "MANUAL_TEST", severity: "MEDIUM", description: "Simulated scenario", dedupeKey: "manual:test" },
    });
    const restrictCase = await post(adminUser, "/api/admin/risk/cases", { alertId: anotherAlert.id });
    await post(adminUser, `/api/admin/risk/cases/${restrictCase.body.data.case.id}/resolve`, { decision: "RESTRICTED", reason: "Simulated scenario: restrict payouts" });
    expect((await authorizePayout(settlement.id)).holds.map((hold) => hold.code)).toEqual(["BUSINESS_RESTRICTED"]);
    // Funds are never moved by a decision: the settlement is still waiting, unchanged.
    expect((await prisma.settlement.findUniqueOrThrow({ where: { id: settlement.id } })).status).toBe("QUOTED");
  });

  it("holds MEDIUM payouts when policy says so, and any business with an open critical alert", async () => {
    const { settlement, business } = await quotedSettlement();
    env.risk.payoutHoldLevels = ["MEDIUM", "HIGH", "CRITICAL"];
    expect((await authorizePayout(settlement.id)).allowed).toBe(true);
    await prisma.riskAlert.create({ data: { businessId: business.id, alertType: "MANUAL_TEST", severity: "CRITICAL", description: "Simulated", dedupeKey: "manual:critical" } });
    expect((await authorizePayout(settlement.id)).holds.map((hold) => hold.code)).toEqual(["OPEN_CRITICAL_ALERT"]);
  });
});
