import { randomBytes } from "node:crypto";
import { formatMinorUnits, MoneyError, parseMinorUnits, refundBalance, roleHasPermission, type RefundStatus } from "@suitrade/shared";
import type { AdminRefundQuery, CreateRefundInput, RefundQuery } from "@suitrade/validation";
import type { RefundDetail, RefundRecord, RefundSigningInstruction } from "@suitrade/types";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { env } from "../../config/env";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { logger } from "../../lib/logger";
import { killSwitchEngaged } from "../../lib/payment-availability";
import { prisma, type Db } from "../../lib/prisma";
import { refundProvider, retryableRefundRejections, type RefundInstruction, type RefundVerification } from "../../lib/refunds/provider";
import { merchantEvents } from "../developer/merchant-events";
import { notificationEvents } from "../notifications/events";
import { assertNoConflict, memberBusinessIds } from "../risk/reviewers";
import {
  businessesWithPermission,
  loadPayment,
  lockPayment,
  memberRole,
  requireMember,
  toRefundablePayment,
  verifiedPaymentProblem,
  type LoadedPayment,
  type Viewer,
} from "./payments";

/**
 * Refund workflow: REQUESTED → PENDING_APPROVAL → APPROVED → PROCESSING → COMPLETED, or REJECTED,
 * CANCELLED or FAILED.
 *
 * - A refund is a new transaction signed by the merchant's own wallet. Nothing here signs, holds
 *   keys or moves funds, and nothing reverses the original payment or a fiat payout.
 * - COMPLETED is set only after the refund provider checks the transaction independently. A digest
 *   reported by a browser is a claim until that check passes.
 * - Requests, approvals and execution check the remaining balance while the payment row is locked,
 *   and a database trigger enforces the same limit on insert.
 */

const user = { select: { id: true, fullName: true } } as const;
const refundInclude = {
  business: { select: { businessName: true } },
  payment: { select: { reference: true } },
  initiatedBy: user,
  approvedBy: user,
} as const;
type RefundRow = NonNullable<Awaited<ReturnType<typeof loadRefund>>>;

async function loadRefund(id: string, db: Db = prisma) {
  return db.refund.findUnique({ where: { id }, include: refundInclude });
}

async function requireRefund(id: string): Promise<RefundRow> {
  const refund = await loadRefund(id);
  if (!refund) throw new AppError(404, "NOT_FOUND", "Refund not found");
  return refund;
}

function referenceFor(now = new Date()): string {
  return `RF-${now.toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

export function toRefundRecord(refund: RefundRow): RefundRecord {
  return {
    id: refund.id,
    refundReference: refund.refundReference,
    businessId: refund.businessId,
    businessName: refund.business.businessName,
    paymentId: refund.paymentId,
    paymentReference: refund.payment.reference,
    disputeId: refund.disputeId,
    refundType: refund.refundType,
    requested: {
      amount: formatMinorUnits(refund.amountBase, refund.decimals),
      amountBase: refund.amountBase.toString(),
      assetType: refund.assetType,
      currency: refund.currency,
      decimals: refund.decimals,
    },
    network: refund.network,
    sourceAddress: refund.sourceAddress,
    destinationAddress: refund.destinationAddress,
    destinationIsOriginalSender: refund.destinationIsOriginalSender,
    reason: refund.reason,
    status: refund.status,
    initiatedBy: refund.initiatedBy,
    approvedBy: refund.approvedBy,
    approvedAt: refund.approvedAt?.toISOString() ?? null,
    platformApprovalRequired: refund.platformApprovalRequired,
    platformApproved: refund.platformApprovedAt !== null,
    platformApprovedAt: refund.platformApprovedAt?.toISOString() ?? null,
    rejectionReason: refund.rejectionReason,
    provider: refund.provider,
    simulated: refund.simulated,
    blockchainTransactionDigest: refund.blockchainTransactionDigest,
    verifiedAt: refund.verifiedAt?.toISOString() ?? null,
    failureReason: refund.failureReason,
    createdAt: refund.createdAt.toISOString(),
    updatedAt: refund.updatedAt.toISOString(),
    completedAt: refund.completedAt?.toISOString() ?? null,
  };
}

function instructionFor(refund: RefundRow): RefundInstruction {
  return {
    refundId: refund.id,
    refundReference: refund.refundReference,
    network: refund.network,
    sender: refund.sourceAddress,
    recipient: refund.destinationAddress,
    coinType: refund.assetType,
    amountBase: refund.amountBase,
  };
}

async function audit(db: Db, actorUserId: string | null, action: string, refund: { id: string; businessId: string; paymentId: string }, meta: RequestMeta | null, extra: Record<string, unknown> = {}) {
  await db.auditLog.create({
    data: {
      actorUserId,
      action,
      entityType: "refund",
      entityId: refund.id,
      metadata: { businessId: refund.businessId, paymentId: refund.paymentId, ...extra },
      ipAddress: meta?.ipAddress ?? null,
    },
  });
}

/** Moves a refund only from the status the caller saw, and records the change. */
async function move(
  db: Db,
  refund: { id: string; status: string },
  to: RefundStatus,
  actorUserId: string | null,
  reason: string,
  data: Record<string, unknown> = {},
  extraWhere: Record<string, unknown> = {},
) {
  const moved = await db.refund.updateMany({ where: { id: refund.id, status: refund.status, ...extraWhere }, data: { status: to, ...data } });
  if (moved.count === 0) throw new AppError(409, "REFUND_CHANGED", "The refund changed. Reload and try again.");
  await db.refundStatusHistory.create({ data: { refundId: refund.id, fromStatus: refund.status, toStatus: to, actorUserId, reason } });
}

function notVerified(): AppError {
  return new AppError(409, "PAYMENT_NOT_VERIFIED", "Only a payment verified on chain can be refunded");
}

function isRefundLimitError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("refunds would exceed the original payment amount");
}

/** Platform approval: always above the configured threshold, for unpriced assets and for unusual cases. */
function needsPlatformApproval(payment: LoadedPayment, amount: bigint, destinationIsOriginalSender: boolean, disputeStatus: string | null): boolean {
  if (!destinationIsOriginalSender) return true;
  if (disputeStatus === "ESCALATED") return true;
  if (payment.settlement?.status === "COMPLETED") return true;
  const currency = payment.paymentIntent.supportedAsset?.currencyCode;
  const threshold = currency ? env.refunds.platformApprovalThresholds[currency] : undefined;
  if (!threshold) return true;
  try {
    return amount >= parseMinorUnits(threshold, payment.paymentIntent.decimals);
  } catch {
    return true;
  }
}

function settlementBlocks(status: string | undefined | null): boolean {
  return status === "QUOTED" || status === "PROCESSING";
}

export async function createRefund(input: CreateRefundInput, viewer: Viewer, meta: RequestMeta) {
  const payment = await loadPayment(input.paymentId);
  if (!payment) throw new AppError(404, "NOT_FOUND", "Payment not found");
  await requireMember(viewer, payment.businessId, "refund:request");
  const problem = verifiedPaymentProblem(payment);
  if (problem) {
    await audit(prisma, viewer.id, "refund.request_refused", { id: payment.id, businessId: payment.businessId, paymentId: payment.id }, meta, { problem });
    throw notVerified();
  }
  const intent = payment.paymentIntent;
  if (intent.network === "mainnet") throw new AppError(403, "MAINNET_REFUNDS_DISABLED", "Refunds are not enabled on Mainnet");

  let disputeStatus: string | null = null;
  if (input.disputeId) {
    const dispute = await prisma.dispute.findFirst({ where: { id: input.disputeId, paymentId: payment.id, businessId: payment.businessId }, select: { status: true } });
    if (!dispute) throw new AppError(422, "DISPUTE_MISMATCH", "The dispute is not about this payment");
    if (dispute.status === "REJECTED" || dispute.status === "CLOSED") {
      throw new AppError(409, "DISPUTE_CLOSED", "That dispute is closed. Request the refund without it or open a new dispute.");
    }
    disputeStatus = dispute.status;
  }

  let amount: bigint;
  try {
    amount = input.amount === undefined ? payment.amountBase : parseMinorUnits(input.amount, intent.decimals);
  } catch (error) {
    if (error instanceof MoneyError) throw new AppError(422, "INVALID_AMOUNT", error.message);
    throw error;
  }
  if (amount <= BigInt(0)) throw new AppError(422, "INVALID_AMOUNT", "Enter an amount greater than zero");
  if (input.refundType === "FULL" && amount !== payment.amountBase) {
    throw new AppError(422, "INVALID_AMOUNT", "A full refund is the whole payment amount. Use a partial refund for less.");
  }
  if (input.refundType === "PARTIAL" && amount >= payment.amountBase) {
    throw new AppError(422, "INVALID_AMOUNT", "A partial refund must be less than the payment amount. Use a full refund instead.");
  }

  const source = normalizeSuiAddress(intent.recipientAddress);
  const payer = normalizeSuiAddress(payment.blockchainTransaction!.senderAddress);
  const destination = input.destinationAddress ? normalizeSuiAddress(input.destinationAddress) : payer;
  if (destination === source) throw new AppError(422, "DESTINATION_IS_SOURCE", "A refund cannot be sent back to the business wallet");
  const destinationIsOriginalSender = destination === payer;
  const platformApprovalRequired = needsPlatformApproval(payment, amount, destinationIsOriginalSender, disputeStatus);

  let refundId: string;
  try {
    refundId = await prisma.$transaction(async (tx) => {
      await lockPayment(tx, payment.id);
      const [refunds, settlement] = await Promise.all([
        tx.refund.findMany({ where: { paymentId: payment.id }, select: { status: true, amountBase: true } }),
        tx.settlement.findUnique({ where: { paymentId: payment.id }, select: { status: true } }),
      ]);
      if (settlementBlocks(settlement?.status)) {
        throw new AppError(409, "SETTLEMENT_IN_PROGRESS", "A payout for this payment is in progress. Request the refund after it finishes.");
      }
      const balance = refundBalance(payment.amountBase, refunds.map((refund) => ({ status: refund.status as RefundStatus, amount: refund.amountBase })));
      if (input.refundType === "FULL" && balance.refunded + balance.reserved > BigInt(0)) {
        throw new AppError(409, "REFUND_EXISTS", "This payment already has refunds. Request a partial refund of the remaining amount.");
      }
      if (amount > balance.remaining) {
        throw new AppError(422, "REFUND_EXCEEDS_BALANCE", `At most ${formatMinorUnits(balance.remaining, intent.decimals)} can still be refunded on this payment`);
      }
      const created = await tx.refund.create({
        data: {
          businessId: payment.businessId,
          paymentId: payment.id,
          disputeId: input.disputeId ?? null,
          refundReference: referenceFor(),
          refundType: input.refundType,
          amountBase: amount,
          currency: intent.supportedAsset?.currencyCode ?? null,
          assetType: intent.tokenType,
          network: intent.network,
          decimals: intent.decimals,
          sourceAddress: source,
          destinationAddress: destination,
          destinationIsOriginalSender,
          reason: input.reason,
          status: "REQUESTED",
          initiatedByUserId: viewer.id,
          platformApprovalRequired,
          statusHistory: { create: { fromStatus: null, toStatus: "REQUESTED", actorUserId: viewer.id, reason: input.reason } },
        },
      });
      // The original payment was checked above against its verified on-chain record.
      await move(tx, created, "PENDING_APPROVAL", null, "Original payment checked against its verified on-chain record");
      await audit(tx, viewer.id, "refund.requested", created, meta, {
        refundType: input.refundType,
        amountBase: amount.toString(),
        platformApprovalRequired,
        destinationIsOriginalSender,
        disputeId: input.disputeId ?? null,
      });
      return created.id;
    });
  } catch (error) {
    if (isRefundLimitError(error)) {
      throw new AppError(422, "REFUND_EXCEEDS_BALANCE", "The refund would exceed the amount still refundable on this payment");
    }
    throw error;
  }
  notificationEvents.refundApprovalRequired(refundId);
  return getRefund(refundId, viewer);
}

async function otherBusinessApproverExists(refund: RefundRow): Promise<boolean> {
  const count = await prisma.businessMember.count({
    where: {
      businessId: refund.businessId,
      role: { in: ["OWNER", "ADMINISTRATOR"] },
      user: { status: "ACTIVE" },
      ...(refund.initiatedByUserId ? { userId: { not: refund.initiatedByUserId } } : {}),
    },
  });
  return count > 0;
}

async function requireVerifiedPayment(refund: RefundRow, actorUserId: string, meta: RequestMeta): Promise<LoadedPayment> {
  const payment = await loadPayment(refund.paymentId);
  const problem = payment ? verifiedPaymentProblem(payment) : "PAYMENT_MISSING";
  if (!payment || problem) {
    await audit(prisma, actorUserId, "refund.payment_check_failed", refund, meta, { problem });
    throw notVerified();
  }
  return payment;
}

/** A business owner or administrator other than the requester. */
export async function approveRefund(refundId: string, viewer: Viewer, meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  await requireMember(viewer, refund.businessId, "refund:approve");
  if (refund.initiatedByUserId === viewer.id) throw new AppError(403, "SELF_APPROVAL", "You cannot approve a refund you requested");
  if (refund.status !== "PENDING_APPROVAL") throw new AppError(409, "REFUND_NOT_PENDING", "Only a refund waiting for approval can be approved");
  if (refund.approvedAt) throw new AppError(409, "ALREADY_APPROVED", "The business has already approved this refund");
  await requireVerifiedPayment(refund, viewer.id, meta);
  const complete = !refund.platformApprovalRequired || refund.platformApprovedAt !== null;
  await prisma.$transaction(async (tx) => {
    const data = { approvedByUserId: viewer.id, approvedAt: new Date() };
    if (complete) {
      await move(tx, refund, "APPROVED", viewer.id, "Approved by the business", data, { approvedAt: null });
    } else {
      const updated = await tx.refund.updateMany({ where: { id: refund.id, status: "PENDING_APPROVAL", approvedAt: null }, data });
      if (updated.count === 0) throw new AppError(409, "REFUND_CHANGED", "The refund changed. Reload and try again.");
    }
    await audit(tx, viewer.id, "refund.business_approved", refund, meta, { fullyApproved: complete });
  });
  if (complete) notificationEvents.refundApproved(refund.id);
  return getRefund(refund.id, viewer);
}

/**
 * A risk reviewer or platform administrator who is not a member of the business. When the business
 * has no approver other than the requester, this approval also stands in for the business approval.
 */
export async function platformApproveRefund(refundId: string, reviewer: Viewer, meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  await assertNoConflict(reviewer.id, refund.businessId);
  if (refund.status !== "PENDING_APPROVAL") throw new AppError(409, "REFUND_NOT_PENDING", "Only a refund waiting for approval can be approved");
  if (refund.platformApprovedAt) throw new AppError(409, "ALREADY_APPROVED", "A platform reviewer has already approved this refund");
  await requireVerifiedPayment(refund, reviewer.id, meta);
  const standsIn = refund.approvedAt === null && !(await otherBusinessApproverExists(refund));
  const complete = refund.approvedAt !== null || standsIn;
  await prisma.$transaction(async (tx) => {
    const data = { platformApprovedByUserId: reviewer.id, platformApprovedAt: new Date() };
    if (complete) {
      const reason = standsIn ? "Approved by a platform reviewer (the business has no other approver)" : "Approved by a platform reviewer";
      await move(tx, refund, "APPROVED", reviewer.id, reason, data, { platformApprovedAt: null });
    } else {
      const updated = await tx.refund.updateMany({ where: { id: refund.id, status: "PENDING_APPROVAL", platformApprovedAt: null }, data });
      if (updated.count === 0) throw new AppError(409, "REFUND_CHANGED", "The refund changed. Reload and try again.");
    }
    await audit(tx, reviewer.id, "refund.platform_approved", refund, meta, { fullyApproved: complete, standsInForBusiness: standsIn });
  });
  if (complete) notificationEvents.refundApproved(refund.id);
  return adminGetRefund(refund.id, reviewer);
}

export async function rejectRefund(refundId: string, viewer: Viewer, reason: string, scope: "business" | "platform", meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  if (scope === "business") {
    await requireMember(viewer, refund.businessId, "refund:approve");
    if (refund.initiatedByUserId === viewer.id) {
      throw new AppError(403, "SELF_APPROVAL", "You cannot decide on a refund you requested. Cancel it instead.");
    }
  } else {
    await assertNoConflict(viewer.id, refund.businessId);
  }
  if (refund.status !== "REQUESTED" && refund.status !== "PENDING_APPROVAL") {
    throw new AppError(409, "REFUND_NOT_PENDING", "Only a refund waiting for approval can be rejected");
  }
  await prisma.$transaction(async (tx) => {
    await move(tx, refund, "REJECTED", viewer.id, reason, { rejectedByUserId: viewer.id, rejectionReason: reason });
    await audit(tx, viewer.id, scope === "business" ? "refund.rejected" : "refund.platform_rejected", refund, meta);
  });
  return scope === "business" ? getRefund(refund.id, viewer) : adminGetRefund(refund.id, viewer);
}

function cancellable(refund: { status: string; blockchainTransactionDigest: string | null }): boolean {
  if (["REQUESTED", "PENDING_APPROVAL", "APPROVED"].includes(refund.status)) return true;
  // Once a transaction has been reported it must be verified, never abandoned.
  return refund.status === "PROCESSING" && refund.blockchainTransactionDigest === null;
}

export async function cancelRefund(refundId: string, viewer: Viewer, reason: string, meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  await requireMember(viewer, refund.businessId, refund.initiatedByUserId === viewer.id ? "refund:request" : "refund:approve");
  if (!cancellable(refund)) throw new AppError(409, "REFUND_NOT_CANCELLABLE", "This refund can no longer be cancelled");
  await prisma.$transaction(async (tx) => {
    await move(tx, refund, "CANCELLED", viewer.id, reason, { cancelledByUserId: viewer.id }, { blockchainTransactionDigest: null });
    await audit(tx, viewer.id, "refund.cancelled", refund, meta, { fromStatus: refund.status });
  });
  return getRefund(refund.id, viewer);
}

function signingView(refund: RefundRow, provider: { name: string; simulated: boolean }, simulatedDigest: string | null): RefundSigningInstruction {
  return {
    refundId: refund.id,
    refundReference: refund.refundReference,
    network: refund.network,
    sender: refund.sourceAddress,
    recipient: refund.destinationAddress,
    coinType: refund.assetType,
    amountBase: refund.amountBase.toString(),
    amount: formatMinorUnits(refund.amountBase, refund.decimals),
    provider: provider.name,
    simulated: provider.simulated,
    simulatedDigest,
  };
}

async function requireExecutionAvailable() {
  const provider = refundProvider();
  if (!provider) throw new AppError(503, "REFUND_PROVIDER_UNAVAILABLE", "Refund execution is not configured for this environment");
  if (env.suiNetwork === "mainnet") throw new AppError(403, "MAINNET_REFUNDS_DISABLED", "Refunds are not enabled on Mainnet");
  if (await killSwitchEngaged()) throw new AppError(503, "PAYMENTS_PAUSED", "Payments and refunds are paused by the platform operator");
  return provider;
}

/**
 * Starts an approved refund: re-checks the balance with the payment locked, then returns what the
 * merchant's wallet must sign. Calling it again while the refund waits for a signature returns the
 * same instruction and starts nothing new.
 */
export async function executeRefund(refundId: string, viewer: Viewer, meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  await requireMember(viewer, refund.businessId, "refund:request");
  const provider = await requireExecutionAvailable();
  if (refund.network === "mainnet") throw new AppError(403, "MAINNET_REFUNDS_DISABLED", "Refunds are not enabled on Mainnet");
  const instruction = instructionFor(refund);
  if (refund.status === "PROCESSING" && refund.blockchainTransactionDigest === null && refund.provider === provider.name) {
    const again = await provider.createRefund(instruction);
    return signingView(refund, provider, again.simulatedDigest);
  }
  if (refund.status !== "APPROVED") throw new AppError(409, "REFUND_NOT_APPROVED", "Only an approved refund can be executed");
  await requireVerifiedPayment(refund, viewer.id, meta);
  const start = await provider.createRefund(instruction);
  try {
    await prisma.$transaction(async (tx) => {
      await lockPayment(tx, refund.paymentId);
      const [payment, others, settlement] = await Promise.all([
        tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId }, select: { amountBase: true } }),
        tx.refund.findMany({ where: { paymentId: refund.paymentId, id: { not: refund.id } }, select: { status: true, amountBase: true } }),
        tx.settlement.findUnique({ where: { paymentId: refund.paymentId }, select: { status: true } }),
      ]);
      if (settlementBlocks(settlement?.status)) {
        throw new AppError(409, "SETTLEMENT_IN_PROGRESS", "A payout for this payment is in progress. Try again after it finishes.");
      }
      const balance = refundBalance(payment.amountBase, others.map((other) => ({ status: other.status as RefundStatus, amount: other.amountBase })));
      if (refund.amountBase > balance.remaining) {
        throw new AppError(409, "REFUND_EXCEEDS_BALANCE", "The refund is larger than the amount still refundable on this payment");
      }
      await move(tx, refund, "PROCESSING", viewer.id, "Waiting for the merchant wallet to sign the refund transaction", {
        provider: provider.name,
        providerReference: start.providerReference,
        simulated: provider.simulated,
      });
      await audit(tx, viewer.id, "refund.execution_started", refund, meta, { provider: provider.name, simulated: provider.simulated });
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "REFUND_EXCEEDS_BALANCE") {
      await audit(prisma, viewer.id, "refund.execution_refused", refund, meta, { code: error.code });
    }
    throw error;
  }
  const fresh = await requireRefund(refund.id);
  return signingView(fresh, provider, start.simulatedDigest);
}

/** Records the digest the merchant's wallet reported and checks it on chain at once. */
export async function submitRefundTransaction(refundId: string, digest: string, viewer: Viewer, meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  await requireMember(viewer, refund.businessId, "refund:request");
  const provider = await requireExecutionAvailable();
  if (refund.status !== "PROCESSING") throw new AppError(409, "REFUND_NOT_PROCESSING", "This refund is not waiting for a transaction");
  if (refund.blockchainTransactionDigest) {
    if (refund.blockchainTransactionDigest !== digest) {
      throw new AppError(409, "TRANSACTION_ALREADY_SUBMITTED", "A transaction is already recorded for this refund");
    }
    return verifyRefund(refund.id, viewer, meta);
  }
  if (refund.provider !== provider.name) throw new AppError(409, "PROVIDER_CHANGED", "The refund provider changed since this refund started");
  if (!provider.isDigest(digest)) throw new AppError(422, "INVALID_DIGEST", "Enter the transaction digest your wallet returned");
  const [paymentUse, refundUse] = await Promise.all([
    prisma.blockchainTransaction.findUnique({ where: { digest }, select: { id: true } }),
    prisma.refund.findUnique({ where: { blockchainTransactionDigest: digest }, select: { id: true } }),
  ]);
  if (paymentUse || refundUse) throw new AppError(409, "DIGEST_ALREADY_USED", "That transaction is already recorded for another payment or refund");

  const result = await checkWithProvider(refund, digest);
  if (!result.ok && result.reason === "TRANSACTION_NOT_FOUND") {
    await audit(prisma, viewer.id, "refund.transaction_not_found", refund, meta);
    throw new AppError(422, "TRANSACTION_NOT_FOUND", "That transaction was not found on the network. Check the digest and try again.");
  }
  try {
    await prisma.$transaction(async (tx) => {
      const stored = await tx.refund.updateMany({
        where: { id: refund.id, status: "PROCESSING", blockchainTransactionDigest: null },
        data: { blockchainTransactionDigest: digest },
      });
      if (stored.count === 0) throw new AppError(409, "REFUND_CHANGED", "The refund changed. Reload and try again.");
      await audit(tx, viewer.id, "refund.transaction_submitted", refund, meta);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError(409, "DIGEST_ALREADY_USED", "That transaction is already recorded for another refund");
    throw error;
  }
  await applyVerification(refund.id, result, viewer.id);
  return getRefund(refund.id, viewer);
}

async function checkWithProvider(refund: RefundRow, digest: string): Promise<RefundVerification> {
  const provider = refundProvider();
  if (!provider || provider.name !== refund.provider) {
    throw new AppError(503, "REFUND_VERIFICATION_UNAVAILABLE", "The refund cannot be checked right now");
  }
  try {
    return await provider.verifyRefundTransaction(digest, instructionFor(refund));
  } catch (error) {
    logger.warn({ refundId: refund.id, errorType: error instanceof Error ? error.name : "unknown" }, "Refund verification unavailable");
    throw new AppError(503, "REFUND_VERIFICATION_UNAVAILABLE", "The refund cannot be checked right now. Try again later.");
  }
}

/** Applies a provider check. Retryable outcomes leave the refund PROCESSING. */
async function applyVerification(refundId: string, result: RefundVerification, actorUserId: string | null): Promise<"COMPLETED" | "FAILED" | "PENDING"> {
  const refund = await requireRefund(refundId);
  if (refund.status !== "PROCESSING") return "PENDING";
  if (result.ok) {
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await move(
        tx,
        refund,
        "COMPLETED",
        actorUserId,
        result.simulated ? "SIMULATED transaction accepted by the mock refund provider" : "Refund transaction verified on chain",
        { verifiedAt: now, completedAt: now, blockchainCheckpoint: result.checkpoint },
        { blockchainTransactionDigest: result.digest },
      );
      await audit(tx, actorUserId, "refund.completed", refund, null, { simulated: result.simulated, provider: refund.provider });
    });
    notificationEvents.refundCompleted(refund.id);
    merchantEvents.refundCompleted(refund.id);
    return "COMPLETED";
  }
  if (retryableRefundRejections.has(result.reason)) return "PENDING";
  await prisma.$transaction(async (tx) => {
    await move(tx, refund, "FAILED", actorUserId, `Transaction check failed: ${result.reason}`, { failureReason: result.reason });
    await audit(tx, actorUserId, "refund.failed", refund, null, { reason: result.reason, provider: refund.provider });
  });
  notificationEvents.refundFailed(refund.id);
  return "FAILED";
}

export async function verifyRefund(refundId: string, viewer: Viewer, _meta: RequestMeta) {
  const refund = await requireRefund(refundId);
  await requireMember(viewer, refund.businessId, "refund:request");
  if (refund.status !== "PROCESSING" || !refund.blockchainTransactionDigest) {
    throw new AppError(409, "NOTHING_TO_VERIFY", "This refund has no transaction waiting to be checked");
  }
  const result = await checkWithProvider(refund, refund.blockchainTransactionDigest);
  await applyVerification(refund.id, result, viewer.id);
  return getRefund(refund.id, viewer);
}

/** Scheduler: re-checks refunds whose transaction was reported but not yet final. */
export async function runRefundVerificationSweep(): Promise<{ checked: number; completed: number; failed: number }> {
  const waiting = await prisma.refund.findMany({
    where: { status: "PROCESSING", blockchainTransactionDigest: { not: null } },
    select: { id: true },
    take: 100,
  });
  let completed = 0;
  let failed = 0;
  for (const { id } of waiting) {
    try {
      const refund = await requireRefund(id);
      const outcome = await applyVerification(id, await checkWithProvider(refund, refund.blockchainTransactionDigest!), null);
      if (outcome === "COMPLETED") completed += 1;
      if (outcome === "FAILED") failed += 1;
    } catch (error) {
      logger.warn({ refundId: id, errorType: error instanceof Error ? error.name : "unknown" }, "Refund sweep could not check a refund");
    }
  }
  return { checked: waiting.length, completed, failed };
}

async function detail(refund: RefundRow, actions: RefundDetail["actions"]): Promise<RefundDetail> {
  const [history, payment] = await Promise.all([
    prisma.refundStatusHistory.findMany({ where: { refundId: refund.id }, include: { actor: user }, orderBy: { createdAt: "asc" } }),
    loadPayment(refund.paymentId),
  ]);
  return {
    ...toRefundRecord(refund),
    history: history.map((entry) => ({
      id: entry.id,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      reason: entry.reason,
      actorName: entry.actor?.fullName ?? null,
      createdAt: entry.createdAt.toISOString(),
    })),
    payment: toRefundablePayment(payment!),
    actions,
  };
}

export async function getRefund(refundId: string, viewer: Viewer): Promise<RefundDetail> {
  const refund = await requireRefund(refundId);
  await requireMember(viewer, refund.businessId, "payment:view");
  const role = (await memberRole(viewer, refund.businessId))!;
  const isInitiator = refund.initiatedByUserId === viewer.id;
  const canApprove = roleHasPermission(role, "refund:approve") && !isInitiator;
  const canRequest = roleHasPermission(role, "refund:request");
  return detail(refund, {
    approve: canApprove && refund.status === "PENDING_APPROVAL" && refund.approvedAt === null,
    reject: canApprove && (refund.status === "REQUESTED" || refund.status === "PENDING_APPROVAL"),
    cancel: (isInitiator ? canRequest : roleHasPermission(role, "refund:approve")) && cancellable(refund),
    execute: canRequest && (refund.status === "APPROVED" || (refund.status === "PROCESSING" && refund.blockchainTransactionDigest === null)),
    submitTransaction: canRequest && refund.status === "PROCESSING" && refund.blockchainTransactionDigest === null,
    verify: canRequest && refund.status === "PROCESSING" && refund.blockchainTransactionDigest !== null,
  });
}

export async function listRefunds(viewer: Viewer, query: RefundQuery): Promise<RefundRecord[]> {
  const allowed = await businessesWithPermission(viewer.id, "payment:view");
  const ids = query.businessId ? allowed.filter((id) => id === query.businessId) : allowed;
  if (ids.length === 0) return [];
  const rows = await prisma.refund.findMany({
    where: { businessId: { in: ids }, ...(query.status ? { status: query.status } : {}), ...(query.paymentId ? { paymentId: query.paymentId } : {}) },
    include: refundInclude,
    orderBy: { createdAt: "desc" },
    take: query.limit,
  });
  return rows.map(toRefundRecord);
}

export async function adminListRefunds(reviewer: Viewer, query: AdminRefundQuery): Promise<RefundRecord[]> {
  const own = await memberBusinessIds(reviewer.id);
  const createdAt = query.from || query.to ? { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(query.to) } : {}) } : undefined;
  const rows = await prisma.refund.findMany({
    where: {
      businessId: query.businessId ? { equals: query.businessId, notIn: own } : { notIn: own },
      ...(query.status ? { status: query.status } : {}),
      ...(query.awaitingPlatformApproval === "true" ? { status: "PENDING_APPROVAL", platformApprovedAt: null } : {}),
      ...(query.reference
        ? { OR: [{ refundReference: { contains: query.reference, mode: "insensitive" as const } }, { payment: { reference: { contains: query.reference, mode: "insensitive" as const } } }] }
        : {}),
      ...(createdAt ? { createdAt } : {}),
    },
    include: refundInclude,
    orderBy: { createdAt: "desc" },
    take: query.limit,
  });
  return rows.map(toRefundRecord);
}

export async function adminGetRefund(refundId: string, reviewer: Viewer): Promise<RefundDetail> {
  const refund = await requireRefund(refundId);
  await assertNoConflict(reviewer.id, refund.businessId);
  const pending = refund.status === "PENDING_APPROVAL";
  return detail(refund, {
    approve: pending && refund.platformApprovedAt === null,
    reject: pending || refund.status === "REQUESTED",
    cancel: false,
    execute: false,
    submitTransaction: false,
    verify: false,
  });
}
