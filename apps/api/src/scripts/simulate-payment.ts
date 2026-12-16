import { randomBytes, randomUUID } from "node:crypto";
import { normalizeSuiAddress, toBase58 } from "@mysten/sui/utils";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";

/**
 * DEVELOPMENT ONLY. Inserts one SIMULATED verified 5 SUI testnet payment for a business, so that
 * disputes and refunds can be tried before the payments core exists. Nothing is sent on chain; the
 * on-chain record is labelled simulated in its verified payload.
 *
 *   SIMULATION_SEED_CONFIRM=yes SIMULATION_BUSINESS_ID=<uuid> pnpm --filter @suitrade/api simulate:payment
 *
 * Optional: SIMULATION_WALLET_ADDRESS (a testnet wallet you control, used as the business wallet),
 * SIMULATION_PAYER_SUFFIX=fa11 (the mock refund provider then fails refund transactions).
 */
if (env.nodeEnv === "production" || process.env.APP_ENV === "production" || process.env.APP_ENV === "staging") {
  console.error("Refusing to run: simulated payments are for local development only.");
  process.exit(1);
}
if (env.suiNetwork === "mainnet") {
  console.error("Refusing to run on Mainnet.");
  process.exit(1);
}
if (process.env.SIMULATION_SEED_CONFIRM !== "yes") {
  console.error("Set SIMULATION_SEED_CONFIRM=yes to insert a SIMULATED payment into this database.");
  process.exit(1);
}
const businessId = z.uuid().safeParse(process.env.SIMULATION_BUSINESS_ID ?? "");
if (!businessId.success) {
  console.error("Set SIMULATION_BUSINESS_ID to a business id.");
  process.exit(1);
}
const walletInput = process.env.SIMULATION_WALLET_ADDRESS?.trim().toLowerCase();
if (walletInput && !/^0x[0-9a-f]{64}$/.test(walletInput)) {
  console.error("SIMULATION_WALLET_ADDRESS must be a full Sui address.");
  process.exit(1);
}
const suffix = (process.env.SIMULATION_PAYER_SUFFIX ?? "").toLowerCase();
if (!/^[0-9a-f]{0,8}$/.test(suffix)) {
  console.error("SIMULATION_PAYER_SUFFIX must be up to 8 hex characters.");
  process.exit(1);
}

const network = env.suiNetwork;
const business = await prisma.business.findUnique({ where: { id: businessId.data }, select: { id: true } });
if (!business) {
  console.error("No business with that id.");
  process.exit(1);
}
const recipient = normalizeSuiAddress(walletInput ?? `0x${randomBytes(32).toString("hex")}`);
const payerHex = randomBytes(32).toString("hex");
const payer = normalizeSuiAddress(`0x${payerHex.slice(0, 64 - suffix.length)}${suffix}`);
const amount = BigInt(5_000_000_000);
const coinType = "0x2::sui::SUI";

const payment = await prisma.$transaction(async (tx) => {
  const asset =
    (await tx.supportedAsset.findUnique({ where: { tokenType_network: { tokenType: coinType, network } } })) ??
    (await tx.supportedAsset.create({ data: { symbol: "SUI", tokenType: coinType, network, decimals: 9, currencyCode: "SUI" } }));
  const wallet =
    (await tx.wallet.findUnique({ where: { walletAddress_network: { walletAddress: recipient, network } } })) ??
    (await tx.wallet.create({ data: { businessId: business.id, walletAddress: recipient, network, label: "SIMULATED wallet" } }));
  if (wallet.businessId !== business.id) throw new Error("That wallet belongs to another business");
  const invoice = await tx.invoice.create({
    data: {
      businessId: business.id,
      invoiceNumber: `SIM-${randomUUID().slice(0, 8).toUpperCase()}`,
      status: "PAID",
      buyerName: "SIMULATED buyer",
      buyerEmail: "simulated-buyer@example.invalid",
      buyerCountry: "KE",
      issueDate: new Date(),
      currency: "USD",
      currencyDecimals: 2,
      subtotalMinor: BigInt(500),
      totalMinor: BigInt(500),
      dueAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      publicTokenHash: randomBytes(32).toString("hex"),
    },
  });
  const intent = await tx.paymentIntent.create({
    data: {
      invoiceId: invoice.id,
      businessId: business.id,
      walletId: wallet.id,
      supportedAssetId: asset.id,
      recipientAddress: recipient,
      tokenType: coinType,
      network,
      decimals: 9,
      expectedAmountBase: amount,
      status: "CONFIRMED",
      expiresAt: new Date(),
    },
  });
  const created = await tx.payment.create({
    data: {
      reference: `SIM-PAY-${randomUUID()}`,
      paymentIntentId: intent.id,
      businessId: business.id,
      invoiceId: invoice.id,
      status: "CONFIRMED",
      amountBase: amount,
      senderAddress: payer,
      confirmedAt: new Date(),
    },
  });
  await tx.blockchainTransaction.create({
    data: {
      paymentId: created.id,
      digest: toBase58(randomBytes(32)),
      network,
      executionStatus: "SUCCESS",
      senderAddress: payer,
      recipientAddress: recipient,
      tokenType: coinType,
      amountBase: amount,
      verifiedPayload: { simulated: true, note: "SIMULATED by scripts/simulate-payment.ts; no transaction exists" },
      verifiedAt: new Date(),
    },
  });
  await tx.auditLog.create({
    data: { action: "payment.simulated_seed", entityType: "payment", entityId: created.id, metadata: { businessId: business.id, simulated: true, network } },
  });
  return created;
});
console.log(`SIMULATED payment ${payment.reference} (${payment.id}) created on ${network}.`);
await prisma.$disconnect();
