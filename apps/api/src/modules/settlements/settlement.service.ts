import { requireCurrency } from "../../lib/currencies";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { payoutProvider } from "../../lib/payout/provider";
import { prisma } from "../../lib/prisma";
import { createQuote, useQuote } from "../exchange/quote.service";
import { scaledRate } from "../exchange/rate.service";
import { merchantEvents } from "../developer/merchant-events";
import { notificationEvents } from "../notifications/events";
import { assessQuietly } from "../risk/assessment.service";
import { authorizePayout } from "../risk/payout-gate";
import { lockPayment } from "../disputes/payments";
import { refundBalance, type RefundStatus } from "@suitrade/shared";
import type { Db } from "../../lib/prisma";

/**
 * Settlement recording: turns a blockchain-confirmed payment into a fiat payout request priced by a
 * recorded PAYOUT quote, then follows the payout provider.
 *
 * Two confirmations are kept apart:
 * - payments.confirmed_at: the backend verified the payment on chain;
 * - settlements.completed_at: the payout provider confirmed the fiat payout.
 * Nothing here completes a payout because of a blockchain event.
 *
 * A third, separate decision is fiat payout authorization (modules/risk/payout-gate.ts): risk holds
 * stop a payout from being submitted, and never move, freeze or return funds.
 *
 * Refunds (modules/disputes) are separate again: a refund is a new on-chain transaction from the
 * merchant's wallet. A settlement is priced on the payment minus refunds completed before it, cannot
 * start while a refund is in flight, and a refund never reverses a completed fiat payout.
 *
 * Service only: no HTTP endpoints exist yet.
 */

/** The amount a settlement may convert: the payment minus completed refunds. Refunds in flight block it. */
async function settleableAmount(db: Db, paymentId: string, amountBase: bigint): Promise<bigint> {
  const refunds = await db.refund.findMany({ where: { paymentId }, select: { status: true, amountBase: true } });
  const balance = refundBalance(amountBase, refunds.map((refund) => ({ status: refund.status as RefundStatus, amount: refund.amountBase })));
  if (balance.reserved > BigInt(0)) {
    throw new AppError(409, "REFUND_IN_PROGRESS", "A refund for this payment is in progress. Settle after it finishes.");
  }
  const net = amountBase - balance.refunded;
  if (net <= BigInt(0)) throw new AppError(409, "PAYMENT_FULLY_REFUNDED", "This payment was refunded in full, so there is nothing to settle");
  return net;
}

const INT64_MAX = BigInt("9223372036854775807");

function gcd(a: bigint, b: bigint): bigint {
  return b === BigInt(0) ? a : gcd(b, a % b);
}

/**
 * The applied rate as a reduced fraction for the legacy BIGINT columns. When it does not fit, the
 * columns stay empty; the exact rate is always in the linked exchange quote (NUMERIC(38,18)).
 */
function rateFraction(scaled: bigint): { rateNumerator: bigint | null; rateDenominator: bigint | null } {
  const denominator = BigInt(10) ** BigInt(18);
  const divisor = gcd(scaled, denominator);
  const numerator = scaled / divisor;
  const reduced = denominator / divisor;
  return numerator <= INT64_MAX ? { rateNumerator: numerator, rateDenominator: reduced } : { rateNumerator: null, rateDenominator: null };
}

function unavailable(): AppError {
  return new AppError(503, "PAYOUT_UNAVAILABLE", "Fiat payouts are not available: no payout provider is configured");
}

export async function requestSettlement(
  input: { paymentId: string; businessId: string; payoutCurrency: string; actorUserId: string | null },
  meta: RequestMeta,
) {
  const provider = payoutProvider();
  if (!provider) throw unavailable();
  const payment = await prisma.payment.findFirst({
    where: { id: input.paymentId, businessId: input.businessId },
    include: {
      blockchainTransaction: true,
      settlement: { select: { id: true } },
      invoice: { select: { currency: true } },
      paymentIntent: { select: { tokenType: true, supportedAsset: { select: { currencyCode: true } } } },
    },
  });
  if (!payment) throw new AppError(404, "NOT_FOUND", "Payment not found");
  if (payment.status !== "CONFIRMED" || !payment.confirmedAt || !payment.blockchainTransaction) {
    throw new AppError(409, "PAYMENT_NOT_CONFIRMED", "Only a payment verified on chain can be settled");
  }
  if (payment.settlement) throw new AppError(409, "SETTLEMENT_EXISTS", "This payment already has a settlement");
  const assetCurrency = payment.paymentIntent.supportedAsset?.currencyCode;
  if (!assetCurrency) {
    throw new AppError(422, "ASSET_NOT_PRICED", "The paid asset is not linked to a registry currency, so it cannot be converted");
  }
  const payout = await requireCurrency(input.payoutCurrency, { type: "FIAT" });
  const sourceAmount = await settleableAmount(prisma, payment.id, payment.amountBase);

  const quote = await createQuote(
    {
      businessId: input.businessId,
      sourceCurrency: assetCurrency,
      targetCurrency: payout.code,
      sourceAmountMinor: sourceAmount,
      purpose: "PAYOUT",
      createdByUserId: input.actorUserId,
    },
    meta,
  );

  const settlement = await prisma.$transaction(async (tx) => {
    // Refund requests take the same lock, so the amount cannot change between this check and the insert.
    await lockPayment(tx, payment.id);
    if ((await settleableAmount(tx, payment.id, payment.amountBase)) !== sourceAmount) {
      throw new AppError(409, "REFUNDS_CHANGED", "Refunds for this payment changed. Request the settlement again.");
    }
    const created = await tx.settlement.create({
      data: {
        paymentId: payment.id,
        businessId: input.businessId,
        status: "QUOTED",
        sourceAsset: payment.paymentIntent.tokenType,
        sourceAmountBase: sourceAmount,
        invoiceCurrency: payment.invoice.currency,
        payoutCurrency: payout.code,
        payoutDecimals: payout.decimals,
        provider: provider.name,
        simulated: provider.simulated,
        statusHistory: { create: { fromStatus: "NOT_REQUESTED", toStatus: "QUOTED", reason: "Payout quote recorded" } },
      },
    });
    const used = await useQuote(tx, quote.id, {
      businessId: input.businessId,
      purpose: "PAYOUT",
      sourceCurrency: assetCurrency,
      targetCurrency: payout.code,
      sourceAmountMinor: sourceAmount,
      usedFor: `settlement:${created.id}`,
    });
    const providerFee = await provider.estimateFee(payout.code, used.totalAmountMinor);
    if (providerFee >= used.totalAmountMinor) {
      throw new AppError(422, "PAYOUT_TOO_SMALL", "The payout does not cover the provider fee");
    }
    const updated = await tx.settlement.update({
      where: { id: created.id },
      data: {
        exchangeQuoteId: used.id,
        ...rateFraction(scaledRate(used.rate)),
        estimatedPayoutMinor: used.targetAmountMinor,
        expectedPayoutMinor: used.totalAmountMinor,
        providerFeeMinor: providerFee,
        netPayoutMinor: used.totalAmountMinor - providerFee,
      },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: input.actorUserId,
        action: "settlement.quoted",
        entityType: "settlement",
        entityId: created.id,
        metadata: { businessId: input.businessId, exchangeQuoteId: used.id, provider: provider.name, simulated: provider.simulated },
        ipAddress: meta.ipAddress,
      },
    });
    return updated;
  });
  notificationEvents.settlementRequested(settlement.id);
  merchantEvents.settlementQuoted(settlement.id);
  // Recorded now so reviewers see it before anyone tries to submit the payout. A failure here leaves
  // no assessment, which the payout gate treats as a hold, not as clear.
  await assessQuietly({ type: "PAYOUT", settlementId: settlement.id });
  return settlement;
}

/** Sends a quoted settlement to the payout provider. The settlement is PROCESSING until the provider confirms. */
export async function submitSettlement(settlementId: string, actorUserId: string | null, meta: RequestMeta) {
  const provider = payoutProvider();
  if (!provider) throw unavailable();
  const settlement = await prisma.settlement.findUnique({ where: { id: settlementId } });
  if (!settlement) throw new AppError(404, "NOT_FOUND", "Settlement not found");
  if (settlement.status !== "QUOTED" || settlement.netPayoutMinor === null || !settlement.payoutCurrency) {
    throw new AppError(409, "SETTLEMENT_NOT_QUOTED", "Only a quoted settlement can be submitted");
  }
  if (settlement.provider !== provider.name) throw new AppError(409, "PROVIDER_CHANGED", "The payout provider changed since the quote");
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: settlement.paymentId }, select: { amountBase: true } });
  if ((await settleableAmount(prisma, settlement.paymentId, payment.amountBase)) !== settlement.sourceAmountBase) {
    throw new AppError(409, "SETTLEMENT_AMOUNT_STALE", "Refunds changed the amount of this payment since the quote. Request a new quote.");
  }
  const authorization = await authorizePayout(settlementId);
  if (!authorization.allowed) {
    await prisma.auditLog.create({
      data: {
        actorUserId,
        action: "settlement.payout_held",
        entityType: "settlement",
        entityId: settlementId,
        metadata: { businessId: settlement.businessId, holds: authorization.holds.map((hold) => hold.code) },
        ipAddress: meta.ipAddress,
      },
    });
    // The merchant-facing message gives no risk details; reviewers see the holds in the risk dashboard.
    throw new AppError(409, "PAYOUT_HELD_FOR_REVIEW", "This payout is held for review and cannot be sent yet");
  }
  const { providerReference } = await provider.submitPayout({
    settlementId,
    currency: settlement.payoutCurrency.trim(),
    amountMinor: settlement.netPayoutMinor,
  });
  const updated = await prisma.$transaction(async (tx) => {
    const moved = await tx.settlement.updateMany({
      where: { id: settlementId, status: "QUOTED" },
      data: { status: "PROCESSING", providerReference },
    });
    if (moved.count === 0) throw new AppError(409, "SETTLEMENT_CHANGED", "The settlement changed. Reload and try again.");
    await tx.settlementStatusHistory.create({ data: { settlementId, fromStatus: "QUOTED", toStatus: "PROCESSING", reason: "Submitted to payout provider" } });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: "settlement.submitted",
        entityType: "settlement",
        entityId: settlementId,
        metadata: { businessId: settlement.businessId, provider: provider.name, simulated: provider.simulated },
        ipAddress: meta.ipAddress,
      },
    });
    return tx.settlement.findUniqueOrThrow({ where: { id: settlementId } });
  });
  notificationEvents.settlementProcessing(settlementId);
  merchantEvents.settlementProcessing(settlementId);
  return updated;
}

/**
 * The payout provider's answer. Only this completes or fails a payout, and only for the reference
 * the provider issued. A later provider webhook would call this after authenticating the provider.
 */
export async function recordPayoutResult(
  settlementId: string,
  result: { providerReference: string; outcome: "COMPLETED" | "FAILED"; reason?: string },
) {
  const settlement = await prisma.settlement.findUnique({ where: { id: settlementId } });
  if (!settlement) throw new AppError(404, "NOT_FOUND", "Settlement not found");
  if (settlement.status !== "PROCESSING") throw new AppError(409, "SETTLEMENT_NOT_PROCESSING", "The settlement is not waiting for the provider");
  if (!settlement.providerReference || settlement.providerReference !== result.providerReference) {
    throw new AppError(409, "PROVIDER_REFERENCE_MISMATCH", "The provider reference does not match this settlement");
  }
  const updated = await prisma.$transaction(async (tx) => {
    const moved = await tx.settlement.updateMany({
      where: { id: settlementId, status: "PROCESSING", providerReference: result.providerReference },
      data: { status: result.outcome, completedAt: result.outcome === "COMPLETED" ? new Date() : null },
    });
    if (moved.count === 0) throw new AppError(409, "SETTLEMENT_CHANGED", "The settlement changed");
    await tx.settlementStatusHistory.create({
      data: { settlementId, fromStatus: "PROCESSING", toStatus: result.outcome, reason: result.reason ?? "Payout provider confirmation" },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: null,
        action: result.outcome === "COMPLETED" ? "settlement.completed" : "settlement.failed",
        entityType: "settlement",
        entityId: settlementId,
        metadata: { businessId: settlement.businessId, provider: settlement.provider, simulated: settlement.simulated },
        ipAddress: null,
      },
    });
    return tx.settlement.findUniqueOrThrow({ where: { id: settlementId } });
  });
  if (result.outcome === "COMPLETED") {
    notificationEvents.settlementCompleted(settlementId);
    merchantEvents.settlementCompleted(settlementId);
  } else {
    notificationEvents.settlementFailed(settlementId);
    merchantEvents.settlementFailed(settlementId);
  }
  return updated;
}
