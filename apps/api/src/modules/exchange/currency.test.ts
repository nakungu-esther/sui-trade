import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../app";
import { env } from "../../config/env";
import type { ExchangeRateProvider, ProviderRate } from "../../lib/exchange-rates/provider";
import { ManualExchangeRateProvider, setExchangeRateProvider } from "../../lib/exchange-rates/provider";
import { prisma } from "../../lib/prisma";
import { setPayoutProvider } from "../../lib/payout/provider";
import { addMember, createBusiness, createInvoice, createPayment, createUser, registerAgent } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { screenBusinessAndOwners } from "../risk/screening.service";
import { recordPayoutResult, requestSettlement, submitSettlement } from "../settlements/settlement.service";
import { createQuote, useQuote } from "./quote.service";

const app = createApp();
const META = { ipAddress: null, userAgent: null };
const mutableEnv = env as { exchangeQuoteFeeBps: number };

type Agent = Awaited<ReturnType<typeof registerAgent>>;

async function ownerWithBusiness(name = "Amina Nakato") {
  const owner = await registerAgent(app, name);
  const business = await createBusiness(owner.userId, `${name} Trading`);
  await prisma.businessMember.deleteMany({ where: { businessId: business.id } });
  await prisma.businessMember.create({ data: { businessId: business.id, userId: owner.userId, role: "OWNER" } });
  return { owner, businessId: business.id };
}

async function admin() {
  const person = await registerAgent(app, "Platform Admin");
  await prisma.user.update({ where: { id: person.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
  return person;
}

function postQuote(agent: Agent, body: Record<string, unknown>, key = randomUUID()) {
  return agent.agent.post("/api/exchange-quotes").set("x-csrf-token", agent.csrf).set("Idempotency-Key", key).send(body);
}

function fixedProvider(rate: Partial<ProviderRate> & { rate: string }): ExchangeRateProvider {
  return {
    name: "test-feed",
    simulated: true,
    async getRate(base, quote) {
      return {
        baseCurrency: base,
        quoteCurrency: quote,
        effectiveAt: new Date(Date.now() - 1000),
        expiresAt: new Date(Date.now() + 10 * 60_000),
        sourceReference: "test",
        ...rate,
      };
    },
    async getRates() {
      return [];
    },
    async getProviderStatus() {
      return { available: true, detail: "test" };
    },
  };
}

const invoiceBody = (businessId: string, currency: string, unitPrice = "1500") => ({
  businessId,
  invoiceNumber: `INV-${randomUUID().slice(0, 6)}`,
  buyerName: "David Okello",
  buyerEmail: "david@buyer.example",
  buyerCountry: "KE",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency,
  items: [{ description: "Green coffee", quantity: "3", unitPrice }],
  tax: "0",
  discount: "0",
});

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  setExchangeRateProvider(undefined);
  setPayoutProvider(undefined);
  mutableEnv.exchangeQuoteFeeBps = 0;
  vi.useRealTimers();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("currency registry", () => {
  it("lists the enabled registry publicly and lets only administrators change it, with an audit row", async () => {
    const listed = await request(app).get("/api/currencies");
    expect(listed.status).toBe(200);
    const codes = listed.body.data.currencies.map((currency: { code: string }) => currency.code);
    expect(codes).toEqual(expect.arrayContaining(["UGX", "USD", "EUR", "KES", "TZS", "RWF", "NGN", "GBP", "ZAR", "SUI"]));
    const ugx = listed.body.data.currencies.find((currency: { code: string }) => currency.code === "UGX");
    expect(ugx).toMatchObject({ decimals: 0, type: "FIAT", symbol: "USh", enabled: true });

    const { owner, businessId } = await ownerWithBusiness();
    const denied = await owner.agent.patch("/api/currencies/NGN").set("x-csrf-token", owner.csrf).send({ enabled: false, reason: "Testing" });
    expect(denied.status).toBe(403);
    const platform = await admin();
    const disabled = await platform.agent
      .patch("/api/currencies/NGN")
      .set("x-csrf-token", platform.csrf)
      .send({ enabled: false, reason: "Not offered yet" });
    expect(disabled.status).toBe(200);
    expect(disabled.body.data.currency.enabled).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "currency.disabled" } })).toBe(1);
    const after = await request(app).get("/api/currencies");
    expect(after.body.data.currencies.map((currency: { code: string }) => currency.code)).not.toContain("NGN");

    const ngnInvoice = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "NGN"));
    expect(ngnInvoice.status).toBe(422);
    expect(ngnInvoice.body.error.code).toBe("UNSUPPORTED_CURRENCY");
  });

  it("rejects unknown codes and digital currencies for invoices, and preserves each invoice's currency and precision", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    const unknown = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "XYZ"));
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe("UNSUPPORTED_CURRENCY");
    const digital = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "SUI"));
    expect(digital.status).toBe(422);

    const ugx = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "UGX", "37000"));
    expect(ugx.status).toBe(201);
    expect(ugx.body.data.invoice).toMatchObject({ currency: "UGX", totalAmount: "111000" });
    const fractionalUgx = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "UGX", "10.5"));
    expect(fractionalUgx.status).toBe(422);
    const kes = await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "kes", "1250.25"));
    expect(kes.status).toBe(201);
    expect(kes.body.data.invoice).toMatchObject({ currency: "KES", totalAmount: "3750.75" });

    // Quoting against an invoice amount never changes the invoice.
    const invoiceId = ugx.body.data.invoice.id as string;
    const before = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    await postQuote(owner, { businessId, sourceCurrency: "UGX", targetCurrency: "USD", sourceAmount: "111000" });
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(after.currency).toBe(before.currency);
    expect(after.totalMinor).toBe(before.totalMinor);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });
});

describe("exchange quotes", () => {
  it("quotes with the mock provider, labels it simulated, records the rate once, and needs an idempotency key", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    const rates = await owner.agent.get("/api/exchange-rates");
    expect(rates.body.data.provider).toMatchObject({ name: "mock", simulated: true, available: true });

    const noKey = await owner.agent
      .post("/api/exchange-quotes")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "100.00" });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");

    const key = randomUUID();
    const first = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "100.00" }, key);
    expect(first.status).toBe(201);
    expect(first.body.data.quote).toMatchObject({
      purpose: "PREVIEW",
      sourceAmount: "100.00",
      exchangeRate: "3700",
      targetAmount: "370000",
      feeAmount: "0",
      totalAmount: "370000",
      provider: "mock",
      simulated: true,
      status: "ACTIVE",
    });
    const replay = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "100.00" }, key);
    expect(replay.headers["idempotency-replayed"]).toBe("true");
    expect(replay.body.data.quote.id).toBe(first.body.data.quote.id);
    const second = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "5" });
    expect(second.body.data.quote.exchangeRateId).toBe(first.body.data.quote.exchangeRateId);
    expect(await prisma.exchangeQuote.count()).toBe(2);
    expect(await prisma.exchangeRate.count()).toBe(1);

    const history = await owner.agent.get("/api/exchange-rates?base=USD&quote=UGX");
    expect(history.body.data.rates[0]).toMatchObject({ provider: "mock", simulated: true, rate: "3700", status: "ACTIVE" });
    expect(history.body.data.rates[0].sourceReference).toContain("MOCK");
  });

  it("keeps precision across currencies and rounds once, against the payer", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    // KES -> UGX through mock USD cross rate 3700/130 = 28.461538461538461538
    const cross = await postQuote(owner, { businessId, sourceCurrency: "KES", targetCurrency: "UGX", sourceAmount: "1.00" });
    expect(cross.body.data.quote.exchangeRate).toBe("28.461538461538461538");
    expect(cross.body.data.quote.targetAmount).toBe("29");
    // 1 UGX -> USD = 0.00027027... USD, rounded up to 0.01
    const tiny = await postQuote(owner, { businessId, sourceCurrency: "UGX", targetCurrency: "USD", sourceAmount: "1" });
    expect(tiny.body.data.quote.targetAmount).toBe("0.01");
    // 9-decimal digital target
    const sui = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "SUI", sourceAmount: "10.00" });
    expect(sui.body.data.quote.targetAmount).toBe("5.000000000");

    for (const bad of [
      { sourceAmount: "10.5", sourceCurrency: "UGX", targetCurrency: "USD" },
      { sourceAmount: "0", sourceCurrency: "USD", targetCurrency: "UGX" },
      { sourceAmount: "-5", sourceCurrency: "USD", targetCurrency: "UGX" },
      { sourceAmount: "1e3", sourceCurrency: "USD", targetCurrency: "UGX" },
      { sourceAmount: "10", sourceCurrency: "USD", targetCurrency: "USD" },
      { sourceAmount: "10", sourceCurrency: "USD", targetCurrency: "XYZ" },
    ]) {
      const response = await postQuote(owner, { businessId, ...bad });
      expect(response.status, JSON.stringify(bad)).toBe(422);
    }
  });

  it("applies the configured fee, rounded up, and adds it for payers and deducts it for payouts", async () => {
    mutableEnv.exchangeQuoteFeeBps = 150; // 1.5 %
    const owner = await createUser("Amina Nakato");
    const business = await createBusiness(owner.id);
    const payer = await createQuote(
      { businessId: business.id, sourceCurrency: "USD", targetCurrency: "KES", sourceAmount: "10.01", purpose: "PREVIEW", createdByUserId: owner.id },
      META,
    );
    // 10.01 USD * 130 = 1301.30 KES; 1.5 % = 19.5195 -> 19.52
    expect(payer).toMatchObject({ targetAmount: "1301.30", feeAmount: "19.52", totalAmount: "1320.82", feeBasisPoints: 150 });
    const payout = await createQuote(
      { businessId: business.id, sourceCurrency: "USD", targetCurrency: "KES", sourceAmount: "10.01", purpose: "PAYOUT", createdByUserId: owner.id },
      META,
    );
    expect(payout).toMatchObject({ targetAmount: "1301.30", feeAmount: "19.52", totalAmount: "1281.78" });
  });

  it("rejects tampered requests and refuses to reuse, mismatch or late-use a quote", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    for (const extra of [{ exchangeRate: "1" }, { targetAmount: "1" }, { totalAmount: "1" }, { feeAmount: "0" }, { purpose: "PAYMENT" }]) {
      const tampered = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "100", ...extra });
      expect(tampered.status, JSON.stringify(extra)).toBe(422);
    }
    const quote = await createQuote(
      { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmountMinor: 10_000n, purpose: "PAYMENT", createdByUserId: owner.userId },
      META,
    );
    const expectation = {
      businessId,
      purpose: "PAYMENT" as const,
      sourceCurrency: "USD",
      targetCurrency: "UGX",
      sourceAmountMinor: 10_000n,
      usedFor: "test:1",
    };
    await expect(prisma.$transaction((tx) => useQuote(tx, quote.id, { ...expectation, sourceAmountMinor: 9_999n }))).rejects.toMatchObject({
      code: "QUOTE_UNUSABLE",
    });
    await expect(prisma.$transaction((tx) => useQuote(tx, quote.id, { ...expectation, purpose: "PAYOUT" }))).rejects.toMatchObject({
      code: "QUOTE_UNUSABLE",
    });
    const other = await ownerWithBusiness("Peter Okello");
    await expect(prisma.$transaction((tx) => useQuote(tx, quote.id, { ...expectation, businessId: other.businessId }))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const used = await prisma.$transaction((tx) => useQuote(tx, quote.id, expectation));
    expect(used.totalAmountMinor).toBe(370_000n);
    await expect(prisma.$transaction((tx) => useQuote(tx, quote.id, expectation))).rejects.toMatchObject({ code: "QUOTE_UNUSABLE" });

    const late = await createQuote(
      { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmountMinor: 10_000n, purpose: "PAYMENT", createdByUserId: owner.userId },
      META,
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + (env.exchangeQuoteTtlSeconds + 1) * 1000);
    await expect(prisma.$transaction((tx) => useQuote(tx, late.id, expectation))).rejects.toMatchObject({ code: "QUOTE_UNUSABLE" });
    const listed = await owner.agent.get(`/api/exchange-quotes/${late.id}`);
    expect(listed.body.data.quote.status).toBe("EXPIRED");
  });

  it("keeps stored rates and quotes immutable in the database", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    const response = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "100" });
    const quoteId = response.body.data.quote.id as string;
    await expect(prisma.$executeRaw`UPDATE exchange_quotes SET total_amount_minor = 1 WHERE id = ${quoteId}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM exchange_quotes WHERE id = ${quoteId}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE exchange_rates SET rate = 1`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM exchange_rates`).rejects.toThrow();
    const stored = await prisma.exchangeQuote.findUniqueOrThrow({ where: { id: quoteId } });
    expect(stored.totalAmountMinor).toBe(370_000n);
  });
});

describe("exchange rates", () => {
  it("refuses when no provider is configured, and refuses zero, expired and mismatched provider rates", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    const body = { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "100" };
    setExchangeRateProvider(null);
    const none = await postQuote(owner, body);
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe("RATE_UNAVAILABLE");
    expect((await owner.agent.get("/api/exchange-rates")).body.data.provider).toMatchObject({ name: "none", available: false });

    for (const provider of [
      fixedProvider({ rate: "0" }),
      fixedProvider({ rate: "-3700" }),
      fixedProvider({ rate: "NaN" }),
      fixedProvider({ rate: "3700", expiresAt: new Date(Date.now() - 1000) }),
      fixedProvider({ rate: "3700", expiresAt: new Date(Date.now() + 5000) }),
      fixedProvider({ rate: "3700", effectiveAt: new Date(Date.now() + 3_600_000) }),
      fixedProvider({ rate: "3700", quoteCurrency: "KES" }),
    ]) {
      setExchangeRateProvider(provider);
      const response = await postQuote(owner, body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("RATE_UNAVAILABLE");
    }
    expect(await prisma.exchangeRate.count()).toBe(0);
  });

  it("serves administrator-recorded rates, validates them, and never substitutes after revocation", async () => {
    setExchangeRateProvider(new ManualExchangeRateProvider());
    const { owner, businessId } = await ownerWithBusiness();
    const platform = await admin();
    const record = (body: Record<string, unknown>) =>
      platform.agent.post("/api/exchange-rates").set("x-csrf-token", platform.csrf).send(body);
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();

    expect((await owner.agent.post("/api/exchange-rates").set("x-csrf-token", owner.csrf).send({})).status).toBe(403);
    for (const bad of [
      { rate: "0" },
      { rate: "-1" },
      { rate: "1e3" },
      { expiresAt: new Date(Date.now() + 8 * 86_400_000).toISOString() },
      { expiresAt: new Date(Date.now() - 1000).toISOString() },
      { quoteCurrency: "USD" },
      { quoteCurrency: "XYZ" },
    ]) {
      const response = await record({ baseCurrency: "USD", quoteCurrency: "UGX", rate: "3650.5", sourceReference: "Treasury desk 2026-12-16", expiresAt: inOneHour, ...bad });
      expect(response.status, JSON.stringify(bad)).toBe(422);
    }
    const older = await record({
      baseCurrency: "USD",
      quoteCurrency: "UGX",
      rate: "3600",
      sourceReference: "Treasury desk morning",
      effectiveAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: inOneHour,
    });
    expect(older.status).toBe(201);
    const newer = await record({ baseCurrency: "USD", quoteCurrency: "UGX", rate: "3650.5", sourceReference: "Treasury desk noon", expiresAt: inOneHour });
    expect(newer.body.data.rate).toMatchObject({ provider: "manual", simulated: false, rate: "3650.5" });

    const quote = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "2.00" });
    expect(quote.body.data.quote).toMatchObject({ provider: "manual", simulated: false, exchangeRate: "3650.5", targetAmount: "7301" });

    const revoked = await platform.agent
      .post(`/api/exchange-rates/${newer.body.data.rate.id}/revoke`)
      .set("x-csrf-token", platform.csrf)
      .send({ reason: "Entered against the wrong source" });
    expect(revoked.body.data.rate.status).toBe("REVOKED");
    const afterRevoke = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "2.00" });
    expect(afterRevoke.status).toBe(422);
    expect(afterRevoke.body.error.code).toBe("RATE_UNAVAILABLE");
    await expect(
      prisma.$transaction((tx) =>
        useQuote(tx, quote.body.data.quote.id, {
          businessId,
          purpose: "PREVIEW",
          sourceCurrency: "USD",
          targetCurrency: "UGX",
          sourceAmountMinor: 200n,
          usedFor: "test",
        }),
      ),
    ).rejects.toMatchObject({ code: "QUOTE_UNUSABLE" });
    expect(await prisma.auditLog.count({ where: { action: { in: ["exchange_rate.recorded", "exchange_rate.revoked"] } } })).toBe(3);
  });
});

describe("business isolation and currency summary", () => {
  it("keeps quotes and summaries inside the business and never adds currencies together", async () => {
    const { owner, businessId } = await ownerWithBusiness();
    const outsider = await ownerWithBusiness("Peter Okello");
    const quote = await postQuote(owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "10" });
    const quoteId = quote.body.data.quote.id as string;

    expect((await outsider.owner.agent.get(`/api/exchange-quotes/${quoteId}`)).status).toBe(404);
    expect((await outsider.owner.agent.get(`/api/businesses/${businessId}/exchange-quotes`)).status).toBe(403);
    expect((await outsider.owner.agent.get(`/api/businesses/${businessId}/currency-summary`)).status).toBe(403);
    const foreign = await postQuote(outsider.owner, { businessId, sourceCurrency: "USD", targetCurrency: "UGX", sourceAmount: "10" });
    expect(foreign.status).toBe(404);
    expect((await owner.agent.get(`/api/exchange-quotes/${quoteId}`)).status).toBe(200);
    const list = await owner.agent.get(`/api/businesses/${businessId}/exchange-quotes`);
    expect(list.body.data.quotes).toHaveLength(1);

    const officer = await registerAgent(app, "Sara Namakula");
    await addMember(businessId, officer.userId, "FINANCE_OFFICER");
    await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "UGX", "37000"));
    await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "UGX", "1000"));
    await owner.agent.post("/api/invoices").set("x-csrf-token", owner.csrf).send(invoiceBody(businessId, "USD", "10.50"));
    const summary = await officer.agent.get(`/api/businesses/${businessId}/currency-summary`);
    expect(summary.status).toBe(200);
    const invoices = summary.body.data.summary.invoices;
    expect(invoices).toHaveLength(2);
    expect(invoices).toEqual(
      expect.arrayContaining([
        { currency: "UGX", status: "DRAFT", amount: "114000", count: 2 },
        { currency: "USD", status: "DRAFT", amount: "31.50", count: 1 },
      ]),
    );
  });
});

describe("settlement recording", () => {
  async function confirmedSuiPayment() {
    const user = await createUser("Amina Nakato");
    const business = await createBusiness(user.id);
    const invoice = await createInvoice(business.id);
    const payment = await createPayment(business.id, invoice.id, { amount: 4_000_000_000n, expected: 4_000_000_000n });
    const asset = await prisma.supportedAsset.create({
      data: { symbol: "SUI", tokenType: "0x2::sui::SUI", network: "testnet", decimals: 9, currencyCode: "SUI" },
    });
    await prisma.paymentIntent.update({ where: { id: payment.paymentIntentId }, data: { supportedAssetId: asset.id } });
    // Payout authorization (Step 20) needs a verified business with a clear (simulated) screening.
    await prisma.business.update({ where: { id: business.id }, data: { verificationStatus: "APPROVED" } });
    await screenBusinessAndOwners(business.id, null);
    return { user, business, invoice, payment, asset };
  }

  it("records conversion, fees and net payout from a used PAYOUT quote, and completes only on provider confirmation", async () => {
    const { user, business, payment } = await confirmedSuiPayment();
    const settlement = await requestSettlement({ paymentId: payment.id, businessId: business.id, payoutCurrency: "UGX", actorUserId: user.id }, META);
    // 4 SUI at mock 7400 UGX per SUI (3700 / 0.5) = 29600 UGX; mock provider fee 1 % = 296
    expect(settlement).toMatchObject({
      status: "QUOTED",
      sourceAsset: "0x2::sui::SUI",
      sourceAmountBase: 4_000_000_000n,
      invoiceCurrency: "USD",
      payoutCurrency: "UGX",
      payoutDecimals: 0,
      estimatedPayoutMinor: 29_600n,
      expectedPayoutMinor: 29_600n,
      providerFeeMinor: 296n,
      netPayoutMinor: 29_304n,
      rateNumerator: 7400n,
      rateDenominator: 1n,
      provider: "mock",
      simulated: true,
      completedAt: null,
    });
    const quote = await prisma.exchangeQuote.findUniqueOrThrow({ where: { id: settlement.exchangeQuoteId as string } });
    expect(quote).toMatchObject({ purpose: "PAYOUT", status: "USED", usedFor: `settlement:${settlement.id}`, sourceCurrency: "SUI" });

    // The blockchain payment is confirmed, but the payout is not complete.
    const confirmed = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(settlement.completedAt).toBeNull();

    await expect(requestSettlement({ paymentId: payment.id, businessId: business.id, payoutCurrency: "UGX", actorUserId: user.id }, META)).rejects.toMatchObject({
      code: "SETTLEMENT_EXISTS",
    });
    await expect(recordPayoutResult(settlement.id, { providerReference: "anything", outcome: "COMPLETED" })).rejects.toMatchObject({
      code: "SETTLEMENT_NOT_PROCESSING",
    });
    const processing = await submitSettlement(settlement.id, user.id, META);
    expect(processing.status).toBe("PROCESSING");
    expect(processing.providerReference).toMatch(/^MOCK-PAYOUT-/);
    await expect(recordPayoutResult(settlement.id, { providerReference: "MOCK-PAYOUT-forged", outcome: "COMPLETED" })).rejects.toMatchObject({
      code: "PROVIDER_REFERENCE_MISMATCH",
    });
    const completed = await recordPayoutResult(settlement.id, { providerReference: processing.providerReference as string, outcome: "COMPLETED" });
    expect(completed.status).toBe("COMPLETED");
    expect(completed.completedAt).not.toBeNull();
    const history = await prisma.settlementStatusHistory.findMany({ where: { settlementId: settlement.id }, orderBy: { createdAt: "asc" } });
    expect(history.map((row) => row.toStatus)).toEqual(["QUOTED", "PROCESSING", "COMPLETED"]);
  });

  it("refuses unconfirmed payments, unpriced assets, digital payout currencies and a missing payout provider", async () => {
    const { user, business, invoice, payment, asset } = await confirmedSuiPayment();
    const pending = await createPayment(business.id, invoice.id, { status: "PENDING", chain: false });
    await expect(requestSettlement({ paymentId: pending.id, businessId: business.id, payoutCurrency: "UGX", actorUserId: user.id }, META)).rejects.toMatchObject({
      code: "PAYMENT_NOT_CONFIRMED",
    });
    await expect(requestSettlement({ paymentId: payment.id, businessId: business.id, payoutCurrency: "SUI", actorUserId: user.id }, META)).rejects.toMatchObject({
      code: "UNSUPPORTED_CURRENCY",
    });
    const other = await createUser("Peter Okello");
    const otherBusiness = await createBusiness(other.id, "Other Co");
    await expect(requestSettlement({ paymentId: payment.id, businessId: otherBusiness.id, payoutCurrency: "UGX", actorUserId: other.id }, META)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await prisma.supportedAsset.update({ where: { id: asset.id }, data: { currencyCode: null } });
    await expect(requestSettlement({ paymentId: payment.id, businessId: business.id, payoutCurrency: "UGX", actorUserId: user.id }, META)).rejects.toMatchObject({
      code: "ASSET_NOT_PRICED",
    });
    setPayoutProvider(null);
    await expect(requestSettlement({ paymentId: payment.id, businessId: business.id, payoutCurrency: "UGX", actorUserId: user.id }, META)).rejects.toMatchObject({
      code: "PAYOUT_UNAVAILABLE",
    });
    expect(await prisma.settlement.count()).toBe(0);
  });
});
