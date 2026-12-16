import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { prisma } from "../../lib/prisma";
import { registerAgent } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();
type Agent = Awaited<ReturnType<typeof registerAgent>>;

async function createBusiness(owner: Agent, name: string) {
  const response = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send({
    businessName: name,
    businessType: "Limited company",
    country: "UG",
    businessAddress: "Plot 12 Kampala Road",
    contactEmail: "office@example.com",
    contactPhone: "+256700000000",
  });
  expect(response.status).toBe(201);
  return response.body.data.business.id as string;
}

function body(businessId: string, overrides: Record<string, unknown> = {}) {
  return {
    businessId,
    invoiceNumber: "INV-1001",
    buyerName: "David Okello",
    buyerEmail: "david@buyer.example",
    buyerCompany: "Okello Imports",
    buyerCountry: "KE",
    buyerAddress: "Moi Avenue, Nairobi",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "USD",
    items: [{ description: "Coffee", quantity: "2", unitPrice: "10.00" }],
    tax: "0.00",
    discount: "0.00",
    notes: "Thank you",
    terms: "Net 30",
    ...overrides,
  };
}

async function createInvoice(actor: Agent, businessId: string, overrides: Record<string, unknown> = {}) {
  const response = await actor.agent.post("/api/invoices").set("x-csrf-token", actor.csrf).send(body(businessId, overrides));
  return response;
}

const post = (actor: Agent, path: string) => actor.agent.post(path).set("x-csrf-token", actor.csrf);

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("invoice calculations", () => {
  it("computes totals on the server and rejects client-supplied totals", async () => {
    const owner = await registerAgent(app, "Amina Nakato");
    const businessId = await createBusiness(owner, "Nakato Exports");

    const rounding = await createInvoice(owner, businessId, {
      items: [
        { description: "Beans", quantity: "0.333333", unitPrice: "1.00" },
        { description: "Bags", quantity: "3", unitPrice: "0.10" },
      ],
      tax: "0.07",
      discount: "0.05",
    });
    expect(rounding.status).toBe(201);
    // 0.333333 x 1.00 rounds half up to 0.33. 3 x 0.10 is 0.30 exactly, with no float drift.
    expect(rounding.body.data.invoice.items.map((item: { lineTotal: string }) => item.lineTotal)).toEqual(["0.33", "0.30"]);
    expect(rounding.body.data.invoice.subtotal).toBe("0.63");
    expect(rounding.body.data.invoice.totalAmount).toBe("0.65");

    const ugx = await createInvoice(owner, businessId, {
      invoiceNumber: "INV-UGX",
      currency: "UGX",
      items: [{ description: "Transport", quantity: "1.5", unitPrice: "150001" }],
      tax: "0",
      discount: "0",
    });
    expect(ugx.status).toBe(201);
    expect(ugx.body.data.invoice.totalAmount).toBe("225002");

    const forged = await createInvoice(owner, businessId, { invoiceNumber: "INV-FORGED", totalAmount: "1.00", subtotal: "1.00" });
    expect(forged.status).toBe(422);

    for (const overrides of [
      { invoiceNumber: "INV-A", items: [{ description: "x", quantity: "1", unitPrice: "10.001" }] },
      { invoiceNumber: "INV-B", items: [{ description: "x", quantity: "-1", unitPrice: "1.00" }] },
      { invoiceNumber: "INV-C", discount: "100.00" },
      { invoiceNumber: "INV-D", items: [] },
      { invoiceNumber: "INV-E", currency: "BTC" },
    ]) {
      expect((await createInvoice(owner, businessId, overrides)).status).toBe(422);
    }
    expect(await prisma.invoice.count()).toBe(2);
  });
});

describe("invoice permissions and isolation", () => {
  it("lets a finance officer manage invoices, but not a buyer or a non-member", async () => {
    const owner = await registerAgent(app, "Amina Nakato");
    const finance = await registerAgent(app, "Sara Finance");
    const buyer = await registerAgent(app, "Ben Buyer");
    const outsider = await registerAgent(app, "Olga Outsider");
    const businessId = await createBusiness(owner, "Nakato Exports");
    await prisma.businessMember.createMany({
      data: [
        { businessId, userId: finance.userId, role: "FINANCE_OFFICER" },
        { businessId, userId: buyer.userId, role: "BUYER" },
      ],
    });

    const created = await createInvoice(finance, businessId);
    expect(created.status).toBe(201);
    const invoiceId = created.body.data.invoice.id as string;
    expect((await post(finance, `/api/invoices/${invoiceId}/issue`)).status).toBe(200);

    for (const actor of [buyer, outsider]) {
      expect((await createInvoice(actor, businessId, { invoiceNumber: "INV-NOPE" })).status).toBe(404);
      expect((await actor.agent.get(`/api/invoices/${invoiceId}`)).status).toBe(404);
      expect((await post(actor, `/api/invoices/${invoiceId}/cancel`)).status).toBe(404);
      expect((await post(actor, `/api/invoices/${invoiceId}/public-link`)).status).toBe(404);
      expect((await actor.agent.get("/api/invoices").query({ businessId })).status).toBe(404);
    }
    expect(await prisma.invoice.count()).toBe(1);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");

    const audit = await prisma.auditLog.findMany({ where: { entityId: invoiceId }, orderBy: { createdAt: "asc" } });
    expect(audit.map((row) => [row.action, row.actorUserId])).toEqual([
      ["invoice.create", finance.userId],
      ["invoice.issue", finance.userId],
    ]);
  });

  it("keeps two businesses' invoices apart, including the same invoice number", async () => {
    const ownerA = await registerAgent(app, "Amina Nakato");
    const ownerB = await registerAgent(app, "Brian Mugisha");
    const businessA = await createBusiness(ownerA, "Nakato Exports");
    const businessB = await createBusiness(ownerB, "Mugisha Trading");

    const invoiceA = await createInvoice(ownerA, businessA);
    const invoiceB = await createInvoice(ownerB, businessB);
    // Invoice numbers are unique per business, not globally.
    expect(invoiceA.status).toBe(201);
    expect(invoiceB.status).toBe(201);
    const idB = invoiceB.body.data.invoice.id as string;

    const listA = await ownerA.agent.get("/api/invoices");
    expect(listA.body.data.total).toBe(1);
    expect(listA.body.data.invoices[0].businessId).toBe(businessA);
    expect((await ownerA.agent.get(`/api/invoices/${idB}`)).status).toBe(404);
    const { businessId: _ignored, ...draft } = body(businessB, { notes: "changed" });
    expect((await ownerA.agent.patch(`/api/invoices/${idB}`).set("x-csrf-token", ownerA.csrf).send(draft)).status).toBe(404);
    expect((await post(ownerA, `/api/invoices/${idB}/issue`)).status).toBe(404);
    // Creating into someone else's business is refused too.
    expect((await createInvoice(ownerA, businessB, { invoiceNumber: "INV-INTRUDER" })).status).toBe(404);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: idB } })).status).toBe("DRAFT");
  });
});

describe("invoice status transitions", () => {
  it("expires an issued invoice after its due date and blocks invalid transitions", async () => {
    const owner = await registerAgent(app, "Amina Nakato");
    const businessId = await createBusiness(owner, "Nakato Exports");
    const draft = (await createInvoice(owner, businessId)).body.data.invoice.id as string;

    expect((await post(owner, `/api/invoices/${draft}/public-link`)).status).toBe(409);
    expect((await post(owner, `/api/invoices/${draft}/cancel`)).status).toBe(200);
    const reissue = await post(owner, `/api/invoices/${draft}/issue`);
    expect(reissue.status).toBe(409);
    expect(reissue.body.error.code).toBe("INVALID_TRANSITION");
    const { businessId: _ignored, ...edit } = body(businessId);
    expect((await owner.agent.patch(`/api/invoices/${draft}`).set("x-csrf-token", owner.csrf).send(edit)).status).toBe(409);

    const issuedResponse = await createInvoice(owner, businessId, { invoiceNumber: "INV-2002" });
    const issuedId = issuedResponse.body.data.invoice.id as string;
    const issued = await post(owner, `/api/invoices/${issuedId}/issue`);
    const token = issued.body.data.invoice.publicToken as string;
    await prisma.invoice.update({ where: { id: issuedId }, data: { dueAt: new Date(Date.now() - 60_000) } });

    const read = await owner.agent.get(`/api/invoices/${issuedId}`);
    expect(read.body.data.invoice.status).toBe("EXPIRED");
    expect((await request(app).get(`/api/invoices/public/${token}`)).body.data.invoice.status).toBe("EXPIRED");
    const cancelExpired = await post(owner, `/api/invoices/${issuedId}/cancel`);
    expect(cancelExpired.status).toBe(409);
    expect(cancelExpired.body.error.code).toBe("INVALID_TRANSITION");
    // There is no endpoint that marks an invoice paid.
    expect((await post(owner, `/api/invoices/${issuedId}/pay`)).status).toBe(404);
  });
});

describe("public invoice links", () => {
  it("returns only buyer-facing fields and stops working when the link is replaced", async () => {
    const owner = await registerAgent(app, "Amina Nakato");
    const businessId = await createBusiness(owner, "Nakato Exports");
    const invoiceId = (await createInvoice(owner, businessId)).body.data.invoice.id as string;
    const first = (await post(owner, `/api/invoices/${invoiceId}/issue`)).body.data.invoice.publicToken as string;
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const view = await request(app).get(`/api/invoices/public/${first}`);
    expect(view.status).toBe(200);
    expect(view.headers["cache-control"]).toBe("no-store");
    expect(view.headers["x-robots-tag"]).toContain("noindex");
    const invoice = view.body.data.invoice as Record<string, unknown>;
    expect(Object.keys(invoice).sort()).toEqual(
      [
        "businessCountry",
        "businessName",
        "buyerCompany",
        "buyerName",
        "currency",
        "discount",
        "dueDate",
        "invoiceNumber",
        "issueDate",
        "items",
        "notes",
        "paymentEnabled",
        "status",
        "subtotal",
        "tax",
        "terms",
        "totalAmount",
      ].sort(),
    );
    expect(invoice.paymentEnabled).toBe(false);
    const text = JSON.stringify(view.body);
    for (const hidden of [invoiceId, businessId, "david@buyer.example", "Moi Avenue", owner.userId]) {
      expect(text).not.toContain(hidden);
    }

    const rotated = await post(owner, `/api/invoices/${invoiceId}/public-link`);
    const second = rotated.body.data.invoice.publicToken as string;
    expect(second).not.toBe(first);
    expect((await request(app).get(`/api/invoices/public/${first}`)).status).toBe(404);
    expect((await request(app).get(`/api/invoices/public/${second}`)).status).toBe(200);

    for (const bad of ["short", `${second}x`, "../../etc/passwd", "a".repeat(43).replace(/a$/, "!")]) {
      expect((await request(app).get(`/api/invoices/public/${encodeURIComponent(bad)}`)).status).toBe(404);
    }
  });
});
