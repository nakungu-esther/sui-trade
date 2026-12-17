import type { BusinessRole } from "@suitrade/shared";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { prisma } from "../../lib/prisma";
import { addMember, createBusiness, createInvoice, createPayment, createSettlement, createUser, registerAgent } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();

type Summary = {
  scope: "platform" | "account" | "business";
  businessId: string | null;
  access: { invoices: boolean; payments: boolean; settlements: boolean };
  totalInvoices: number;
  confirmedPayments: number;
  pendingPayments: number;
  completedSettlements: number;
  failedTransactions: number;
  recentTransactions: Array<{ reference: string; invoiceNumber: string | null; amount: string | null }>;
  paymentActivity: Array<{ count: number }>;
  settlementActivity: Array<{ count: number }>;
};

/**
 * Business A ("Nakato Exports"): 2 invoices, payments CONFIRMED + PENDING + FAILED, 1 completed settlement.
 * Business B ("Kampala Coffee"): 1 invoice, 1 CONFIRMED payment, 1 completed settlement.
 */
async function seed() {
  const ownerA = await createUser("Nakato Owner");
  const ownerB = await createUser("Okello Owner");
  const a = await createBusiness(ownerA.id, "Nakato Exports");
  const b = await createBusiness(ownerB.id, "Kampala Coffee");

  const a1 = await createInvoice(a.id, { invoiceNumber: "A-0001" });
  const a2 = await createInvoice(a.id, { invoiceNumber: "A-0002" });
  const aConfirmed = await createPayment(a.id, a1.id, { status: "CONFIRMED" });
  const aPending = await createPayment(a.id, a2.id, { status: "PENDING", chain: false });
  const aFailed = await createPayment(a.id, a2.id, { status: "FAILED", chain: false });
  await createSettlement(aConfirmed.id, a.id, "COMPLETED", [[null, "COMPLETED"]]);

  const b1 = await createInvoice(b.id, { invoiceNumber: "B-0001" });
  const bConfirmed = await createPayment(b.id, b1.id, { status: "CONFIRMED" });
  await createSettlement(bConfirmed.id, b.id, "COMPLETED", [[null, "COMPLETED"]]);

  return {
    a,
    b,
    aReferences: [aConfirmed.reference, aPending.reference, aFailed.reference].sort(),
    bReferences: [bConfirmed.reference],
  };
}

type Seed = Awaited<ReturnType<typeof seed>>;

const FULL_A = {
  totalInvoices: 2,
  confirmedPayments: 1,
  pendingPayments: 1,
  completedSettlements: 1,
  failedTransactions: 1,
};

const NOTHING = {
  totalInvoices: 0,
  confirmedPayments: 0,
  pendingPayments: 0,
  completedSettlements: 0,
  failedTransactions: 0,
};

/** Registers a user, gives them the listed memberships and returns their dashboard summary. */
async function summaryFor(name: string, memberships: Array<[string, BusinessRole]>) {
  const user = await registerAgent(app, name);
  for (const [businessId, role] of memberships) await addMember(businessId, user.userId, role);
  const response = await user.agent.get("/api/dashboard/summary");
  expect(response.status).toBe(200);
  return response.body.data as Summary;
}

function figures(summary: Summary) {
  return {
    totalInvoices: summary.totalInvoices,
    confirmedPayments: summary.confirmedPayments,
    pendingPayments: summary.pendingPayments,
    completedSettlements: summary.completedSettlements,
    failedTransactions: summary.failedTransactions,
  };
}

function references(summary: Summary) {
  return summary.recentTransactions.map((row) => row.reference).sort();
}

function activityTotal(series: Array<{ count: number }>) {
  return series.reduce((sum, day) => sum + day.count, 0);
}

function expectNoFinancialData(summary: Summary) {
  expect(figures(summary)).toEqual(NOTHING);
  expect(summary.recentTransactions).toEqual([]);
  expect(activityTotal(summary.paymentActivity)).toBe(0);
  expect(activityTotal(summary.settlementActivity)).toBe(0);
  expect(summary.access).toEqual({ invoices: false, payments: false, settlements: false });
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("dashboard summary permissions", () => {
  let data: Seed;

  beforeEach(async () => {
    data = await seed();
  });

  it.each<[BusinessRole, string]>([
    ["OWNER", "Amina Owner"],
    ["ADMINISTRATOR", "Brian Administrator"],
    ["FINANCE_OFFICER", "Faith Finance"],
  ])("a %s sees every figure for their business and nothing from other businesses", async (role, name) => {
    const summary = await summaryFor(name, [[data.a.id, role]]);
    expect(figures(summary)).toEqual(FULL_A);
    expect(references(summary)).toEqual(data.aReferences);
    expect(activityTotal(summary.paymentActivity)).toBe(1);
    expect(activityTotal(summary.settlementActivity)).toBe(1);
    expect(summary.recentTransactions.every((row) => row.amount !== null)).toBe(true);
    expect(summary.scope).toBe("account");
    expect(summary.access).toEqual({ invoices: true, payments: true, settlements: true });
  });

  it("a restricted buyer member gets no invoice, payment or settlement figures (audit reproduction)", async () => {
    // Before the fix this member saw totalInvoices 2, three payments and their amounts.
    const summary = await summaryFor("Bea Buyer", [[data.a.id, "BUYER"]]);
    expectNoFinancialData(summary);
  });

  it("a user with no memberships gets no financial figures", async () => {
    const summary = await summaryFor("Nora Nobody", []);
    expectNoFinancialData(summary);
    expect(summary.scope).toBe("account");
    expect(summary.businessId).toBeNull();
  });

  it("buyer memberships in other businesses do not add to an owner's figures", async () => {
    const summary = await summaryFor("Mixed Member", [
      [data.a.id, "OWNER"],
      [data.b.id, "BUYER"],
    ]);
    expect(figures(summary)).toEqual(FULL_A);
    expect(references(summary)).toEqual(data.aReferences);
    expect(summary.recentTransactions.some((row) => row.invoiceNumber === "B-0001")).toBe(false);
  });

  it("figures from several businesses add up when each membership grants the permission", async () => {
    const summary = await summaryFor("Two Hats", [
      [data.a.id, "FINANCE_OFFICER"],
      [data.b.id, "ADMINISTRATOR"],
    ]);
    expect(figures(summary)).toEqual({
      totalInvoices: 3,
      confirmedPayments: 2,
      pendingPayments: 1,
      completedSettlements: 2,
      failedTransactions: 1,
    });
    expect(references(summary)).toEqual([...data.aReferences, ...data.bReferences].sort());
  });

  it("recent transactions only list payments from businesses with payment:view", async () => {
    const summary = await summaryFor("Recent Viewer", [
      [data.a.id, "BUYER"],
      [data.b.id, "FINANCE_OFFICER"],
    ]);
    expect(references(summary)).toEqual(data.bReferences);
    expect(summary.recentTransactions.map((row) => row.invoiceNumber)).toEqual(["B-0001"]);
    expect(figures(summary)).toEqual({
      totalInvoices: 1,
      confirmedPayments: 1,
      pendingPayments: 0,
      completedSettlements: 1,
      failedTransactions: 0,
    });
  });

  it("a business owner never sees another business's records", async () => {
    const summary = await summaryFor("Solo Owner", [[data.b.id, "OWNER"]]);
    expect(figures(summary)).toEqual({
      totalInvoices: 1,
      confirmedPayments: 1,
      pendingPayments: 0,
      completedSettlements: 1,
      failedTransactions: 0,
    });
    expect(references(summary)).toEqual(data.bReferences);
  });

  it("a platform administrator keeps the platform-wide view", async () => {
    const admin = await registerAgent(app, "Ada Admin");
    await prisma.user.update({ where: { id: admin.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const response = await admin.agent.get("/api/dashboard/summary");
    expect(response.status).toBe(200);
    const summary = response.body.data as Summary;
    expect(summary.scope).toBe("platform");
    expect(summary.businessId).toBeNull();
    expect(summary.access).toEqual({ invoices: true, payments: true, settlements: true });
    expect(figures(summary)).toEqual({
      totalInvoices: 3,
      confirmedPayments: 2,
      pendingPayments: 1,
      completedSettlements: 2,
      failedTransactions: 1,
    });
  });

  it("a risk reviewer without memberships gets no business figures", async () => {
    const reviewer = await registerAgent(app, "Rita Reviewer");
    await prisma.user.update({ where: { id: reviewer.userId }, data: { platformRole: "RISK_REVIEWER" } });
    const response = await reviewer.agent.get("/api/dashboard/summary");
    expect(response.status).toBe(200);
    expectNoFinancialData(response.body.data as Summary);
  });

  it("requires authentication", async () => {
    const { default: request } = await import("supertest");
    const response = await request(app).get("/api/dashboard/summary");
    expect(response.status).toBe(401);
  });
});

describe("dashboard summary for a selected business", () => {
  let data: Seed;

  beforeEach(async () => {
    data = await seed();
  });

  /** Registers a user with memberships and returns an agent plus a helper for the selected-business summary. */
  async function member(name: string, memberships: Array<[string, BusinessRole]>) {
    const user = await registerAgent(app, name);
    for (const [businessId, role] of memberships) await addMember(businessId, user.userId, role);
    return {
      ...user,
      select: (businessId: string) => user.agent.get("/api/dashboard/summary").query({ businessId }),
    };
  }

  it.each<BusinessRole>(["OWNER", "ADMINISTRATOR", "FINANCE_OFFICER"])(
    "a %s selecting their business gets that business only, with every group visible",
    async (role) => {
      const user = await member(`Selector ${role}`, [[data.a.id, role]]);
      const response = await user.select(data.a.id);
      expect(response.status).toBe(200);
      const summary = response.body.data as Summary;
      expect(summary.scope).toBe("business");
      expect(summary.businessId).toBe(data.a.id);
      expect(summary.access).toEqual({ invoices: true, payments: true, settlements: true });
      expect(figures(summary)).toEqual(FULL_A);
      expect(references(summary)).toEqual(data.aReferences);
    },
  );

  it("a member of two businesses gets only the selected business's totals", async () => {
    const user = await member("Two Businesses", [
      [data.a.id, "FINANCE_OFFICER"],
      [data.b.id, "OWNER"],
    ]);
    const onlyB = (await user.select(data.b.id)).body.data as Summary;
    expect(onlyB.businessId).toBe(data.b.id);
    expect(figures(onlyB)).toEqual({
      totalInvoices: 1,
      confirmedPayments: 1,
      pendingPayments: 0,
      completedSettlements: 1,
      failedTransactions: 0,
    });
    expect(references(onlyB)).toEqual(data.bReferences);
    expect(activityTotal(onlyB.paymentActivity)).toBe(1);

    const onlyA = (await user.select(data.a.id)).body.data as Summary;
    expect(figures(onlyA)).toEqual(FULL_A);
    expect(references(onlyA)).toEqual(data.aReferences);

    const all = (await user.agent.get("/api/dashboard/summary")).body.data as Summary;
    expect(all.scope).toBe("account");
    expect(all.totalInvoices).toBe(3);
  });

  it("a buyer selecting their business gets every group hidden and no figures", async () => {
    const user = await member("Bea Buyer", [[data.a.id, "BUYER"]]);
    const response = await user.select(data.a.id);
    expect(response.status).toBe(200);
    const summary = response.body.data as Summary;
    expect(summary.scope).toBe("business");
    expectNoFinancialData(summary);
  });

  it("refuses a business the caller is not a member of, and one that does not exist, the same way", async () => {
    const user = await member("Outsider Owner", [[data.b.id, "OWNER"]]);
    const notMine = await user.select(data.a.id);
    const missing = await user.select("6f1c2b8e-0000-4000-8000-000000000000");
    expect(notMine.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(notMine.body.error.code).toBe("FORBIDDEN");
    expect(missing.body.error.code).toBe(notMine.body.error.code);
    expect(JSON.stringify(notMine.body)).not.toContain("Nakato");
  });

  it("refuses a selected business to a platform administrator who is not a member", async () => {
    const admin = await member("Ada Admin", []);
    await prisma.user.update({ where: { id: admin.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    expect((await admin.select(data.a.id)).status).toBe(403);
  });

  it("gives a platform administrator who is a member the business view of that business", async () => {
    const admin = await member("Member Admin", [[data.b.id, "ADMINISTRATOR"]]);
    await prisma.user.update({ where: { id: admin.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const summary = (await admin.select(data.b.id)).body.data as Summary;
    expect(summary.scope).toBe("business");
    expect(summary.totalInvoices).toBe(1);
    expect(references(summary)).toEqual(data.bReferences);
  });

  it("refuses a selected business to a risk reviewer who is not a member", async () => {
    const reviewer = await member("Rita Reviewer", []);
    await prisma.user.update({ where: { id: reviewer.userId }, data: { platformRole: "RISK_REVIEWER" } });
    expect((await reviewer.select(data.a.id)).status).toBe(403);
  });

  it("refuses a selection that is lost when the membership is removed", async () => {
    const user = await member("Former Member", [[data.a.id, "FINANCE_OFFICER"]]);
    expect((await user.select(data.a.id)).status).toBe(200);
    await prisma.businessMember.deleteMany({ where: { businessId: data.a.id, userId: user.userId } });
    expect((await user.select(data.a.id)).status).toBe(403);
  });

  it.each([
    ["not-a-uuid", "/api/dashboard/summary?businessId=not-a-uuid"],
    ["empty", "/api/dashboard/summary?businessId="],
    ["repeated", "/api/dashboard/summary?businessId=REPLACE&businessId=REPLACE"],
    ["SQL-looking", "/api/dashboard/summary?businessId=1%27%20OR%20%271%27%3D%271"],
  ])("rejects a %s business id with 400", async (_label, path) => {
    const user = await member("Bad Input", [[data.a.id, "OWNER"]]);
    const response = await user.agent.get(path.replaceAll("REPLACE", data.a.id));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_BUSINESS");
  });
});
