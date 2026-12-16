import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { env } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { verifySignature } from "../../lib/webhooks/signing";
import { addMember, createBusiness, createInvoice, createPayment, createSettlement, registerAgent } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { drainApiUsageWrites } from "./api-auth";
import { drainMerchantEvents, merchantEvents } from "./merchant-events";
import { v1RouteTemplates } from "./v1.router";
import { runWebhookDeliverySweep } from "./webhook-delivery";

const app = createApp();
type Agent = Awaited<ReturnType<typeof registerAgent>>;

// ---------------------------------------------------------------- a local webhook receiver

type Received = { headers: IncomingHttpHeaders; body: string };
let receiver: Server;
let receiverUrl = "";
let received: Received[] = [];
let respond: (res: import("node:http").ServerResponse) => void = (res) => res.writeHead(200).end("ok");

beforeAll(async () => {
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      respond(res);
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks`;
});

afterAll(async () => {
  await new Promise((resolve) => receiver.close(resolve));
});

beforeEach(async () => {
  await resetDatabase();
  received = [];
  respond = (res) => res.writeHead(200).end("ok");
});

afterEach(() => {
  env.merchantApi.keyRateLimitPerMinute = 120;
  env.merchantApi.businessRateLimitPerMinute = 600;
  env.webhooks.allowPrivateTargets = true;
  env.webhooks.maxAttempts = 8;
  env.webhooks.timeoutMs = 10_000;
});

// ---------------------------------------------------------------- helpers

const post = (who: Agent, path: string, body: unknown = {}) => who.agent.post(path).set("x-csrf-token", who.csrf).send(body as object);
const patch = (who: Agent, path: string, body: unknown = {}) => who.agent.patch(path).set("x-csrf-token", who.csrf).send(body as object);
const v1 = (key: string) => ({
  get: (path: string) => request(app).get(`/api/v1${path}`).set("authorization", `Bearer ${key}`),
  post: (path: string, body: unknown, idempotencyKey?: string) => {
    const call = request(app).post(`/api/v1${path}`).set("authorization", `Bearer ${key}`);
    return (idempotencyKey ? call.set("idempotency-key", idempotencyKey) : call).send(body as object);
  },
});

const ALL = ["business:read", "invoices:read", "invoices:write", "payment_links:read", "payment_links:write", "payments:read", "settlements:read"];

async function merchant(name = "Nakato Exports") {
  const owner = await registerAgent(app, "Amina Nakato");
  const business = await createBusiness(owner.userId, name);
  return { owner, business };
}

async function createKey(owner: Agent, businessId: string, body: Record<string, unknown> = {}) {
  const response = await post(owner, `/api/developer/businesses/${businessId}/api-keys`, { environment: "TEST", name: "Server key", permissions: ALL, ...body });
  expect(response.status).toBe(201);
  return response.body.data as { apiKey: { id: string; keyPrefix: string; businessId: string; usable: boolean }; secret: string };
}

function invoiceBody(overrides: Record<string, unknown> = {}) {
  return {
    invoiceNumber: `API-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    buyerName: "David Okello",
    buyerEmail: "david@buyer.example",
    buyerCountry: "KE",
    buyerAddress: "Plot 4, Kampala Road",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "USD",
    items: [{ description: "Coffee beans", quantity: "2", unitPrice: "10.50" }],
    tax: "1.00",
    discount: "0",
    ...overrides,
  };
}

async function endpoint(owner: Agent, businessId: string, events = ["invoice.created", "invoice.issued", "payment.confirmed"], url = receiverUrl) {
  const response = await post(owner, `/api/developer/businesses/${businessId}/webhook-endpoints`, { environment: "TEST", url, events });
  expect(response.status).toBe(201);
  return response.body.data as { endpoint: { id: string; businessId: string }; signingSecret: string };
}

// ---------------------------------------------------------------- keys

describe("API keys", () => {
  it("shows the secret once, stores only a hash, and audits creation without the secret", async () => {
    const { owner, business } = await merchant();
    const created = await createKey(owner, business.id);
    expect(created.secret).toMatch(/^sk_test_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
    expect(created.apiKey.keyPrefix).toBe(created.secret.slice(0, 20));
    expect(created.apiKey.usable).toBe(true);

    const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: created.apiKey.id } });
    expect(row.hashedSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(created.secret.slice(21));

    const listed = await owner.agent.get(`/api/developer/businesses/${business.id}/api-keys`);
    expect(listed.status).toBe(200);
    expect(listed.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(listed.body)).not.toContain(created.secret.slice(21));
    expect(listed.body.data.apiKeys[0]).not.toHaveProperty("secret");
    expect(listed.body.data.apiKeys[0]).not.toHaveProperty("hashedSecret");

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "api_key.create" } });
    expect(audit.businessId).toBe(business.id);
    expect(JSON.stringify(audit)).not.toContain(created.secret.slice(21));
    expect(audit.metadata).toMatchObject({ keyPrefix: created.apiKey.keyPrefix, environment: "TEST" });
  });

  it("puts TEST keys on a member-less sandbox business that never appears in dashboards", async () => {
    const { owner, business } = await merchant();
    const created = await createKey(owner, business.id);
    const sandbox = await prisma.business.findUniqueOrThrow({ where: { id: created.apiKey.businessId } });
    expect(sandbox).toMatchObject({ isSandbox: true, sandboxOfBusinessId: business.id, verificationStatus: "NOT_STARTED" });
    expect(await prisma.businessMember.count({ where: { businessId: sandbox.id } })).toBe(0);
    const mine = await owner.agent.get("/api/businesses");
    expect(mine.body.data.businesses.map((b: { id: string }) => b.id)).toEqual([business.id]);

    // The database refuses mixing environments, whatever the application does.
    await expect(
      prisma.apiKey.create({ data: { businessId: business.id, name: "Bad", keyPrefix: "sk_test_AAAAAAAAAAAA", hashedSecret: "0".repeat(64), environment: "TEST", permissions: ["business:read"] } }),
    ).rejects.toThrow();
    await expect(
      prisma.apiKey.create({ data: { businessId: sandbox.id, name: "Bad", keyPrefix: "sk_live_AAAAAAAAAAAA", hashedSecret: "0".repeat(64), environment: "LIVE", permissions: ["business:read"] } }),
    ).rejects.toThrow();
    await expect(prisma.business.update({ where: { id: sandbox.id }, data: { verificationStatus: "APPROVED" } })).rejects.toThrow();
  });

  it("authenticates only well-formed, known, active keys from the Authorization header", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);

    const missing = await request(app).get("/api/v1/business/profile");
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe("API_KEY_MISSING");

    const malformed = await v1("sk_test_nope").get("/business/profile");
    expect(malformed.body.error.code).toBe("API_KEY_INVALID");

    const wrongSecret = `${secret.slice(0, 21)}${"A".repeat(43)}`;
    const wrong = await v1(wrongSecret).get("/business/profile");
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe("API_KEY_INVALID");

    // A dashboard session cookie is not an API credential.
    expect((await owner.agent.get("/api/v1/business/profile")).status).toBe(401);

    const ok = await v1(secret).get("/business/profile");
    expect(ok.status).toBe(200);
    expect(ok.headers["suitrade-version"]).toBeTruthy();
    expect(ok.body.data).toMatchObject({ object: "business", sandbox: true, verificationStatus: "NOT_STARTED" });
    expect(ok.body.data.name).toContain("(Sandbox)");
    expect(ok.body.data).not.toHaveProperty("taxId");
    expect(ok.body.data).not.toHaveProperty("email");
  });

  it("revokes immediately, expires on time, and rotates with an optional overlap", async () => {
    const { owner, business } = await merchant();
    const first = await createKey(owner, business.id);
    expect((await v1(first.secret).get("/business/profile")).status).toBe(200);

    const revoked = await post(owner, `/api/developer/businesses/${business.id}/api-keys/${first.apiKey.id}/revoke`, { reason: "Leaked in a log" });
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.apiKey.status).toBe("REVOKED");
    const afterRevoke = await v1(first.secret).get("/business/profile");
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.body.error.code).toBe("API_KEY_REVOKED");
    expect((await post(owner, `/api/developer/businesses/${business.id}/api-keys/${first.apiKey.id}/revoke`, { reason: "Again" })).status).toBe(409);
    await expect(prisma.apiKey.update({ where: { id: first.apiKey.id }, data: { revokedAt: null, revokeReason: null } })).rejects.toThrow();

    const second = await createKey(owner, business.id, { expiresInDays: 30 });
    await prisma.apiKey.update({ where: { id: second.apiKey.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await v1(second.secret).get("/business/profile")).body.error.code).toBe("API_KEY_EXPIRED");

    const third = await createKey(owner, business.id);
    const rotated = await post(owner, `/api/developer/businesses/${business.id}/api-keys/${third.apiKey.id}/rotate`, { overlapMinutes: 10 });
    expect(rotated.status).toBe(201);
    expect(rotated.body.data.secret).not.toBe(third.secret);
    expect(rotated.body.data.apiKey.rotatedFromId).toBe(third.apiKey.id);
    expect(rotated.body.data.apiKey.permissions).toEqual(ALL);
    expect((await v1(rotated.body.data.secret).get("/business/profile")).status).toBe(200);
    expect((await v1(third.secret).get("/business/profile")).status).toBe(200); // still inside the overlap
    const fourth = await createKey(owner, business.id);
    const immediate = await post(owner, `/api/developer/businesses/${business.id}/api-keys/${fourth.apiKey.id}/rotate`, {});
    expect(immediate.status).toBe(201);
    expect((await v1(fourth.secret).get("/business/profile")).body.error.code).toBe("API_KEY_REVOKED");
    expect(await prisma.auditLog.count({ where: { action: { in: ["api_key.create", "api_key.revoke", "api_key.rotate"] } } })).toBe(7);
  });

  it("lets LIVE keys be created but refuses every request with them", async () => {
    const { owner, business } = await merchant();
    const live = await createKey(owner, business.id, { environment: "LIVE" });
    expect(live.secret.startsWith("sk_live_")).toBe(true);
    expect(live.apiKey.businessId).toBe(business.id);
    expect(live.apiKey.usable).toBe(false);
    const refused = await v1(live.secret).get("/business/profile");
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("LIVE_KEYS_DISABLED");
    const liveEndpoint = await post(owner, `/api/developer/businesses/${business.id}/webhook-endpoints`, { environment: "LIVE", url: receiverUrl, events: ["invoice.created"] });
    expect(liveEndpoint.status).toBe(403);
    expect(liveEndpoint.body.error.code).toBe("LIVE_MODE_DISABLED");
  });

  it("limits key management to members with developer:manage", async () => {
    const { owner, business } = await merchant();
    const finance = await registerAgent(app, "Faith Finance");
    await addMember(business.id, finance.userId, "FINANCE_OFFICER");
    const admin = await registerAgent(app, "Brian Admin");
    await addMember(business.id, admin.userId, "ADMINISTRATOR");
    expect((await post(finance, `/api/developer/businesses/${business.id}/api-keys`, { environment: "TEST", name: "X key", permissions: ["business:read"] })).status).toBe(403);
    expect((await finance.agent.get(`/api/developer/businesses/${business.id}/api-keys`)).status).toBe(403);
    expect((await post(admin, `/api/developer/businesses/${business.id}/api-keys`, { environment: "TEST", name: "Admin key", permissions: ["business:read"] })).status).toBe(201);
    const outsider = await registerAgent(app, "Olive Outsider");
    expect((await outsider.agent.get(`/api/developer/businesses/${business.id}/api-keys`)).status).toBe(403);
    // CSRF still applies to the dashboard routes.
    expect((await owner.agent.post(`/api/developer/businesses/${business.id}/api-keys`).send({ environment: "TEST", name: "No csrf", permissions: ["business:read"] })).status).toBe(403);
  });
});

// ---------------------------------------------------------------- the v1 API

describe("merchant API v1", () => {
  it("enforces key permissions on every endpoint", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id, { permissions: ["invoices:read"] });
    const api = v1(secret);
    expect((await api.get("/invoices")).status).toBe(200);
    for (const call of [api.post("/invoices", invoiceBody()), api.get("/payments"), api.get("/settlements"), api.get("/payment-links"), api.get("/business/profile")]) {
      const response = await call;
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("INSUFFICIENT_PERMISSION");
    }
  });

  it("creates and issues invoices through the existing invoice logic, without exposing buyer contact details", async () => {
    const { owner, business } = await merchant();
    const { secret, apiKey } = await createKey(owner, business.id);
    const api = v1(secret);
    const created = await api.post("/invoices", invoiceBody({ invoiceNumber: "API-1001" }));
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ object: "invoice", invoiceNumber: "API-1001", status: "DRAFT", subtotal: "21.00", tax: "1.00", total: "22.00" });
    expect(created.body.data.buyer).toEqual({ name: "David Okello", company: null, country: "KE" });
    expect(JSON.stringify(created.body)).not.toContain("david@buyer.example");
    expect(JSON.stringify(created.body)).not.toContain("Kampala Road");

    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: created.body.data.id } });
    expect(row.businessId).toBe(apiKey.businessId);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.create", entityId: row.id } });
    expect(audit.actorUserId).toBeNull();
    expect(audit.metadata).toMatchObject({ apiKeyId: apiKey.id, keyPrefix: apiKey.keyPrefix });

    const duplicate = await api.post("/invoices", invoiceBody({ invoiceNumber: "API-1001" }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("INVOICE_NUMBER_IN_USE");
    const invalid = await api.post("/invoices", { ...invoiceBody(), businessId: business.id });
    expect(invalid.status).toBe(422);

    const issued = await api.post(`/invoices/${row.id}/issue`, {});
    expect(issued.status).toBe(200);
    expect(issued.body.data.status).toBe("ISSUED");
    expect(issued.body.data.hostedUrl).toMatch(/\/invoices\/public\/[A-Za-z0-9_-]{43}$/);
    expect((await api.get(`/invoices/${row.id}`)).body.data).not.toHaveProperty("hostedUrl");
    expect((await api.post(`/invoices/${row.id}/issue`, {})).body.error.code).toBe("INVALID_TRANSITION");
  });

  it("isolates businesses, and keeps sandbox keys away from live data", async () => {
    const a = await merchant("Alpha Traders");
    const b = await merchant("Beta Traders");
    const keyA = (await createKey(a.owner, a.business.id)).secret;
    const keyB = (await createKey(b.owner, b.business.id)).secret;
    const invoiceA = (await v1(keyA).post("/invoices", invoiceBody())).body.data.id as string;
    const liveInvoice = await createInvoice(a.business.id);
    const livePayment = await createPayment(a.business.id, liveInvoice.id);

    expect((await v1(keyB).get(`/invoices/${invoiceA}`)).status).toBe(404);
    expect((await v1(keyB).get("/invoices")).body.data.total).toBe(0);
    expect((await v1(keyA).get(`/invoices/${liveInvoice.id}`)).status).toBe(404);
    expect((await v1(keyA).get(`/payments/${livePayment.id}`)).status).toBe(404);
    expect((await v1(keyA).get("/payments")).body.data.total).toBe(0);
    expect((await v1(keyA).get("/invoices/not-a-uuid")).status).toBe(404);
    expect((await v1(keyA).get("/admin/risk")).status).toBe(404);
    expect((await v1(keyA).get("/invoices")).body.data.items.map((i: { id: string }) => i.id)).toEqual([invoiceA]);
  });

  it("paginates, filters and sorts lists, and validates queries", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    const api = v1(secret);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) ids.push((await api.post("/invoices", invoiceBody())).body.data.id);
    await api.post(`/invoices/${ids[0]}/issue`, {});

    const first = await api.get("/invoices?limit=2");
    expect(first.body.data).toMatchObject({ object: "list", page: 1, limit: 2, total: 3, hasMore: true });
    expect(first.body.data.items.map((i: { id: string }) => i.id)).toEqual([ids[2], ids[1]]);
    const second = await api.get("/invoices?limit=2&page=2");
    expect(second.body.data.items.map((i: { id: string }) => i.id)).toEqual([ids[0]]);
    expect(second.body.data.hasMore).toBe(false);
    expect((await api.get("/invoices?sort=createdAt")).body.data.items[0].id).toBe(ids[0]);
    expect((await api.get("/invoices?status=ISSUED")).body.data.items.map((i: { id: string }) => i.id)).toEqual([ids[0]]);
    expect((await api.get(`/invoices?createdFrom=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).body.data.total).toBe(0);

    for (const bad of ["limit=500", "page=0", "sort=amount", "status=SHIPPED", "createdFrom=yesterday"]) {
      const response = await api.get(`/invoices?${bad}`);
      expect(response.status, bad).toBe(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("reads payments and settlements without payer addresses or provider references", async () => {
    const { owner, business } = await merchant();
    const { secret, apiKey } = await createKey(owner, business.id);
    const invoice = await createInvoice(apiKey.businessId);
    const payment = await createPayment(apiKey.businessId, invoice.id);
    await createSettlement(payment.id, apiKey.businessId, "PROCESSING", [[null, "QUOTED"], ["QUOTED", "PROCESSING"]]);
    const api = v1(secret);

    const payments = await api.get(`/payments?invoiceId=${invoice.id}`);
    expect(payments.body.data.total).toBe(1);
    expect(payments.body.data.items[0]).toMatchObject({ object: "payment", status: "CONFIRMED", amount: "5.000000000", network: "testnet" });
    expect(payments.body.data.items[0].transaction.digest).toBeTruthy();
    expect(JSON.stringify(payments.body)).not.toContain("cdcdcdcd");

    const settlements = await api.get("/settlements?status=PROCESSING");
    expect(settlements.body.data.items[0]).toMatchObject({ object: "settlement", paymentId: payment.id, status: "PROCESSING", simulated: true });
    expect(settlements.body.data.items[0].payout).toMatchObject({ currency: "UGX", expectedAmount: "18000" });
    expect(JSON.stringify(settlements.body)).not.toContain("SBX-123");
    expect((await api.get(`/settlements/${settlements.body.data.items[0].id}`)).status).toBe(200);
    expect((await api.get("/payments?status=FAILED")).body.data.total).toBe(0);
  });

  it("creates payment links that cannot be paid yet", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    const api = v1(secret);
    const created = await api.post("/payment-links", { title: "Deposit for container", amount: "250.5", currency: "usd" });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ object: "payment_link", amount: "250.50", currency: "USD", status: "ACTIVE", paymentAvailable: false, expired: false });
    expect(created.body.data.reference).toMatch(/^PL-[0-9A-F]{12}$/);
    expect((await api.get(`/payment-links/${created.body.data.id}`)).body.data.id).toBe(created.body.data.id);
    expect((await api.get("/payment-links")).body.data.total).toBe(1);

    expect((await api.post("/payment-links", { title: "Too precise", amount: "1.001", currency: "USD" })).body.error.code).toBe("INVALID_AMOUNT");
    expect((await api.post("/payment-links", { title: "Zero", amount: "0", currency: "USD" })).body.error.code).toBe("INVALID_AMOUNT");
    expect((await api.post("/payment-links", { title: "Unknown", amount: "1", currency: "XYZ" })).body.error.code).toBe("UNSUPPORTED_CURRENCY");
    expect((await api.post("/payment-links", { title: "Past", amount: "1", currency: "USD", expiresAt: "2020-01-01T00:00:00Z" })).body.error.code).toBe("INVALID_EXPIRY");
    expect((await api.post("/payment-links", { title: "Extra", amount: "1", currency: "USD", paid: true })).status).toBe(422);
  });

  it("replays idempotent writes, rejects key reuse with another body, and is safe under concurrency", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    const api = v1(secret);
    const body = invoiceBody({ invoiceNumber: "IDEM-1" });

    const first = await api.post("/invoices", body, "order-1001-create");
    const replay = await api.post("/invoices", body, "order-1001-create");
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.headers["idempotency-replayed"]).toBe("true");
    expect(replay.body.data.id).toBe(first.body.data.id);

    const mismatch = await api.post("/invoices", invoiceBody({ invoiceNumber: "IDEM-2" }), "order-1001-create");
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await api.post("/invoices", body, "bad key!")).body.error.code).toBe("INVALID_IDEMPOTENCY_KEY");

    // A rotated key of the same business shares the idempotency scope.
    const other = await createKey(owner, business.id);
    expect((await v1(other.secret).post("/invoices", body, "order-1001-create")).body.data.id).toBe(first.body.data.id);

    const concurrentBody = invoiceBody({ invoiceNumber: "IDEM-3" });
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post("/invoices", concurrentBody, "order-1002-create")));
    for (const response of results) expect([201, 409]).toContain(response.status);
    expect(results.filter((response) => response.status === 201 && !response.headers["idempotency-replayed"]).length).toBe(1);
    expect(await prisma.invoice.count({ where: { invoiceNumber: { in: ["IDEM-1", "IDEM-2", "IDEM-3"] } } })).toBe(2);

    const otherBusiness = await merchant("Gamma Traders");
    const gammaKey = (await createKey(otherBusiness.owner, otherBusiness.business.id)).secret;
    const separate = await v1(gammaKey).post("/invoices", body, "order-1001-create");
    expect(separate.status).toBe(201);
    expect(separate.body.data.id).not.toBe(first.body.data.id);
  });

  it("rate limits per key and per business, and records usage without secrets", async () => {
    const { owner, business } = await merchant();
    const first = await createKey(owner, business.id);
    const second = await createKey(owner, business.id);
    env.merchantApi.keyRateLimitPerMinute = 3;
    for (let index = 0; index < 3; index += 1) expect((await v1(first.secret).get("/invoices")).status).toBe(200);
    const limited = await v1(first.secret).get("/invoices");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: "RATE_LIMITED", details: { scope: "key" } });
    expect(limited.headers["ratelimit-policy"] ?? limited.headers.ratelimit).toBeTruthy();

    env.merchantApi.keyRateLimitPerMinute = 100;
    env.merchantApi.businessRateLimitPerMinute = 5;
    // The business budget counts every key: the first key's three accepted requests already count.
    expect((await v1(second.secret).get("/invoices")).status).toBe(200);
    expect((await v1(second.secret).get("/invoices")).status).toBe(200);
    const businessLimited = await v1(second.secret).get("/invoices");
    expect(businessLimited.status).toBe(429);
    expect(businessLimited.body.error.details.scope).toBe("business");

    await drainApiUsageWrites();
    const logs = await prisma.apiRequestLog.findMany({ where: { businessId: first.apiKey.businessId } });
    expect(logs.length).toBeGreaterThanOrEqual(6);
    expect(logs.filter((log) => log.rateLimited)).toHaveLength(2);
    expect(new Set(logs.map((log) => log.route))).toEqual(new Set(["/api/v1/invoices"]));
    expect(JSON.stringify(logs)).not.toContain(first.secret.slice(21));

    const usage = await owner.agent.get(`/api/developer/businesses/${business.id}/usage?hours=1`);
    expect(usage.body.data.requests).toBe(logs.length);
    expect(usage.body.data.rateLimited).toBe(2);
    const stranger = await merchant("Other Co");
    expect((await stranger.owner.agent.get(`/api/developer/businesses/${stranger.business.id}/usage`)).body.data.requests).toBe(0);
    expect((await stranger.owner.agent.get(`/api/developer/businesses/${business.id}/usage`)).status).toBe(403);
  });

  it("publishes an OpenAPI 3.1 document that matches the router exactly", async () => {
    const response = await request(app).get("/api/v1/openapi.json");
    expect(response.status).toBe(200);
    expect(response.body.openapi).toBe("3.1.0");
    const documented = Object.entries(response.body.paths as Record<string, Record<string, unknown>>)
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`))
      .sort();
    expect(documented).toEqual([...v1RouteTemplates()].sort());
    expect(Object.keys(response.body.webhooks)).toHaveLength(13);
    for (const [path, methods] of Object.entries(response.body.paths as Record<string, Record<string, { security?: unknown[]; "x-required-permission"?: string }>>)) {
      for (const operation of Object.values(methods)) {
        if (path !== "/openapi.json") expect(operation["x-required-permission"], path).toBeTruthy();
      }
    }
  });
});

// ---------------------------------------------------------------- webhooks

async function deliveredEvents() {
  await drainMerchantEvents();
  return received.map((entry) => ({ ...entry, event: JSON.parse(entry.body) as { id: string; type: string; simulated: boolean; livemode: boolean; data: { object: Record<string, unknown> } } }));
}

describe("webhooks", () => {
  it("delivers signed events from backend actions, once per event", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    const hook = await endpoint(owner, business.id);
    expect(hook.signingSecret).toMatch(/^whsec_/);
    const stored = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.endpoint.id } });
    expect(JSON.stringify(stored)).not.toContain(hook.signingSecret.slice(6));

    const created = await v1(secret).post("/invoices", invoiceBody());
    const events = await deliveredEvents();
    expect(events).toHaveLength(1);
    const [delivery] = events;
    expect(delivery!.event).toMatchObject({ type: "invoice.created", livemode: false, simulated: false });
    expect(delivery!.event.data.object.id).toBe(created.body.data.id);
    expect(delivery!.headers["suitrade-event-id"]).toBe(delivery!.event.id);
    expect(delivery!.headers["suitrade-event-type"]).toBe("invoice.created");
    expect(delivery!.body).not.toContain("david@buyer.example");
    const check = verifySignature({ header: delivery!.headers["suitrade-signature"] as string, rawBody: delivery!.body, secret: hook.signingSecret });
    expect(check.valid).toBe(true);
    expect(String(check.valid && check.timestamp)).toBe(delivery!.headers["suitrade-timestamp"]);

    // Producing the same event again records nothing new.
    merchantEvents.invoiceCreated(created.body.data.id);
    await drainMerchantEvents();
    expect(await prisma.merchantEvent.count({ where: { eventType: "invoice.created" } })).toBe(1);
    expect(received).toHaveLength(1);
    expect((await prisma.webhookDelivery.findFirstOrThrow()).deliveryStatus).toBe("DELIVERED");
    await expect(prisma.merchantEvent.updateMany({ data: { simulated: true } })).rejects.toThrow();

    // Unsubscribed event types are recorded but not delivered.
    await v1(secret).post("/payment-links", { title: "Not subscribed", amount: "5", currency: "USD" });
    await drainMerchantEvents();
    expect(await prisma.merchantEvent.count({ where: { eventType: "payment_link.created" } })).toBe(1);
    expect(received).toHaveLength(1);
  });

  it("never announces a payment that the backend has not verified", async () => {
    const { owner, business } = await merchant();
    const { apiKey } = await createKey(owner, business.id);
    await endpoint(owner, business.id, ["payment.confirmed"]);
    const invoice = await createInvoice(apiKey.businessId);
    const pending = await createPayment(apiKey.businessId, invoice.id, { status: "PENDING", chain: false });
    merchantEvents.paymentConfirmed(pending.id);
    const failedChain = await createPayment(apiKey.businessId, (await createInvoice(apiKey.businessId)).id, { chain: { execution: "FAILURE" } });
    merchantEvents.paymentConfirmed(failedChain.id);
    expect(await deliveredEvents()).toHaveLength(0);
    expect(await prisma.merchantEvent.count()).toBe(0);

    const verified = await createPayment(apiKey.businessId, (await createInvoice(apiKey.businessId)).id);
    merchantEvents.paymentConfirmed(verified.id);
    const events = await deliveredEvents();
    expect(events.map((entry) => entry.event.type)).toEqual(["payment.confirmed"]);
    expect(events[0]!.event.data.object).toMatchObject({ id: verified.id, status: "CONFIRMED" });
  });

  it("retries failures with backoff, exhausts after the limit, and supports manual retry", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    await endpoint(owner, business.id, ["invoice.created"]);
    env.webhooks.maxAttempts = 2;
    respond = (res) => res.writeHead(500).end("database down");

    const before = Date.now();
    await v1(secret).post("/invoices", invoiceBody());
    await drainMerchantEvents();
    let delivery = await prisma.webhookDelivery.findFirstOrThrow();
    expect(delivery).toMatchObject({ deliveryStatus: "FAILED", attemptCount: 1, responseStatus: 500, responseBodySummary: "database down" });
    expect(delivery.nextRetryAt!.getTime()).toBeGreaterThanOrEqual(before + 30_000);

    // Not due yet: the sweep leaves it alone.
    expect((await runWebhookDeliverySweep()).attempted).toBe(0);
    await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { nextRetryAt: new Date(Date.now() - 1000) } });
    await runWebhookDeliverySweep();
    delivery = await prisma.webhookDelivery.findFirstOrThrow();
    expect(delivery).toMatchObject({ deliveryStatus: "EXHAUSTED", attemptCount: 2, nextRetryAt: null });
    expect(received).toHaveLength(2);
    expect(received[0]!.headers["suitrade-event-id"]).toBe(received[1]!.headers["suitrade-event-id"]);
    expect(received[0]!.body).toBe(received[1]!.body);
    expect((await prisma.webhookEndpoint.findFirstOrThrow()).consecutiveFailures).toBe(2);

    respond = (res) => res.writeHead(204).end();
    const retried = await post(owner, `/api/developer/businesses/${business.id}/webhook-deliveries/${delivery.id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body.data.delivery).toMatchObject({ deliveryStatus: "DELIVERED", attemptCount: 3, responseStatus: 204 });
    expect((await post(owner, `/api/developer/businesses/${business.id}/webhook-deliveries/${delivery.id}/retry`)).status).toBe(409);

    const history = await owner.agent.get(`/api/developer/businesses/${business.id}/webhook-deliveries?status=DELIVERED`);
    expect(history.body.data.total).toBe(1);
    const detail = await owner.agent.get(`/api/developer/businesses/${business.id}/webhook-deliveries/${delivery.id}`);
    expect(detail.body.data.payload.type).toBe("invoice.created");
  });

  it("treats redirects and slow endpoints as failures, and recovers interrupted attempts", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    await endpoint(owner, business.id, ["invoice.created"]);
    respond = (res) => res.writeHead(302, { location: "http://169.254.169.254/" }).end();
    await v1(secret).post("/invoices", invoiceBody());
    await drainMerchantEvents();
    let delivery = await prisma.webhookDelivery.findFirstOrThrow();
    expect(delivery).toMatchObject({ deliveryStatus: "FAILED", responseStatus: 302, lastError: "Redirects are not followed" });
    expect(received).toHaveLength(1);

    env.webhooks.timeoutMs = 300;
    respond = (res) => setTimeout(() => res.writeHead(200).end("late"), 1500);
    await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { nextRetryAt: new Date(0) } });
    await runWebhookDeliverySweep();
    delivery = await prisma.webhookDelivery.findFirstOrThrow();
    expect(delivery.deliveryStatus).toBe("FAILED");
    expect(delivery.lastError).toMatch(/No response within 300 ms/);

    await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { deliveryStatus: "DELIVERING", lastAttemptAt: new Date(Date.now() - 10 * 60_000) } });
    const swept = await runWebhookDeliverySweep();
    expect(swept.recovered).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1600));
  });

  it("blocks private and metadata targets at registration and again at delivery", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    const hook = await endpoint(owner, business.id, ["invoice.created"]); // allowed while private targets are allowed
    env.webhooks.allowPrivateTargets = false;
    for (const url of [receiverUrl, "http://169.254.169.254/latest/meta-data", "http://localhost:8080/x", "http://metadata.google.internal/", "http://[::1]/x"]) {
      const response = await post(owner, `/api/developer/businesses/${business.id}/webhook-endpoints`, { environment: "TEST", url, events: ["invoice.created"] });
      expect(response.status, url).toBe(422);
      expect(response.body.error.code).toBe("WEBHOOK_URL_NOT_ALLOWED");
    }
    expect((await patch(owner, `/api/developer/businesses/${business.id}/webhook-endpoints/${hook.endpoint.id}`, { url: "http://10.0.0.8/hook" })).status).toBe(422);

    await v1(secret).post("/invoices", invoiceBody());
    await drainMerchantEvents();
    expect(received).toHaveLength(0);
    const delivery = await prisma.webhookDelivery.findFirstOrThrow();
    expect(delivery.deliveryStatus).toBe("FAILED");
    expect(delivery.lastError).toMatch(/private, loopback or reserved/);
  });

  it("rotates signing secrets with a 24-hour overlap, tests connectivity, and disables endpoints", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    const hook = await endpoint(owner, business.id, ["invoice.created"]);
    const rotated = await post(owner, `/api/developer/businesses/${business.id}/webhook-endpoints/${hook.endpoint.id}/rotate-secret`);
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.signingSecret).not.toBe(hook.signingSecret);
    expect(rotated.body.data.endpoint.previousSecretActiveUntil).toBeTruthy();

    const tested = await post(owner, `/api/developer/businesses/${business.id}/webhook-endpoints/${hook.endpoint.id}/test`);
    expect(tested.body.data).toMatchObject({ delivered: true, responseStatus: 200 });
    const testEvent = JSON.parse(received[0]!.body);
    expect(testEvent).toMatchObject({ type: "webhook.test", simulated: true });
    const header = received[0]!.headers["suitrade-signature"] as string;
    expect(header.split(",").filter((part) => part.startsWith("v1="))).toHaveLength(2);
    expect(verifySignature({ header, rawBody: received[0]!.body, secret: hook.signingSecret }).valid).toBe(true);
    expect(verifySignature({ header, rawBody: received[0]!.body, secret: rotated.body.data.signingSecret }).valid).toBe(true);

    const disabled = await patch(owner, `/api/developer/businesses/${business.id}/webhook-endpoints/${hook.endpoint.id}`, { status: "DISABLED" });
    expect(disabled.body.data.endpoint.status).toBe("DISABLED");
    await v1(secret).post("/invoices", invoiceBody());
    await drainMerchantEvents();
    expect(received).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "webhook_endpoint." } } })).toBe(4);

    const stranger = await merchant("Other Co");
    expect((await stranger.owner.agent.get(`/api/developer/businesses/${business.id}/webhook-endpoints`)).status).toBe(403);
    expect((await post(stranger.owner, `/api/developer/businesses/${stranger.business.id}/webhook-endpoints/${hook.endpoint.id}/test`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------- sandbox and monitoring

describe("sandbox simulator", () => {
  it("emits labelled simulated events without creating payments or changing invoices", async () => {
    const { owner, business } = await merchant();
    const { secret } = await createKey(owner, business.id);
    await endpoint(owner, business.id, ["payment.confirmed", "invoice.paid", "settlement.quoted"]);
    const invoice = (await v1(secret).post("/invoices", invoiceBody())).body.data;

    const draft = await post(owner, `/api/developer/businesses/${business.id}/sandbox/simulate`, { scenario: "payment.confirmed", invoiceId: invoice.id });
    expect(draft.status).toBe(409);
    await v1(secret).post(`/invoices/${invoice.id}/issue`, {});

    for (const scenario of ["payment.confirmed", "invoice.paid", "settlement.quoted"]) {
      const simulated = await post(owner, `/api/developer/businesses/${business.id}/sandbox/simulate`, { scenario, invoiceId: invoice.id });
      expect(simulated.status, scenario).toBe(201);
      expect(simulated.body.data.deliveries).toBe(1);
    }
    const events = await deliveredEvents();
    expect(events.map((entry) => entry.event.type).sort()).toEqual(["invoice.paid", "payment.confirmed", "settlement.quoted"]);
    for (const entry of events) {
      expect(entry.event).toMatchObject({ simulated: true, livemode: false });
      expect(entry.event.data.object.simulated).toBe(true);
    }
    expect(String(events.find((entry) => entry.event.type === "payment.confirmed")!.event.data.object.id)).toMatch(/^sim_pay_/);

    expect(await prisma.payment.count()).toBe(0);
    expect(await prisma.settlement.count()).toBe(0);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status).toBe("ISSUED");

    const completed = await post(owner, `/api/developer/businesses/${business.id}/sandbox/simulate`, { scenario: "settlement.completed", invoiceId: invoice.id });
    expect(completed.status).toBe(422);
    const liveInvoice = await createInvoice(business.id);
    const live = await post(owner, `/api/developer/businesses/${business.id}/sandbox/simulate`, { scenario: "payment.confirmed", invoiceId: liveInvoice.id });
    expect(live.status).toBe(404);
  });
});

describe("platform monitoring", () => {
  it("is for platform administrators and reports keys, deliveries and suspicious activity", async () => {
    const { owner, business } = await merchant();
    const first = await createKey(owner, business.id);
    await post(owner, `/api/developer/businesses/${business.id}/api-keys/${first.apiKey.id}/revoke`, { reason: "Rotated out" });
    for (let index = 0; index < 5; index += 1) await v1(first.secret).get("/invoices");
    const live = await createKey(owner, business.id, { environment: "LIVE" });
    await v1(live.secret).get("/invoices");
    await drainApiUsageWrites();

    expect((await owner.agent.get("/api/admin/developer/monitoring")).status).toBe(403);
    const admin = await registerAgent(app, "Platform Admin");
    await prisma.user.update({ where: { id: admin.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const monitoring = await admin.agent.get("/api/admin/developer/monitoring?hours=1");
    expect(monitoring.status).toBe(200);
    expect(monitoring.body.data).toMatchObject({ requests: 6, rejectedAuth: 5, keysCreated: 2, keysRevoked: 1, activeKeys: { TEST: 0, LIVE: 1 } });
    const kinds = monitoring.body.data.suspicious.map((entry: { kind: string }) => entry.kind);
    expect(kinds).toContain("revoked_key_in_use");
    expect(kinds).toContain("live_key_attempt");
  });
});
