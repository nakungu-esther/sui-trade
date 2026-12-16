import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../lib/prisma";
import { addMember, createBusiness, createIntent, createInvoice, createUser } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { notificationHandlers } from "./events";
import { runInvoiceReminders, runPaymentIntentReminders } from "./reminders";

const now = new Date("2026-12-16T09:00:00.000Z");
const days = (count: number) => new Date(now.getTime() + count * 24 * 60 * 60 * 1000);

async function team() {
  const owner = await createUser("Amina Owner");
  const business = await createBusiness(owner.id);
  const finance = await createUser("Sara Finance");
  await addMember(business.id, finance.id, "FINANCE_OFFICER");
  const buyer = await createUser("Ben Buyer");
  await addMember(business.id, buyer.id, "BUYER");
  return { owner, finance, buyer, business };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("invoice reminders", () => {
  it("sends a due-soon reminder once, however often the job runs", async () => {
    const { business, owner, buyer } = await team();
    const soon = await createInvoice(business.id, { dueAt: days(2), invoiceNumber: "INV-SOON" });
    await createInvoice(business.id, { dueAt: days(10), invoiceNumber: "INV-LATER" });
    await createInvoice(business.id, { dueAt: days(1), status: "PAID", invoiceNumber: "INV-PAID" });
    await createInvoice(business.id, { dueAt: days(1), status: "DRAFT", invoiceNumber: "INV-DRAFT" });

    const first = await runInvoiceReminders(now);
    expect(first.dueSoon).toEqual({ candidates: 1, alreadySent: 0, notified: 2 });
    const second = await runInvoiceReminders(now);
    expect(second.dueSoon).toEqual({ candidates: 1, alreadySent: 1, notified: 0 });
    const concurrent = await Promise.all([runInvoiceReminders(days(0.5)), runInvoiceReminders(days(0.5))]);
    expect(concurrent.map((run) => run.dueSoon.notified)).toEqual([0, 0]);

    const rows = await prisma.notification.findMany({ where: { type: "invoice.due_soon" } });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.referenceId === soon.id)).toBe(true);
    expect(rows.map((row) => row.userId)).toContain(owner.id);
    expect(rows.map((row) => row.userId)).not.toContain(buyer.id);
    // A due date is a calendar date and is not shifted by time zone.
    expect(rows[0]?.message).toContain("18 Dec 2026");
  });

  it("sends one overdue notice for unpaid invoices inside the look-back window", async () => {
    const { business } = await team();
    const late = await createInvoice(business.id, { dueAt: days(-1), invoiceNumber: "INV-LATE" });
    const expired = await createInvoice(business.id, { dueAt: days(-3), status: "EXPIRED", invoiceNumber: "INV-EXP" });
    await createInvoice(business.id, { dueAt: days(-1), status: "PAID", invoiceNumber: "INV-PAID" });
    await createInvoice(business.id, { dueAt: days(-1), status: "CANCELLED", invoiceNumber: "INV-CXL" });
    await createInvoice(business.id, { dueAt: days(-90), invoiceNumber: "INV-ANCIENT" });

    const first = await runInvoiceReminders(now);
    expect(first.overdue).toEqual({ candidates: 2, alreadySent: 0, notified: 4 });
    expect((await runInvoiceReminders(days(1))).overdue.notified).toBe(0);
    const referenced = new Set((await prisma.notification.findMany({ where: { type: "invoice.overdue" } })).map((row) => row.referenceId));
    expect(referenced).toEqual(new Set([late.id, expired.id]));
  });
});

describe("payment intent reminders", () => {
  it("warns once before expiry, in each reader's time zone", async () => {
    const { business, owner, finance } = await team();
    await prisma.notificationPreference.create({ data: { userId: finance.id, timezone: "Africa/Kampala" } });
    const invoice = await createInvoice(business.id, { dueAt: days(5) });
    await createIntent(business.id, invoice.id, { expiresAt: new Date("2026-12-16T09:30:00.000Z") });
    await createIntent(business.id, invoice.id, { expiresAt: new Date("2026-12-16T15:00:00.000Z") });
    await createIntent(business.id, invoice.id, { expiresAt: new Date("2026-12-16T09:20:00.000Z"), status: "CONFIRMED" });

    const first = await runPaymentIntentReminders(now);
    expect(first.expiring).toEqual({ candidates: 1, alreadySent: 0, notified: 2 });
    expect((await runPaymentIntentReminders(now)).expiring.notified).toBe(0);

    const ownerRow = await prisma.notification.findFirstOrThrow({ where: { userId: owner.id, type: "payment.intent_expiring" } });
    const financeRow = await prisma.notification.findFirstOrThrow({ where: { userId: finance.id, type: "payment.intent_expiring" } });
    expect(ownerRow.message).toContain("09:30");
    expect(ownerRow.message).toContain("UTC");
    expect(financeRow.message).toContain("12:30");
  });

  it("announces an expired intent once, whether the event or the scheduler gets there first", async () => {
    const { business } = await team();
    const invoice = await createInvoice(business.id, { dueAt: days(5) });
    const open = await createIntent(business.id, invoice.id, { status: "PENDING" });
    expect(await notificationHandlers.paymentIntentExpired(open.id)).toBeNull();

    const expired = await createIntent(business.id, invoice.id, { status: "EXPIRED", expiresAt: days(-0.1) });
    const fromEvent = await notificationHandlers.paymentIntentExpired(expired.id);
    expect(fromEvent?.created).toBe(2);
    const fromScheduler = await runPaymentIntentReminders(new Date());
    expect(fromScheduler.expired).toEqual({ candidates: 1, alreadySent: 1, notified: 0 });
    expect(await prisma.notification.count({ where: { type: "payment.intent_expired" } })).toBe(2);
  });
});
