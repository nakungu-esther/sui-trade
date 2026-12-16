import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../lib/prisma";
import { addMember, createBusiness, createInvoice, createPayment, createSettlement, createUser } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { notificationHandlers } from "./events";

async function team() {
  const owner = await createUser("Amina Owner");
  const business = await createBusiness(owner.id);
  const admin = await createUser("Adam Admin");
  await addMember(business.id, admin.id, "ADMINISTRATOR");
  const finance = await createUser("Sara Finance");
  await addMember(business.id, finance.id, "FINANCE_OFFICER");
  const buyer = await createUser("Ben Buyer");
  await addMember(business.id, buyer.id, "BUYER");
  const invoice = await createInvoice(business.id, { invoiceNumber: "INV-9001" });
  return { owner, admin, finance, buyer, business, invoice };
}

async function typesFor(userId: string) {
  return (await prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } })).map((row) => row.type);
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("payment notifications", () => {
  it("announces a payment only after backend verification on chain", async () => {
    const { business, invoice, owner, finance, buyer } = await team();
    const unverified = [
      await createPayment(business.id, invoice.id, { status: "CONFIRMING" }),
      await createPayment(business.id, invoice.id, { chain: false }),
      await createPayment(business.id, invoice.id, { chain: { execution: "FAILURE" } }),
      await createPayment(business.id, invoice.id, { chain: { amount: BigInt(1) } }),
      await createPayment(business.id, invoice.id, { chain: { recipient: `0x${"ff".repeat(32)}` } }),
    ];
    for (const payment of unverified) {
      expect(await notificationHandlers.paymentVerified(payment.id)).toBeNull();
    }
    expect(await prisma.notification.count()).toBe(0);

    const verified = await createPayment(business.id, invoice.id);
    const result = await notificationHandlers.paymentVerified(verified.id);
    expect(result?.created).toBe(3);
    expect(await typesFor(owner.id)).toEqual(["payment.received"]);
    expect(await typesFor(finance.id)).toEqual(["payment.received"]);
    expect(await typesFor(buyer.id)).toEqual([]);
    const row = await prisma.notification.findFirstOrThrow({ where: { userId: owner.id } });
    expect(row.message).toContain("5 tokens received for invoice INV-9001, verified on Sui testnet.");
    expect(row.referenceType).toBe("payment");
    expect(await prisma.notificationDelivery.count()).toBe(3);

    // Re-running the event is harmless.
    expect((await notificationHandlers.paymentVerified(verified.id))?.created).toBe(0);
  });

  it("marks partial payments and verification failures", async () => {
    const { business, invoice, owner } = await team();
    const partial = await createPayment(business.id, invoice.id, { amount: BigInt(2_000_000_000), expected: BigInt(5_000_000_000) });
    await notificationHandlers.paymentVerified(partial.id);
    const row = await prisma.notification.findFirstOrThrow({ where: { userId: owner.id } });
    expect(row.type).toBe("payment.partially_received");
    expect(row.message).toContain("2 tokens received");
    expect(row.message).toContain("A balance remains");

    const confirmed = await createPayment(business.id, invoice.id);
    expect(await notificationHandlers.paymentVerificationFailed(confirmed.id)).toBeNull();
    const failed = await createPayment(business.id, invoice.id, { status: "FAILED", chain: false });
    expect((await notificationHandlers.paymentVerificationFailed(failed.id))?.created).toBe(3);
    // In-app only: verification failures are not on the email list.
    expect(await prisma.notificationDelivery.count({ where: { notification: { type: "payment.verification_failed" } } })).toBe(0);
  });
});

describe("settlement notifications", () => {
  it("announces completion only with provider confirmation", async () => {
    const { business, invoice, owner, buyer } = await team();
    const pay = () => createPayment(business.id, invoice.id);

    const noReference = await createSettlement((await pay()).id, business.id, "COMPLETED", [["PROCESSING", "COMPLETED"]], { providerReference: null });
    const noHistory = await createSettlement((await pay()).id, business.id, "COMPLETED", []);
    const unconfigured = await createSettlement((await pay()).id, business.id, "COMPLETED", [["PROCESSING", "COMPLETED"]], { provider: "unconfigured" });
    const stillProcessing = await createSettlement((await pay()).id, business.id, "PROCESSING", [["QUOTED", "PROCESSING"]]);
    for (const settlement of [noReference, noHistory, unconfigured, stillProcessing]) {
      expect(await notificationHandlers.settlementCompleted(settlement.id)).toBeNull();
    }
    expect(await prisma.notification.count({ where: { type: "settlement.completed" } })).toBe(0);

    const confirmed = await createSettlement((await pay()).id, business.id, "COMPLETED", [
      [null, "QUOTE_PENDING"],
      ["QUOTE_PENDING", "QUOTED"],
      ["QUOTED", "PROCESSING"],
      ["PROCESSING", "COMPLETED"],
    ]);
    expect((await notificationHandlers.settlementCompleted(confirmed.id))?.created).toBe(3);
    const row = await prisma.notification.findFirstOrThrow({ where: { userId: owner.id, type: "settlement.completed" } });
    expect(row.message).toContain("Payout: 18000 UGX.");
    expect(row.message).toContain("Sandbox settlement: no real funds moved.");
    expect(await typesFor(buyer.id)).toEqual([]);
    expect((await notificationHandlers.settlementCompleted(confirmed.id))?.created).toBe(0);
  });

  it("covers request, processing, and each failure after a retry", async () => {
    const { business, invoice, owner } = await team();
    const payment = await createPayment(business.id, invoice.id);
    const settlement = await createSettlement(payment.id, business.id, "QUOTE_PENDING", [[null, "QUOTE_PENDING"]]);
    expect(await notificationHandlers.settlementProcessing(settlement.id)).toBeNull();
    expect((await notificationHandlers.settlementRequested(settlement.id))?.created).toBe(3);

    await prisma.settlement.update({
      where: { id: settlement.id },
      data: { status: "PROCESSING", statusHistory: { create: [{ fromStatus: "QUOTE_PENDING", toStatus: "QUOTED" }, { fromStatus: "QUOTED", toStatus: "PROCESSING" }] } },
    });
    expect((await notificationHandlers.settlementProcessing(settlement.id))?.created).toBe(3);

    await prisma.settlement.update({ where: { id: settlement.id }, data: { status: "FAILED", statusHistory: { create: { fromStatus: "PROCESSING", toStatus: "FAILED" } } } });
    expect((await notificationHandlers.settlementFailed(settlement.id))?.created).toBe(3);
    expect((await notificationHandlers.settlementFailed(settlement.id))?.created).toBe(0);

    // Retry: requested again, then fails a second time. Each is a new event.
    await prisma.settlement.update({ where: { id: settlement.id }, data: { status: "QUOTE_PENDING", statusHistory: { create: { fromStatus: "FAILED", toStatus: "QUOTE_PENDING" } } } });
    expect((await notificationHandlers.settlementRequested(settlement.id))?.created).toBe(3);
    await prisma.settlement.update({
      where: { id: settlement.id },
      data: { status: "FAILED", statusHistory: { create: [{ fromStatus: "QUOTE_PENDING", toStatus: "QUOTED" }, { fromStatus: "QUOTED", toStatus: "PROCESSING" }, { fromStatus: "PROCESSING", toStatus: "FAILED" }] } },
    });
    expect((await notificationHandlers.settlementFailed(settlement.id))?.created).toBe(3);

    expect(await typesFor(owner.id)).toEqual([
      "settlement.requested",
      "settlement.processing",
      "settlement.failed",
      "settlement.requested",
      "settlement.failed",
    ]);
    const failedEmails = await prisma.notificationDelivery.count({ where: { notification: { userId: owner.id, type: "settlement.failed" } } });
    expect(failedEmails).toBe(2);
  });
});

describe("reconciliation notifications", () => {
  it("notifies report viewers about discrepancies and rejects bad input", async () => {
    const { business, owner, finance, buyer } = await team();
    const discrepancyId = "11111111-2222-4333-8444-555555555555";
    const detected = await notificationHandlers.discrepancyDetected({
      businessId: business.id,
      discrepancyId,
      summary: "Payment amount\u0000 differs from the chain record.",
    });
    expect(detected?.created).toBe(3);
    expect(await typesFor(finance.id)).toEqual(["reconciliation.discrepancy_detected"]);
    expect(await typesFor(buyer.id)).toEqual([]);
    const row = await prisma.notification.findFirstOrThrow({ where: { userId: owner.id } });
    expect(row.message).not.toContain("\u0000");
    expect(row.referenceType).toBe("reconciliation_discrepancy");

    expect((await notificationHandlers.discrepancyDetected({ businessId: business.id, discrepancyId, summary: "again" }))?.created).toBe(0);
    expect((await notificationHandlers.discrepancyResolved({ businessId: business.id, discrepancyId, summary: "" }))?.created).toBe(3);
    expect(await notificationHandlers.discrepancyDetected({ businessId: "nope", discrepancyId, summary: "x" })).toBeNull();
    expect(
      await notificationHandlers.discrepancyDetected({ businessId: "99999999-2222-4333-8444-555555555555", discrepancyId, summary: "x" }),
    ).toBeNull();
  });
});
