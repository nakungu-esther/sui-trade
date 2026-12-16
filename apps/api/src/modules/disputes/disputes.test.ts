import { randomBytes } from "node:crypto";
import { toBase58 } from "@mysten/sui/utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { env } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { MockRefundProvider, setRefundProvider, SuiWalletRefundProvider } from "../../lib/refunds/provider";
import { setTransactionSource } from "../../lib/sui/chain";
import type { ChainTransaction } from "../../lib/sui/payment-verification";
import { addMember, createBusiness, createInvoice, createPayment, createSettlement, registerAgent, RECIPIENT } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { drainNotificationEvents } from "../notifications/events";
import { screenBusinessAndOwners } from "../risk/screening.service";
import { requestSettlement } from "../settlements/settlement.service";

const app = createApp();
const META = { ipAddress: null, userAgent: null };
type Agent = Awaited<ReturnType<typeof registerAgent>>;
const PAYER = `0x${"cd".repeat(32)}`;
const SUI = "0x2::sui::SUI";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

beforeEach(async () => {
  await resetDatabase();
  env.refunds.platformApprovalThresholds = { SUI: "100" };
});

afterEach(() => {
  setRefundProvider(undefined);
  setTransactionSource(null);
  env.refunds.platformApprovalThresholds = {};
});

async function person(name: string, role: "USER" | "RISK_REVIEWER" | "PLATFORM_ADMIN" = "USER") {
  const agent = await registerAgent(app, name);
  if (role !== "USER") await prisma.user.update({ where: { id: agent.userId }, data: { platformRole: role } });
  return agent;
}

const post = (who: Agent, path: string, body: unknown = {}) => who.agent.post(path).set("x-csrf-token", who.csrf).send(body as object);

/** A business with an owner, a second approver and a finance officer, and one verified 5 SUI payment. */
async function merchant(name = "Nakato Exports") {
  const owner = await person("Amina Nakato");
  const business = await createBusiness(owner.userId, name);
  const admin = await person("Brian Admin");
  await addMember(business.id, admin.userId, "ADMINISTRATOR");
  const finance = await person("Faith Finance");
  await addMember(business.id, finance.userId, "FINANCE_OFFICER");
  const payment = await suiPayment(business.id);
  return { owner, admin, finance, business, payment };
}

async function suiPayment(businessId: string, overrides: Parameters<typeof createPayment>[2] = {}) {
  const invoice = await createInvoice(businessId);
  const payment = await createPayment(businessId, invoice.id, overrides);
  const asset =
    (await prisma.supportedAsset.findFirst({ where: { tokenType: SUI, network: "testnet" } })) ??
    (await prisma.supportedAsset.create({ data: { symbol: "SUI", tokenType: SUI, network: "testnet", decimals: 9, currencyCode: "SUI" } }));
  await prisma.paymentIntent.update({ where: { id: payment.paymentIntentId }, data: { supportedAssetId: asset.id } });
  return payment;
}

async function requestRefund(who: Agent, paymentId: string, body: Record<string, unknown> = {}) {
  return post(who, "/api/refunds", { paymentId, refundType: "PARTIAL", amount: "1", reason: "Customer returned part of the order", ...body });
}

/** Requested by finance, approved by the administrator: the common path below the threshold. */
async function approvedRefund(m: Awaited<ReturnType<typeof merchant>>, amount = "1", extra: Record<string, unknown> = {}) {
  const created = await requestRefund(m.finance, m.payment.id, { amount, ...extra });
  expect(created.status).toBe(201);
  const approved = await post(m.admin, `/api/refunds/${created.body.data.refund.id}/approve`);
  expect(approved.status).toBe(200);
  return approved.body.data.refund as { id: string; status: string };
}

async function notificationTypes(userId: string) {
  await drainNotificationEvents();
  return (await prisma.notification.findMany({ where: { userId } })).map((row) => row.type);
}

describe("disputes", () => {
  it("lets members open disputes only for verified payments of their own business", async () => {
    const m = await merchant();
    const other = await merchant("Other Traders");
    const outsider = await post(other.owner, "/api/disputes", { paymentId: m.payment.id, disputeType: "INCORRECT_AMOUNT", description: "The amount on chain is wrong" });
    expect(outsider.status).toBe(404);

    const buyer = await person("Bob Buyer");
    await addMember(m.business.id, buyer.userId, "BUYER");
    const forbidden = await post(buyer, "/api/disputes", { paymentId: m.payment.id, disputeType: "INCORRECT_AMOUNT", description: "The amount on chain is wrong" });
    expect(forbidden.status).toBe(403);

    const pending = await suiPayment(m.business.id, { status: "PENDING" });
    const unverified = await post(m.owner, "/api/disputes", { paymentId: pending.id, disputeType: "OTHER", description: "Something is off here" });
    expect(unverified.status).toBe(409);
    expect(unverified.body.error.code).toBe("PAYMENT_NOT_VERIFIED");

    const opened = await post(m.finance, "/api/disputes", { paymentId: m.payment.id, disputeType: "UNAUTHORIZED_PAYMENT", description: "We did not expect this payment" });
    expect(opened.status).toBe(201);
    expect(opened.body.data.dispute).toMatchObject({ status: "OPEN", priority: "HIGH", paymentId: m.payment.id, assignedReviewer: null });
    expect(opened.body.data.dispute.disputeReference).toMatch(/^DSP-\d{8}-[0-9A-F]{8}$/);
    expect((await other.owner.agent.get(`/api/disputes/${opened.body.data.dispute.id}`)).status).toBe(404);
    expect((await m.owner.agent.get("/api/admin/disputes")).status).toBe(403);
    expect(await notificationTypes(m.owner.userId)).toContain("dispute.opened");
  });

  it("prevents duplicate active disputes for the same payment and issue", async () => {
    const m = await merchant();
    const body = { paymentId: m.payment.id, disputeType: "DUPLICATE_PAYMENT", description: "The buyer paid this invoice twice" };
    expect((await post(m.owner, "/api/disputes", body)).status).toBe(201);
    const duplicate = await post(m.admin, "/api/disputes", body);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("DUPLICATE_DISPUTE");
    expect((await post(m.owner, "/api/disputes", { ...body, disputeType: "INCORRECT_AMOUNT" })).status).toBe(201);

    const first = await prisma.dispute.findFirstOrThrow({ where: { disputeType: "DUPLICATE_PAYMENT" } });
    const admin = await person("Platform Admin", "PLATFORM_ADMIN");
    const rejected = await post(admin, `/api/admin/disputes/${first.id}/resolve`, { outcome: "REJECTED", resolution: "NO_REFUND", notes: "Only one payment exists on chain" });
    expect(rejected.status).toBe(200);
    expect((await post(m.owner, "/api/disputes", body)).status).toBe(201);
  });

  it("keeps evidence private, internal notes internal and reviewer names hidden from merchants", async () => {
    const m = await merchant();
    const other = await merchant("Other Traders");
    const reviewer = await person("Rita Reviewer", "RISK_REVIEWER");
    const conflicted = await person("Conflicted Reviewer", "RISK_REVIEWER");
    await addMember(m.business.id, conflicted.userId, "FINANCE_OFFICER");

    const opened = await post(m.owner, "/api/disputes", { paymentId: m.payment.id, disputeType: "SERVICE_NOT_DELIVERED", description: "Goods never arrived at the buyer" });
    const id = opened.body.data.dispute.id as string;
    const uploaded = await m.owner.agent
      .post(`/api/disputes/${id}/evidence?fileName=receipt.png`)
      .set("x-csrf-token", m.owner.csrf)
      .set("content-type", "image/png")
      .send(PNG);
    expect(uploaded.status).toBe(201);
    expect(JSON.stringify(uploaded.body)).not.toContain("private:dispute");
    const evidenceId = uploaded.body.data.dispute.evidence[0].id as string;

    const download = await m.finance.agent.get(`/api/disputes/${id}/evidence/${evidenceId}`);
    expect(download.status).toBe(200);
    expect(download.headers["content-disposition"]).toMatch(/attachment/);
    expect(download.headers["cache-control"]).toBe("no-store");
    expect((await other.owner.agent.get(`/api/disputes/${id}/evidence/${evidenceId}`)).status).toBe(404);
    expect((await reviewer.agent.get(`/api/admin/disputes/${id}/evidence/${evidenceId}`)).status).toBe(200);
    expect((await conflicted.agent.get(`/api/admin/disputes/${id}/evidence/${evidenceId}`)).status).toBe(403);
    expect((await conflicted.agent.get(`/api/admin/disputes/${id}`)).body.error.code).toBe("REVIEWER_CONFLICT");

    const wrongType = await m.owner.agent
      .post(`/api/disputes/${id}/evidence?fileName=fake.png`)
      .set("x-csrf-token", m.owner.csrf)
      .set("content-type", "image/png")
      .send(Buffer.from("not really a png at all"));
    expect(wrongType.status).toBe(415);

    expect((await post(reviewer, `/api/admin/disputes/${id}/assign`, { reviewerId: reviewer.userId })).status).toBe(200);
    expect((await post(reviewer, `/api/admin/disputes/${id}/notes`, { note: "Buyer has a history of late claims" })).status).toBe(200);
    const asked = await post(reviewer, `/api/admin/disputes/${id}/request-information`, { message: "Please send the courier tracking number" });
    expect(asked.body.data.dispute.status).toBe("AWAITING_INFORMATION");
    expect(await notificationTypes(m.finance.userId)).toContain("dispute.information_requested");

    const merchantView = await m.owner.agent.get(`/api/disputes/${id}`);
    const text = JSON.stringify(merchantView.body);
    expect(text).not.toContain("late claims");
    expect(text).not.toContain("Rita Reviewer");
    expect(merchantView.body.data.dispute.assignedReviewer).toBeNull();
    const request = merchantView.body.data.dispute.events.find((event: { kind: string }) => event.kind === "INFORMATION_REQUESTED");
    expect(request).toMatchObject({ actorName: "SuiTrade review team", message: "Please send the courier tracking number" });

    const replied = await post(m.owner, `/api/disputes/${id}/respond`, { message: "Tracking number is TRK-12345" });
    expect(replied.body.data.dispute.status).toBe("UNDER_REVIEW");
    const reviewerView = await reviewer.agent.get(`/api/admin/disputes/${id}`);
    expect(JSON.stringify(reviewerView.body)).toContain("late claims");
  });

  it("routes escalated disputes to administrators and records decisions without moving funds", async () => {
    const m = await merchant();
    const reviewer = await person("Rita Reviewer", "RISK_REVIEWER");
    const admin = await person("Platform Admin", "PLATFORM_ADMIN");
    const opened = await post(m.owner, "/api/disputes", { paymentId: m.payment.id, disputeType: "WRONG_RECIPIENT", description: "Paid to an address we do not recognise" });
    const id = opened.body.data.dispute.id as string;
    expect((await post(reviewer, `/api/admin/disputes/${id}/resolve`, { outcome: "RESOLVED", resolution: "NO_REFUND", notes: "Nothing to do here at all" })).body.error.code).toBe("NOT_ASSIGNED");
    await post(reviewer, `/api/admin/disputes/${id}/assign`, { reviewerId: reviewer.userId });
    expect((await post(reviewer, `/api/admin/disputes/${id}/escalate`, { reason: "Possible wallet compromise" })).body.data.dispute.status).toBe("ESCALATED");
    const blocked = await post(reviewer, `/api/admin/disputes/${id}/resolve`, { outcome: "RESOLVED", resolution: "REFUND_AUTHORIZED", notes: "Refund may be requested by merchant" });
    expect(blocked.body.error.code).toBe("ESCALATED_TO_ADMIN");
    const decided = await post(admin, `/api/admin/disputes/${id}/resolve`, { outcome: "RESOLVED", resolution: "REFUND_AUTHORIZED", notes: "Refund may be requested by merchant" });
    expect(decided.body.data.dispute).toMatchObject({ status: "RESOLVED", resolution: "REFUND_AUTHORIZED" });
    expect(await prisma.refund.count()).toBe(0);
    expect((await post(m.owner, `/api/disputes/${id}/respond`, { message: "Thanks" })).status).toBe(409);
    expect((await post(admin, `/api/admin/disputes/${id}/close`, {})).body.data.dispute.status).toBe("CLOSED");
    await expect(prisma.$executeRawUnsafe(`UPDATE "disputes" SET "status" = 'OPEN' WHERE "id" = '${id}'`)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "dispute_events" WHERE "dispute_id" = '${id}'`)).rejects.toThrow();
    expect(await notificationTypes(m.owner.userId)).toContain("dispute.resolved");

    const report = await admin.agent.get("/api/admin/disputes/report");
    expect(report.body.data.report).toMatchObject({ total: 1, decided: 1, escalated: 1, byResolution: { REFUND_AUTHORIZED: 1 } });
  });
});

describe("refund requests", () => {
  it("validates amounts on the server with exact decimal arithmetic", async () => {
    const m = await merchant();
    for (const amount of ["0", "1e3", "-1", "1.0000000001", "1,5"]) {
      const response = await requestRefund(m.finance, m.payment.id, { amount });
      expect(response.status, amount).toBe(422);
    }
    expect((await requestRefund(m.finance, m.payment.id, { amount: "5" })).body.error.code).toBe("INVALID_AMOUNT");
    expect((await requestRefund(m.finance, m.payment.id, { refundType: "FULL", amount: "4" })).body.error.code).toBe("INVALID_AMOUNT");
    const tiny = await requestRefund(m.finance, m.payment.id, { amount: "0.000000001" });
    expect(tiny.status).toBe(201);
    expect(tiny.body.data.refund.requested).toMatchObject({ amountBase: "1", amount: "0.000000001", assetType: SUI });
    expect(tiny.body.data.refund).toMatchObject({ status: "PENDING_APPROVAL", destinationAddress: PAYER, destinationIsOriginalSender: true, platformApprovalRequired: false });
    expect((await requestRefund(m.finance, m.payment.id, { destinationAddress: RECIPIENT })).body.error.code).toBe("DESTINATION_IS_SOURCE");

    const other = await merchant("Other Traders");
    expect((await requestRefund(other.owner, m.payment.id)).status).toBe(404);
    const pending = await suiPayment(m.business.id, { status: "PENDING" });
    expect((await requestRefund(m.finance, pending.id)).body.error.code).toBe("PAYMENT_NOT_VERIFIED");
  });

  it("keeps cumulative refunds within the original amount, and failed refunds release their reservation", async () => {
    const m = await merchant();
    expect((await requestRefund(m.finance, m.payment.id, { amount: "3" })).status).toBe(201);
    const over = await requestRefund(m.finance, m.payment.id, { amount: "2.5" });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe("REFUND_EXCEEDS_BALANCE");
    expect((await requestRefund(m.finance, m.payment.id, { refundType: "FULL", amount: undefined })).body.error.code).toBe("REFUND_EXISTS");
    expect((await requestRefund(m.finance, m.payment.id, { amount: "2" })).status).toBe(201);
    const payments = await m.owner.agent.get("/api/refunds/payments");
    expect(payments.body.data.payments[0].balance).toMatchObject({
      original: { amount: "5.000000000" },
      reserved: { amount: "5.000000000" },
      refunded: { amount: "0.000000000" },
      remaining: { amount: "0.000000000" },
    });

    // The database refuses an insert past the limit even if the service check were bypassed.
    await expect(
      prisma.refund.create({
        data: {
          businessId: m.business.id,
          paymentId: m.payment.id,
          refundReference: "RF-BYPASS",
          refundType: "PARTIAL",
          amountBase: 1n,
          assetType: SUI,
          network: "testnet",
          decimals: 9,
          sourceAddress: RECIPIENT,
          destinationAddress: PAYER,
          destinationIsOriginalSender: true,
          reason: "Bypassing the service checks",
          platformApprovalRequired: false,
        },
      }),
    ).rejects.toThrow(/exceed/);

    // A failed refund (simulated failure marker) gives its amount back.
    const failing = await merchant("Failing Traders");
    const failPayer = `0x${"0".repeat(60)}fa11`;
    await prisma.blockchainTransaction.update({ where: { paymentId: failing.payment.id }, data: { senderAddress: failPayer } });
    const refund = await approvedRefund(failing, "2");
    const instruction = (await post(failing.finance, `/api/refunds/${refund.id}/execute`)).body.data.instruction;
    const submitted = await post(failing.finance, `/api/refunds/${refund.id}/transaction`, { transactionDigest: instruction.simulatedDigest });
    expect(submitted.body.data.refund).toMatchObject({ status: "FAILED", failureReason: "TRANSACTION_FAILED" });
    expect(submitted.body.data.refund.payment.balance.remaining.amount).toBe("5.000000000");
    expect(await notificationTypes(failing.finance.userId)).toContain("refund.failed");
  });

  it("lets only one of two concurrent requests take the remaining balance", async () => {
    const m = await merchant();
    const [first, second] = await Promise.all([
      requestRefund(m.finance, m.payment.id, { amount: "3" }),
      requestRefund(m.admin, m.payment.id, { amount: "3" }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 422]);
    expect(await prisma.refund.count({ where: { paymentId: m.payment.id } })).toBe(1);
  });
});

describe("refund approval", () => {
  it("separates duties: no self-approval, finance officers cannot approve, platform approval above the threshold", async () => {
    const m = await merchant();
    const reviewer = await person("Rita Reviewer", "RISK_REVIEWER");
    const conflicted = await person("Conflicted Reviewer", "RISK_REVIEWER");
    await addMember(m.business.id, conflicted.userId, "FINANCE_OFFICER");

    const small = (await requestRefund(m.admin, m.payment.id, { amount: "1" })).body.data.refund;
    expect((await post(m.admin, `/api/refunds/${small.id}/approve`)).body.error.code).toBe("SELF_APPROVAL");
    expect((await post(m.finance, `/api/refunds/${small.id}/approve`)).status).toBe(403);
    expect((await post(m.owner, `/api/refunds/${small.id}/reject`, { reason: "short" })).status).toBe(422);
    expect((await post(m.owner, `/api/refunds/${small.id}/approve`)).body.data.refund.status).toBe("APPROVED");
    expect(await notificationTypes(m.admin.userId)).toContain("refund.approved");

    env.refunds.platformApprovalThresholds = { SUI: "2" };
    const large = (await requestRefund(m.finance, m.payment.id, { amount: "2" })).body.data.refund;
    expect(large.platformApprovalRequired).toBe(true);
    expect(await notificationTypes(reviewer.userId)).toContain("refund.approval_required");
    expect((await post(m.owner, `/api/refunds/${large.id}/approve`)).body.data.refund).toMatchObject({ status: "PENDING_APPROVAL", platformApproved: false });
    expect((await post(conflicted, `/api/admin/refunds/${large.id}/approve`)).body.error.code).toBe("REVIEWER_CONFLICT");
    expect((await m.owner.agent.post(`/api/admin/refunds/${large.id}/approve`).set("x-csrf-token", m.owner.csrf)).status).toBe(403);
    expect((await post(reviewer, `/api/admin/refunds/${large.id}/approve`)).body.data.refund.status).toBe("APPROVED");

    const other = (await requestRefund(m.finance, m.payment.id, { amount: "1", destinationAddress: `0x${"ef".repeat(32)}` })).body.data.refund;
    expect(other).toMatchObject({ destinationIsOriginalSender: false, platformApprovalRequired: true });
    const rejected = await post(reviewer, `/api/admin/refunds/${other.id}/reject`, { reason: "Destination is not the payer's address" });
    expect(rejected.body.data.refund).toMatchObject({ status: "REJECTED", rejectionReason: "Destination is not the payer's address" });
  });

  it("lets a platform approval stand in when the business has no other approver", async () => {
    const owner = await person("Solo Owner");
    const business = await createBusiness(owner.userId, "Solo Traders");
    const payment = await suiPayment(business.id);
    const reviewer = await person("Rita Reviewer", "RISK_REVIEWER");
    const refund = (await requestRefund(owner, payment.id, { amount: "1" })).body.data.refund;
    expect((await post(owner, `/api/refunds/${refund.id}/approve`)).body.error.code).toBe("SELF_APPROVAL");
    const approved = await post(reviewer, `/api/admin/refunds/${refund.id}/approve`);
    expect(approved.body.data.refund.status).toBe("APPROVED");
    const history = await prisma.refundStatusHistory.findFirstOrThrow({ where: { refundId: refund.id, toStatus: "APPROVED" } });
    expect(history.reason).toMatch(/no other approver/);
  });
});

describe("refund execution and verification", () => {
  it("completes a simulated refund only after the provider check, idempotently, with full history and audit", async () => {
    const m = await merchant();
    const refund = await approvedRefund(m, "1.5");
    const first = await post(m.finance, `/api/refunds/${refund.id}/execute`);
    expect(first.body.data.instruction).toMatchObject({ sender: RECIPIENT, recipient: PAYER, coinType: SUI, amountBase: "1500000000", simulated: true, provider: "mock" });
    const again = await post(m.finance, `/api/refunds/${refund.id}/execute`);
    expect(again.body.data.instruction.simulatedDigest).toBe(first.body.data.instruction.simulatedDigest);
    expect(await prisma.refundStatusHistory.count({ where: { refundId: refund.id, toStatus: "PROCESSING" } })).toBe(1);

    expect((await post(m.finance, `/api/refunds/${refund.id}/transaction`, { transactionDigest: `MOCK-TX-${"0".repeat(40)}` })).body.error.code).toBe("TRANSACTION_NOT_FOUND");
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).blockchainTransactionDigest).toBeNull();

    const done = await post(m.finance, `/api/refunds/${refund.id}/transaction`, { transactionDigest: first.body.data.instruction.simulatedDigest });
    expect(done.body.data.refund).toMatchObject({ status: "COMPLETED", simulated: true });
    expect(done.body.data.refund.verifiedAt).not.toBeNull();
    expect(done.body.data.refund.payment.balance).toMatchObject({ refunded: { amount: "1.500000000" }, remaining: { amount: "3.500000000" } });
    expect(done.body.data.refund.history.map((entry: { toStatus: string }) => entry.toStatus)).toEqual(["REQUESTED", "PENDING_APPROVAL", "APPROVED", "PROCESSING", "COMPLETED"]);
    expect((await post(m.finance, `/api/refunds/${refund.id}/execute`)).body.error.code).toBe("REFUND_NOT_APPROVED");
    expect((await post(m.owner, `/api/refunds/${refund.id}/cancel`, { reason: "Changed our mind after all" })).body.error.code).toBe("REFUND_NOT_CANCELLABLE");
    expect(await notificationTypes(m.finance.userId)).toContain("refund.completed");

    const actions = (await prisma.auditLog.findMany({ where: { entityType: "refund", entityId: refund.id }, orderBy: { createdAt: "asc" } })).map((row) => row.action);
    expect(actions).toEqual(["refund.requested", "refund.business_approved", "refund.execution_started", "refund.transaction_not_found", "refund.transaction_submitted", "refund.completed"]);
    await expect(prisma.$executeRawUnsafe(`UPDATE "refunds" SET "amount_base" = 1 WHERE "id" = '${refund.id}'`)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`UPDATE "refunds" SET "status" = 'FAILED', "failure_reason" = 'x' WHERE "id" = '${refund.id}'`)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "refund_status_history" WHERE "refund_id" = '${refund.id}'`)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "refunds" WHERE "id" = '${refund.id}'`)).rejects.toThrow();
  });

  it("verifies a wallet-signed refund on chain: sender, recipient, coin type, amount and finality", async () => {
    const m = await merchant();
    const transactions = new Map<string, ChainTransaction>();
    setRefundProvider(new SuiWalletRefundProvider());
    setTransactionSource({ getTransaction: async (digest) => transactions.get(digest) ?? null });
    const digest = () => toBase58(randomBytes(32));
    const tx = (id: string, overrides: Partial<ChainTransaction> = {}): ChainTransaction => ({
      digest: id,
      status: { success: true },
      checkpoint: "1234",
      events: [],
      sender: RECIPIENT,
      balanceChanges: [
        { address: RECIPIENT, coinType: SUI, amount: "-1002000000" },
        { address: PAYER, coinType: SUI, amount: "1000000000" },
      ],
      ...overrides,
    });

    const wrongAmount = await approvedRefund(m, "2");
    const start = await post(m.finance, `/api/refunds/${wrongAmount.id}/execute`);
    expect(start.body.data.instruction).toMatchObject({ provider: "sui-wallet", simulated: false, simulatedDigest: null });
    const paid1 = digest();
    transactions.set(paid1, tx(paid1));
    const failed = await post(m.finance, `/api/refunds/${wrongAmount.id}/transaction`, { transactionDigest: paid1 });
    expect(failed.body.data.refund).toMatchObject({ status: "FAILED", failureReason: "AMOUNT_MISMATCH", blockchainTransactionDigest: paid1 });

    const good = await approvedRefund(m, "1");
    await post(m.finance, `/api/refunds/${good.id}/execute`);
    const original = await prisma.blockchainTransaction.update({ where: { paymentId: m.payment.id }, data: { digest: digest() } });
    expect((await post(m.finance, `/api/refunds/${good.id}/transaction`, { transactionDigest: paid1 })).body.error.code).toBe("DIGEST_ALREADY_USED");
    expect((await post(m.finance, `/api/refunds/${good.id}/transaction`, { transactionDigest: original.digest })).body.error.code).toBe("DIGEST_ALREADY_USED");

    const impostor = digest();
    transactions.set(impostor, tx(impostor, { sender: `0x${"99".repeat(32)}` }));
    const wrongSenderRefund = await approvedRefund(m, "0.5");
    await post(m.finance, `/api/refunds/${wrongSenderRefund.id}/execute`);
    expect((await post(m.finance, `/api/refunds/${wrongSenderRefund.id}/transaction`, { transactionDigest: impostor })).body.data.refund.failureReason).toBe("SENDER_MISMATCH");

    const pendingDigest = digest();
    transactions.set(pendingDigest, tx(pendingDigest, { checkpoint: null }));
    const waiting = await post(m.finance, `/api/refunds/${good.id}/transaction`, { transactionDigest: pendingDigest });
    expect(waiting.body.data.refund).toMatchObject({ status: "PROCESSING", blockchainTransactionDigest: pendingDigest });
    expect(waiting.body.data.refund.actions).toMatchObject({ verify: true, cancel: false });
    transactions.set(pendingDigest, tx(pendingDigest));
    const verified = await post(m.finance, `/api/refunds/${good.id}/verify`);
    expect(verified.body.data.refund).toMatchObject({ status: "COMPLETED", simulated: false });
    expect(verified.body.data.refund.payment.balance.refunded.amount).toBe("1.000000000");
  });

  it("refuses execution when no refund provider is configured", async () => {
    const m = await merchant();
    const refund = await approvedRefund(m, "1");
    setRefundProvider(null);
    const response = await post(m.finance, `/api/refunds/${refund.id}/execute`);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("REFUND_PROVIDER_UNAVAILABLE");
    setRefundProvider(new MockRefundProvider());
  });
});

describe("settlement integration", () => {
  it("blocks refunds while a payout is in progress and settles only the amount left after confirmed refunds", async () => {
    const m = await merchant();
    await prisma.business.update({ where: { id: m.business.id }, data: { verificationStatus: "APPROVED" } });
    await screenBusinessAndOwners(m.business.id, null);

    const inFlight = await approvedRefund(m, "1");
    await expect(requestSettlement({ paymentId: m.payment.id, businessId: m.business.id, payoutCurrency: "UGX", actorUserId: m.owner.userId }, META)).rejects.toMatchObject({
      code: "REFUND_IN_PROGRESS",
    });
    const instruction = (await post(m.finance, `/api/refunds/${inFlight.id}/execute`)).body.data.instruction;
    await post(m.finance, `/api/refunds/${inFlight.id}/transaction`, { transactionDigest: instruction.simulatedDigest });

    // A failed refund does not change what can be settled.
    const failing = await approvedRefund(m, "1");
    await post(m.owner, `/api/refunds/${failing.id}/cancel`, { reason: "Buyer withdrew the request" });

    const settlement = await requestSettlement({ paymentId: m.payment.id, businessId: m.business.id, payoutCurrency: "UGX", actorUserId: m.owner.userId }, META);
    expect(settlement.sourceAmountBase).toBe(4_000_000_000n);
    const blocked = await requestRefund(m.finance, m.payment.id, { amount: "1" });
    expect(blocked.body.error.code).toBe("SETTLEMENT_IN_PROGRESS");
  });

  it("does not treat a completed payout as reversed and sends later refunds to platform review", async () => {
    const m = await merchant();
    await createSettlement(m.payment.id, m.business.id, "COMPLETED", [[null, "COMPLETED"]]);
    const refund = (await requestRefund(m.finance, m.payment.id, { amount: "1" })).body.data.refund;
    expect(refund.platformApprovalRequired).toBe(true);
    expect(refund.payment.settlement).toMatchObject({ status: "COMPLETED", payoutCompleted: true, needsRecoveryReview: false });
    const reviewer = await person("Rita Reviewer", "RISK_REVIEWER");
    await post(m.owner, `/api/refunds/${refund.id}/approve`);
    await post(reviewer, `/api/admin/refunds/${refund.id}/approve`);
    const instruction = (await post(m.finance, `/api/refunds/${refund.id}/execute`)).body.data.instruction;
    const done = await post(m.finance, `/api/refunds/${refund.id}/transaction`, { transactionDigest: instruction.simulatedDigest });
    expect(done.body.data.refund.status).toBe("COMPLETED");
    // The fixture settled the full 5 SUI; with 1 SUI refunded, settled + refunded exceeds the payment.
    expect(done.body.data.refund.payment.settlement).toMatchObject({ status: "COMPLETED", needsRecoveryReview: true });
    expect((await prisma.settlement.findUniqueOrThrow({ where: { paymentId: m.payment.id } })).status).toBe("COMPLETED");
  });
});
