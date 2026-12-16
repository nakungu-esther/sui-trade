import { formatMinorUnits } from "@suitrade/shared";
import type { Prisma } from "../../../generated/prisma/client";
import type { InvoiceWithItems } from "../invoices/invoice.service";

/**
 * What external developers see. These shapes are used both by /api/v1 responses and by webhook
 * payloads, which travel to third-party servers, so they leave out what an integration does not need:
 * buyer email and postal address, payer and refund wallet addresses, provider references, internal
 * user ids, free-text dispute descriptions, tax and registration numbers. Amounts are decimal strings.
 */

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

export function presentInvoice(invoice: InvoiceWithItems, hostedUrl?: string) {
  const decimals = invoice.currencyDecimals;
  return {
    id: invoice.id,
    object: "invoice" as const,
    invoiceNumber: invoice.invoiceNumber,
    status: invoice.status,
    currency: invoice.currency.trim(),
    subtotal: formatMinorUnits(invoice.subtotalMinor, decimals),
    tax: formatMinorUnits(invoice.taxMinor, decimals),
    discount: formatMinorUnits(invoice.discountMinor, decimals),
    total: formatMinorUnits(invoice.totalMinor, decimals),
    issueDate: invoice.issueDate.toISOString().slice(0, 10),
    dueDate: invoice.dueAt.toISOString().slice(0, 10),
    buyer: {
      name: invoice.buyerName,
      company: invoice.buyerCompany,
      country: invoice.buyerCountry.trim(),
    },
    items: invoice.items.map((item) => ({
      description: item.description,
      quantity: item.quantity.toString(),
      unitPrice: formatMinorUnits(item.unitAmountMinor, decimals),
      lineTotal: formatMinorUnits(item.lineTotalMinor, decimals),
    })),
    notes: invoice.notes,
    terms: invoice.paymentTerms,
    /** Returned only by the issue call, which creates a fresh link. Links are not stored in clear text. */
    ...(hostedUrl ? { hostedUrl } : {}),
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString(),
  };
}

export const paymentInclude = {
  paymentIntent: { include: { supportedAsset: { select: { symbol: true } } } },
  blockchainTransaction: true,
} satisfies Prisma.PaymentInclude;
export type PaymentForApi = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;

export function presentPayment(payment: PaymentForApi) {
  const intent = payment.paymentIntent;
  const chain = payment.blockchainTransaction;
  return {
    id: payment.id,
    object: "payment" as const,
    reference: payment.reference,
    status: payment.status,
    invoiceId: payment.invoiceId,
    amount: formatMinorUnits(payment.amountBase, intent.decimals),
    asset: { symbol: intent.supportedAsset?.symbol ?? null, coinType: intent.tokenType, decimals: intent.decimals },
    network: intent.network,
    /** Present once the backend has verified the transaction on chain. */
    transaction: chain
      ? {
          digest: chain.digest,
          checkpoint: chain.checkpoint?.toString() ?? null,
          executionStatus: chain.executionStatus,
          verifiedAt: chain.verifiedAt.toISOString(),
        }
      : null,
    createdAt: payment.createdAt.toISOString(),
    confirmedAt: iso(payment.confirmedAt),
  };
}

export const settlementInclude = {
  payment: { select: { paymentIntent: { select: { decimals: true } } } },
} satisfies Prisma.SettlementInclude;
export type SettlementForApi = Prisma.SettlementGetPayload<{ include: typeof settlementInclude }>;

function minor(value: bigint | null, decimals: number | null): string | null {
  return value === null || decimals === null ? null : formatMinorUnits(value, decimals);
}

export function presentSettlement(settlement: SettlementForApi) {
  const payoutDecimals = settlement.payoutDecimals;
  return {
    id: settlement.id,
    object: "settlement" as const,
    paymentId: settlement.paymentId,
    status: settlement.status,
    source: {
      asset: settlement.sourceAsset,
      amount: formatMinorUnits(settlement.sourceAmountBase, settlement.payment.paymentIntent.decimals),
    },
    payout: {
      currency: settlement.payoutCurrency?.trim() ?? null,
      estimatedAmount: minor(settlement.estimatedPayoutMinor, payoutDecimals),
      providerFee: minor(settlement.providerFeeMinor, payoutDecimals),
      expectedAmount: minor(settlement.expectedPayoutMinor, payoutDecimals),
      netAmount: minor(settlement.netPayoutMinor, payoutDecimals),
    },
    /** True when the payout was produced by the development mock provider. No money moved. */
    simulated: settlement.simulated,
    createdAt: settlement.createdAt.toISOString(),
    updatedAt: settlement.updatedAt.toISOString(),
    completedAt: iso(settlement.completedAt),
  };
}

export type PaymentLinkRow = Prisma.PaymentLinkGetPayload<object>;

export function presentPaymentLink(link: PaymentLinkRow, now = new Date()) {
  return {
    id: link.id,
    object: "payment_link" as const,
    reference: link.reference,
    title: link.title,
    description: link.description,
    amount: formatMinorUnits(link.amountMinor, link.currencyDecimals),
    currency: link.currency.trim(),
    status: link.status,
    expiresAt: iso(link.expiresAt),
    expired: link.expiresAt !== null && link.expiresAt <= now,
    /** Paying through a link needs the payments core, which is not available yet. */
    paymentAvailable: false,
    createdAt: link.createdAt.toISOString(),
    updatedAt: link.updatedAt.toISOString(),
  };
}

export type BusinessRow = Prisma.BusinessGetPayload<object>;

export function presentBusiness(business: BusinessRow) {
  return {
    id: business.id,
    object: "business" as const,
    name: business.businessName,
    tradingName: business.tradingName,
    country: business.country.trim(),
    businessType: business.businessType,
    industry: business.industry,
    website: business.website,
    verificationStatus: business.verificationStatus,
    /** True for the sandbox business that TEST keys use. Its data is simulated. */
    sandbox: business.isSandbox,
    createdAt: business.createdAt.toISOString(),
  };
}

export function presentDispute(dispute: Prisma.DisputeGetPayload<object>) {
  return {
    id: dispute.id,
    object: "dispute" as const,
    reference: dispute.disputeReference,
    paymentId: dispute.paymentId,
    invoiceId: dispute.invoiceId,
    type: dispute.disputeType,
    status: dispute.status,
    openedAt: dispute.openedAt.toISOString(),
  };
}

export function presentRefund(refund: Prisma.RefundGetPayload<object>) {
  return {
    id: refund.id,
    object: "refund" as const,
    reference: refund.refundReference,
    paymentId: refund.paymentId,
    disputeId: refund.disputeId,
    type: refund.refundType,
    amount: formatMinorUnits(refund.amountBase, refund.decimals),
    coinType: refund.assetType,
    network: refund.network,
    status: refund.status,
    transactionDigest: refund.blockchainTransactionDigest,
    simulated: refund.simulated,
    completedAt: iso(refund.completedAt),
  };
}
