import { formatMinorUnits, refundBalance, roleHasPermission, type BusinessPermission, type BusinessRole, type PlatformRole, type RefundStatus } from "@suitrade/shared";
import type { AssetAmount, RefundablePayment, SettlementRefundView } from "@suitrade/types";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { AppError } from "../../lib/errors";
import { prisma, type Db } from "../../lib/prisma";
import { normalizeCoinType } from "../../lib/sui/contract";

/**
 * Payment facts shared by disputes and refunds. Everything is read from the API's own records:
 * the payment, its verified on-chain record and its payment intent. Nothing comes from the client.
 */

export type Viewer = { id: string; platformRole: PlatformRole };

/** Membership check. Someone outside the business gets 404, so existence does not leak. */
export async function requireMember(viewer: Viewer, businessId: string, permission: BusinessPermission, db: Db = prisma): Promise<BusinessRole> {
  const member = await db.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId: viewer.id } },
    select: { role: true },
  });
  if (!member) throw new AppError(404, "NOT_FOUND", "Not found");
  if (!roleHasPermission(member.role, permission)) throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
  return member.role;
}

export async function memberRole(viewer: Viewer, businessId: string, db: Db = prisma): Promise<BusinessRole | null> {
  const member = await db.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId: viewer.id } },
    select: { role: true },
  });
  return member?.role ?? null;
}

export async function businessesWithPermission(userId: string, permission: BusinessPermission): Promise<string[]> {
  const memberships = await prisma.businessMember.findMany({ where: { userId }, select: { businessId: true, role: true } });
  return memberships.filter((member) => roleHasPermission(member.role, permission)).map((member) => member.businessId);
}

export const paymentInclude = {
  blockchainTransaction: true,
  business: { select: { businessName: true } },
  invoice: { select: { invoiceNumber: true } },
  settlement: { select: { status: true, sourceAmountBase: true } },
  paymentIntent: {
    select: {
      tokenType: true,
      network: true,
      decimals: true,
      recipientAddress: true,
      wallet: { select: { businessId: true, walletAddress: true, network: true } },
      supportedAsset: { select: { currencyCode: true } },
    },
  },
  refunds: { select: { status: true, amountBase: true } },
} as const;

export async function loadPayment(paymentId: string, db: Db = prisma) {
  return db.payment.findUnique({ where: { id: paymentId }, include: paymentInclude });
}

export type LoadedPayment = NonNullable<Awaited<ReturnType<typeof loadPayment>>>;

/** Serializes refund and settlement decisions for one payment until the transaction ends. */
export async function lockPayment(db: Db, paymentId: string): Promise<void> {
  await db.$queryRaw`SELECT "id" FROM "payments" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;
}

/**
 * Whether the payment record is a consistent, verified on-chain payment. Returns a reason code, or
 * null when it is. The details stay in audit logs; merchants see a general message.
 */
export function verifiedPaymentProblem(payment: LoadedPayment): string | null {
  const chain = payment.blockchainTransaction;
  const intent = payment.paymentIntent;
  if (payment.status !== "CONFIRMED" || !payment.confirmedAt) return "PAYMENT_NOT_CONFIRMED";
  if (!chain) return "NO_ONCHAIN_RECORD";
  if (chain.executionStatus !== "SUCCESS") return "ONCHAIN_FAILURE";
  if (chain.amountBase !== payment.amountBase) return "AMOUNT_DIFFERS";
  if (chain.network !== intent.network) return "NETWORK_DIFFERS";
  if (normalizeCoinType(chain.tokenType) !== normalizeCoinType(intent.tokenType)) return "ASSET_DIFFERS";
  if (normalizeSuiAddress(chain.recipientAddress) !== normalizeSuiAddress(intent.recipientAddress)) return "RECIPIENT_DIFFERS";
  if (intent.wallet.businessId !== payment.businessId) return "WALLET_NOT_BUSINESS";
  return null;
}

export function assetAmount(base: bigint, payment: LoadedPayment): AssetAmount {
  return {
    amount: formatMinorUnits(base, payment.paymentIntent.decimals),
    amountBase: base.toString(),
    assetType: payment.paymentIntent.tokenType,
    currency: payment.paymentIntent.supportedAsset?.currencyCode ?? null,
    decimals: payment.paymentIntent.decimals,
  };
}

export function balanceOf(payment: LoadedPayment, refunds = payment.refunds) {
  return refundBalance(
    payment.amountBase,
    refunds.map((refund) => ({ status: refund.status as RefundStatus, amount: refund.amountBase })),
  );
}

export function settlementView(payment: LoadedPayment): SettlementRefundView {
  const settlement = payment.settlement;
  if (!settlement) return null;
  const { refunded } = balanceOf(payment);
  const settled = ["QUOTED", "PROCESSING", "COMPLETED"].includes(settlement.status) ? settlement.sourceAmountBase : BigInt(0);
  return {
    status: settlement.status,
    sourceAmountBase: settlement.sourceAmountBase.toString(),
    payoutCompleted: settlement.status === "COMPLETED",
    needsRecoveryReview: settled + refunded > payment.amountBase,
  };
}

/** Why a new refund cannot be requested now. Merchant-safe wording. */
export function refundBlockedReason(payment: LoadedPayment): string | null {
  if (verifiedPaymentProblem(payment)) return "Only a payment verified on chain can be refunded.";
  if (payment.paymentIntent.network === "mainnet") return "Refunds are not enabled on Mainnet.";
  if (payment.settlement && ["QUOTED", "PROCESSING"].includes(payment.settlement.status)) {
    return "A payout for this payment is in progress. Refunds can be requested after it finishes.";
  }
  if (balanceOf(payment).remaining <= BigInt(0)) return "Nothing is left to refund on this payment.";
  return null;
}

export function toRefundablePayment(payment: LoadedPayment): RefundablePayment {
  const balance = balanceOf(payment);
  return {
    id: payment.id,
    reference: payment.reference,
    businessId: payment.businessId,
    businessName: payment.business.businessName,
    invoiceId: payment.invoiceId,
    invoiceNumber: payment.invoice.invoiceNumber,
    network: payment.paymentIntent.network,
    confirmedAt: payment.confirmedAt?.toISOString() ?? null,
    senderAddress: payment.blockchainTransaction?.senderAddress ?? null,
    balance: {
      original: assetAmount(balance.original, payment),
      refunded: assetAmount(balance.refunded, payment),
      reserved: assetAmount(balance.reserved, payment),
      remaining: assetAmount(balance.remaining, payment),
    },
    settlement: settlementView(payment),
    refundBlockedReason: refundBlockedReason(payment),
  };
}

/** Verified payments in the viewer's businesses, newest first, with their refund balances. */
export async function listRefundablePayments(viewer: Viewer, businessId?: string) {
  const allowed = await businessesWithPermission(viewer.id, "payment:view");
  const ids = businessId ? allowed.filter((id) => id === businessId) : allowed;
  if (ids.length === 0) return [];
  const payments = await prisma.payment.findMany({
    where: { businessId: { in: ids }, status: "CONFIRMED", blockchainTransaction: { isNot: null } },
    include: paymentInclude,
    orderBy: { confirmedAt: "desc" },
    take: 100,
  });
  return payments.map(toRefundablePayment);
}
