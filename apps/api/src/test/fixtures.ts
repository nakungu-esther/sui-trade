import { randomBytes, randomUUID } from "node:crypto";
import type { BusinessRole } from "@suitrade/shared";
import type { Express } from "express";
import request from "supertest";
import type { InvoiceStatus, PaymentStatus, SettlementStatus } from "../../generated/prisma/client";
import { prisma } from "../lib/prisma";

/** Direct database fixtures for notification tests. HTTP flows are covered by the route tests. */

export async function createUser(name: string, status: "ACTIVE" | "SUSPENDED" = "ACTIVE") {
  return prisma.user.create({
    data: {
      fullName: name,
      email: `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`,
      passwordHash: "not-a-real-hash",
      status,
    },
  });
}

export async function createBusiness(ownerId: string, name = "Nakato Exports") {
  return prisma.business.create({
    data: {
      ownerId,
      businessName: name,
      legalName: name,
      country: "UG",
      businessType: "Limited company",
      members: { create: { userId: ownerId, role: "OWNER" } },
    },
  });
}

export async function addMember(businessId: string, userId: string, role: BusinessRole) {
  return prisma.businessMember.create({ data: { businessId, userId, role } });
}

export async function createInvoice(
  businessId: string,
  overrides: { status?: InvoiceStatus; dueAt?: Date; invoiceNumber?: string } = {},
) {
  return prisma.invoice.create({
    data: {
      businessId,
      invoiceNumber: overrides.invoiceNumber ?? `INV-${randomUUID().slice(0, 6)}`,
      status: overrides.status ?? "ISSUED",
      buyerName: "David Okello",
      buyerEmail: "david@buyer.example",
      buyerCountry: "KE",
      issueDate: new Date("2026-12-01T00:00:00.000Z"),
      currency: "USD",
      currencyDecimals: 2,
      subtotalMinor: BigInt(3025),
      totalMinor: BigInt(3025),
      dueAt: overrides.dueAt ?? new Date("2026-12-31T23:59:59.999Z"),
      publicTokenHash: randomBytes(32).toString("hex"),
    },
  });
}

export const RECIPIENT = `0x${"ab".repeat(32)}`;
export const TOKEN = "0x2::sui::SUI";

export async function createIntent(
  businessId: string,
  invoiceId: string,
  overrides: { status?: PaymentStatus; expiresAt?: Date; expected?: bigint } = {},
) {
  const wallet = await prisma.wallet.create({
    data: { businessId, walletAddress: `0x${randomBytes(32).toString("hex")}`, network: "testnet" },
  });
  return prisma.paymentIntent.create({
    data: {
      invoiceId,
      businessId,
      walletId: wallet.id,
      recipientAddress: RECIPIENT,
      tokenType: TOKEN,
      network: "testnet",
      decimals: 9,
      expectedAmountBase: overrides.expected ?? BigInt(5_000_000_000),
      status: overrides.status ?? "PENDING",
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
    },
  });
}

/** A payment with an optional on-chain verification record. */
export async function createPayment(
  businessId: string,
  invoiceId: string,
  options: {
    status?: PaymentStatus;
    amount?: bigint;
    expected?: bigint;
    chain?: false | { amount?: bigint; recipient?: string; execution?: "SUCCESS" | "FAILURE" };
  } = {},
) {
  const intent = await createIntent(businessId, invoiceId, { expected: options.expected });
  const amount = options.amount ?? BigInt(5_000_000_000);
  const status = options.status ?? "CONFIRMED";
  const payment = await prisma.payment.create({
    data: {
      reference: `PAY-${randomUUID()}`,
      paymentIntentId: intent.id,
      businessId,
      invoiceId,
      status,
      amountBase: amount,
      confirmedAt: status === "CONFIRMED" ? new Date() : null,
    },
  });
  if (options.chain !== false) {
    const chain = options.chain ?? {};
    await prisma.blockchainTransaction.create({
      data: {
        paymentId: payment.id,
        digest: randomBytes(32).toString("base64url"),
        network: "testnet",
        executionStatus: chain.execution ?? "SUCCESS",
        senderAddress: `0x${"cd".repeat(32)}`,
        recipientAddress: chain.recipient ?? RECIPIENT,
        tokenType: TOKEN,
        amountBase: chain.amount ?? amount,
        verifiedPayload: { checked: true },
        verifiedAt: new Date(),
      },
    });
  }
  return payment;
}

export async function createSettlement(
  paymentId: string,
  businessId: string,
  status: SettlementStatus,
  history: Array<[SettlementStatus | null, SettlementStatus]>,
  overrides: { providerReference?: string | null; provider?: string; simulated?: boolean; completedAt?: Date | null } = {},
) {
  return prisma.settlement.create({
    data: {
      paymentId,
      businessId,
      status,
      sourceAsset: TOKEN,
      sourceAmountBase: BigInt(5_000_000_000),
      payoutCurrency: "UGX",
      payoutDecimals: 0,
      expectedPayoutMinor: BigInt(18_000),
      provider: overrides.provider ?? "sandbox",
      providerReference: overrides.providerReference === undefined ? "SBX-123" : overrides.providerReference,
      simulated: overrides.simulated ?? true,
      completedAt: overrides.completedAt === undefined ? (status === "COMPLETED" ? new Date() : null) : overrides.completedAt,
      statusHistory: { create: history.map(([fromStatus, toStatus]) => ({ fromStatus, toStatus })) },
    },
  });
}

/** Registers through the API and returns an agent with a session cookie. */
export async function registerAgent(app: Express, name: string, userAgent = "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0") {
  const agent = request.agent(app);
  const account = {
    fullName: name,
    email: `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`,
    password: "correct-horse-battery-1",
  };
  const response = await agent.post("/api/auth/register").set("user-agent", userAgent).send(account);
  return {
    agent,
    account,
    csrf: response.body.data.csrfToken as string,
    userId: response.body.data.user.id as string,
  };
}

export async function notificationsFor(userId: string) {
  return prisma.notification.findMany({ where: { userId }, include: { deliveries: true }, orderBy: { createdAt: "asc" } });
}
