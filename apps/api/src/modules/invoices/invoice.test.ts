import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();

function person(name: string) {
  return {
    fullName: name,
    email: `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`,
    password: "correct-horse-battery-1",
  };
}

async function register(name: string) {
  const agent = request.agent(app);
  const account = person(name);
  const response = await agent.post("/api/auth/register").send(account);
  return { agent, account, csrf: response.body.data.csrfToken as string, userId: response.body.data.user.id as string };
}

function invoiceBody(businessId: string, invoiceNumber = "INV-1001") {
  return {
    businessId,
    invoiceNumber,
    buyerName: "David Okello",
    buyerEmail: "david@buyer.example",
    buyerCompany: "Okello Imports",
    buyerCountry: "ke",
    buyerAddress: "Nairobi",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "USD",
    items: [
      { description: "Coffee", quantity: "2.5", unitPrice: "10.00" },
      { description: "Bags", quantity: "1", unitPrice: "4.50" },
    ],
    tax: "1.25",
    discount: "0.50",
    notes: "Ship in December",
    terms: "Due on receipt",
  };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("invoices", () => {
  it("creates a draft with server-side totals and a hashed public token", async () => {
    const owner = await register("Amina Nakato");
    const business = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send({
      businessName: "Nakato Exports",
      businessType: "Limited company",
      country: "UG",
      businessAddress: "Plot 12 Kampala Road",
      contactEmail: "office@nakato.example",
      contactPhone: "+256700000000",
    });
    const businessId = business.body.data.business.id as string;
    const created = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId));
    expect(created.status).toBe(201);
    expect(created.body.data.invoice.status).toBe("DRAFT");
    expect(created.body.data.invoice.subtotal).toBe("29.50");
    expect(created.body.data.invoice.tax).toBe("1.25");
    expect(created.body.data.invoice.discount).toBe("0.50");
    expect(created.body.data.invoice.totalAmount).toBe("30.25");
    expect(created.body.data.invoice.buyerCountry).toBe("KE");
    const token = created.body.data.invoice.publicToken as string;
    const stored = await prisma.invoice.findUnique({ where: { id: created.body.data.invoice.id as string } });
    expect(stored?.publicTokenHash).toBe(sha256(token));
    expect(stored?.publicTokenHash).not.toBe(token);
    expect(JSON.stringify(created.body)).not.toContain(stored?.publicTokenHash);
    const audit = await prisma.auditLog.findFirst({ where: { action: "invoice.create" } });
    expect(audit?.actorUserId).toBe(owner.userId);

    const hidden = await request(app).get(`/api/invoices/public/${token}`);
    expect(hidden.status).toBe(404);
    const anonymous = await request(app).get(`/api/invoices/${created.body.data.invoice.id}`);
    expect(anonymous.status).toBe(401);
  });

  it("rejects a duplicate invoice number, a bad due date, and another business's invoice", async () => {
    const owner = await register("Amina Nakato");
    const other = await register("Peter Outsider");
    const business = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send({
      businessName: "Nakato Exports",
      businessType: "Limited company",
      country: "UG",
      businessAddress: "Plot 12 Kampala Road",
      contactEmail: "office@nakato.example",
      contactPhone: "+256700000000",
    });
    const businessId = business.body.data.business.id as string;
    const first = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId));
    expect(first.status).toBe(201);
    const duplicate = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("INVOICE_NUMBER_IN_USE");
    const dates = await owner.agent
      .post("/api/invoices")
      .set("x-csrf-token", owner.csrf)
      .send({ ...invoiceBody(businessId, "INV-1002"), dueDate: "2026-11-01" });
    expect(dates.status).toBe(422);

    const found = await owner.agent.get("/api/invoices").query({ q: "David", status: "DRAFT" });
    expect(found.body.data.total).toBe(1);
    expect((await owner.agent.get("/api/invoices").query({ q: "missing-buyer" })).body.data.total).toBe(0);

    const invoiceId = first.body.data.invoice.id as string;
    expect((await other.agent.get(`/api/invoices/${invoiceId}`)).status).toBe(404);
    expect((await other.agent.get("/api/invoices")).body.data.total).toBe(0);

    const buyer = await register("Buyer Account");
    await prisma.businessMember.create({ data: { businessId, userId: buyer.userId, role: "BUYER" } });
    expect((await buyer.agent.get(`/api/invoices/${invoiceId}`)).status).toBe(404);
  });

  it("edits a draft, then issues and cancels only through valid transitions", async () => {
    const owner = await register("Amina Nakato");
    const finance = await register("Sara Finance");
    const business = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send({
      businessName: "Nakato Exports",
      businessType: "Limited company",
      country: "UG",
      businessAddress: "Plot 12 Kampala Road",
      contactEmail: "office@nakato.example",
      contactPhone: "+256700000000",
    });
    const businessId = business.body.data.business.id as string;
    await prisma.businessMember.create({ data: { businessId, userId: finance.userId, role: "FINANCE_OFFICER" } });
    const created = await finance.agent.post("/api/invoices").set("x-csrf-token", finance.csrf).send(invoiceBody(businessId, "INV-2001"));
    expect(created.status).toBe(201);
    const invoiceId = created.body.data.invoice.id as string;

    const { businessId: _ignored, ...draft } = invoiceBody(businessId, "INV-2001");
    const edited = await finance.agent
      .patch(`/api/invoices/${invoiceId}`)
      .set("x-csrf-token", finance.csrf)
      .send({ ...draft, tax: "0.00", discount: "0.00" });
    expect(edited.status).toBe(200);
    expect(edited.body.data.invoice.totalAmount).toBe("29.50");

    const issued = await finance.agent.post(`/api/invoices/${invoiceId}/issue`).set("x-csrf-token", finance.csrf);
    expect(issued.status).toBe(200);
    expect(issued.body.data.invoice.status).toBe("ISSUED");
    const token = issued.body.data.invoice.publicToken as string;
    const locked = await finance.agent
      .patch(`/api/invoices/${invoiceId}`)
      .set("x-csrf-token", finance.csrf)
      .send({ ...draft, tax: "0.00", discount: "0.00" });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe("INVOICE_LOCKED");
    const again = await finance.agent.post(`/api/invoices/${invoiceId}/issue`).set("x-csrf-token", finance.csrf);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("INVALID_TRANSITION");

    const pub = await request(app).get(`/api/invoices/public/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.data.invoice.invoiceNumber).toBe("INV-2001");
    expect(pub.body.data.invoice.paymentEnabled).toBe(false);
    expect(pub.body.data.invoice.businessId).toBeUndefined();
    expect((await request(app).get("/api/invoices/public/not-a-real-token")).status).toBe(404);

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { publicTokenExpiresAt: new Date(Date.now() - 60_000) },
    });
    const expired = await request(app).get(`/api/invoices/public/${token}`);
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe("TOKEN_EXPIRED");

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { publicTokenExpiresAt: new Date(Date.now() + 86_400_000) },
    });
    const cancelled = await owner.agent.post(`/api/invoices/${invoiceId}/cancel`).set("x-csrf-token", owner.csrf);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.invoice.status).toBe("CANCELLED");
    const cancelledAgain = await owner.agent.post(`/api/invoices/${invoiceId}/cancel`).set("x-csrf-token", owner.csrf);
    expect(cancelledAgain.status).toBe(409);
  });
});
