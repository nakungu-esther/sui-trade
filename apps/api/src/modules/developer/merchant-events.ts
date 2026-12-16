import { randomUUID } from "node:crypto";
import { API_VERSION, type WebhookEventType } from "@suitrade/shared";
import { isUniqueViolation } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { invoiceInclude } from "../invoices/invoice.service";
import { deliverInBackground } from "./webhook-delivery";
import {
  paymentInclude,
  presentDispute,
  presentInvoice,
  presentPayment,
  presentPaymentLink,
  presentRefund,
  presentSettlement,
  settlementInclude,
} from "./presenters";

/**
 * Outbound merchant events.
 *
 * Only backend services call these, after their transaction has committed. Each producer reloads the
 * record and checks its state, so an event never announces something the database does not show;
 * payment.confirmed in particular is only produced for a payment the backend verified on chain,
 * never for a browser's claim. Each event has a dedupe key, so calling a producer twice records one
 * event. The stored payload is exactly what is delivered, on every attempt.
 *
 * Work runs in the background: a webhook problem never fails or delays the business action.
 */

const pending = new Set<Promise<unknown>>();

function dispatch(event: string, task: () => Promise<unknown>): void {
  const promise: Promise<unknown> = Promise.resolve()
    .then(task)
    .catch((error: unknown) => logger.error({ err: error, event }, "Merchant event failed"))
    .finally(() => pending.delete(promise));
  pending.add(promise);
}

/** Waits for background event work, including the first delivery attempts. Used by tests and shutdown. */
export async function drainMerchantEvents(): Promise<void> {
  const { drainDeliveries } = await import("./webhook-delivery");
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
  await drainDeliveries();
}

export type EventPayload = {
  id: string;
  object: "event";
  type: string;
  apiVersion: string;
  createdAt: string;
  /** False for events of a sandbox business. */
  livemode: boolean;
  /** True for events produced by the sandbox simulator or a development mock provider. */
  simulated: boolean;
  data: { object: unknown };
};

function skip(event: string, reason: string, context: Record<string, string>): null {
  logger.info({ event, reason, ...context }, "Merchant event not recorded");
  return null;
}

/**
 * Records an event and a pending delivery for every active endpoint of the business subscribed to
 * it, in one transaction. Returns null when the dedupe key was already used.
 */
export async function recordEvent(input: {
  businessId: string;
  type: WebhookEventType | "webhook.test";
  dedupeKey: string;
  object: unknown;
  simulated?: boolean;
  /** Restricts delivery to one endpoint (connectivity tests). */
  onlyEndpointId?: string;
}): Promise<{ eventId: string; deliveryIds: string[] } | null> {
  const business = await prisma.business.findUnique({ where: { id: input.businessId }, select: { isSandbox: true } });
  if (!business) return null;
  const id = randomUUID();
  const payload: EventPayload = {
    id,
    object: "event",
    type: input.type,
    apiVersion: API_VERSION,
    createdAt: new Date().toISOString(),
    livemode: !business.isSandbox,
    simulated: input.simulated ?? false,
    data: { object: input.object },
  };
  try {
    const deliveryIds = await prisma.$transaction(async (tx) => {
      await tx.merchantEvent.create({
        data: {
          id,
          businessId: input.businessId,
          eventType: input.type,
          dedupeKey: input.dedupeKey,
          payload: payload as object,
          simulated: payload.simulated,
        },
      });
      const endpoints = await tx.webhookEndpoint.findMany({
        where: input.onlyEndpointId
          ? { id: input.onlyEndpointId, businessId: input.businessId }
          : { businessId: input.businessId, status: "ACTIVE", subscribedEvents: { has: input.type } },
        select: { id: true },
      });
      const ids: string[] = [];
      for (const endpoint of endpoints) {
        const delivery = await tx.webhookDelivery.create({
          data: { eventId: id, endpointId: endpoint.id, deliveryStatus: "PENDING", nextRetryAt: new Date() },
          select: { id: true },
        });
        ids.push(delivery.id);
      }
      return ids;
    });
    return { eventId: id, deliveryIds };
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

function emit(type: WebhookEventType, entityId: string, build: () => Promise<{ businessId: string; object: unknown; simulated?: boolean } | null>) {
  dispatch(type, async () => {
    const built = await build();
    if (!built) return;
    const result = await recordEvent({ type, dedupeKey: `${type}:${entityId}`, ...built });
    if (result) deliverInBackground(result.deliveryIds);
  });
}

// ---------------------------------------------------------------- producers

async function loadInvoice(type: string, invoiceId: string, accept: (status: string) => boolean) {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: invoiceInclude });
  if (!invoice) return skip(type, "invoice not found", { invoiceId });
  if (!accept(invoice.status)) return skip(type, "invoice status does not match", { invoiceId, status: invoice.status });
  return { businessId: invoice.businessId, object: presentInvoice(invoice) };
}

async function loadPayment(type: string, paymentId: string, accept: (payment: { status: string; verified: boolean }) => boolean) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: paymentInclude });
  if (!payment) return skip(type, "payment not found", { paymentId });
  const verified = payment.blockchainTransaction?.executionStatus === "SUCCESS";
  if (!accept({ status: payment.status, verified })) return skip(type, "payment state does not match", { paymentId, status: payment.status });
  return { businessId: payment.businessId, object: presentPayment(payment) };
}

async function loadSettlement(type: string, settlementId: string, accepted: string[]) {
  const settlement = await prisma.settlement.findUnique({ where: { id: settlementId }, include: settlementInclude });
  if (!settlement) return skip(type, "settlement not found", { settlementId });
  if (!accepted.includes(settlement.status)) return skip(type, "settlement status does not match", { settlementId, status: settlement.status });
  return { businessId: settlement.businessId, object: presentSettlement(settlement), simulated: settlement.simulated };
}

export const merchantEvents = {
  invoiceCreated: (invoiceId: string) => emit("invoice.created", invoiceId, () => loadInvoice("invoice.created", invoiceId, () => true)),
  invoiceIssued: (invoiceId: string) =>
    emit("invoice.issued", invoiceId, () => loadInvoice("invoice.issued", invoiceId, (status) => status !== "DRAFT" && status !== "CANCELLED")),
  /** For the payments core: call after an invoice is marked PAID by a verified payment. */
  invoicePaid: (invoiceId: string) => emit("invoice.paid", invoiceId, () => loadInvoice("invoice.paid", invoiceId, (status) => status === "PAID")),
  /** For the payments core: a transaction was reported and is waiting for verification. */
  paymentPending: (paymentId: string) =>
    emit("payment.pending", paymentId, () => loadPayment("payment.pending", paymentId, (p) => p.status === "PENDING" || p.status === "CONFIRMING")),
  /** For the payments core: only after the backend verified the transaction on chain. */
  paymentConfirmed: (paymentId: string) =>
    emit("payment.confirmed", paymentId, () => loadPayment("payment.confirmed", paymentId, (p) => p.status === "CONFIRMED" && p.verified)),
  paymentFailed: (paymentId: string) => emit("payment.failed", paymentId, () => loadPayment("payment.failed", paymentId, (p) => p.status === "FAILED")),
  paymentLinkCreated: (linkId: string) =>
    emit("payment_link.created", linkId, async () => {
      const link = await prisma.paymentLink.findUnique({ where: { id: linkId } });
      return link ? { businessId: link.businessId, object: presentPaymentLink(link) } : skip("payment_link.created", "link not found", { linkId });
    }),
  settlementQuoted: (settlementId: string) =>
    emit("settlement.quoted", settlementId, () => loadSettlement("settlement.quoted", settlementId, ["QUOTED", "PROCESSING", "COMPLETED", "FAILED"])),
  settlementProcessing: (settlementId: string) =>
    emit("settlement.processing", settlementId, () => loadSettlement("settlement.processing", settlementId, ["PROCESSING", "COMPLETED", "FAILED"])),
  settlementCompleted: (settlementId: string) =>
    emit("settlement.completed", settlementId, () => loadSettlement("settlement.completed", settlementId, ["COMPLETED"])),
  settlementFailed: (settlementId: string) => emit("settlement.failed", settlementId, () => loadSettlement("settlement.failed", settlementId, ["FAILED"])),
  disputeOpened: (disputeId: string) =>
    emit("dispute.opened", disputeId, async () => {
      const dispute = await prisma.dispute.findUnique({ where: { id: disputeId } });
      return dispute ? { businessId: dispute.businessId, object: presentDispute(dispute) } : skip("dispute.opened", "dispute not found", { disputeId });
    }),
  refundCompleted: (refundId: string) =>
    emit("refund.completed", refundId, async () => {
      const refund = await prisma.refund.findUnique({ where: { id: refundId } });
      if (!refund) return skip("refund.completed", "refund not found", { refundId });
      if (refund.status !== "COMPLETED") return skip("refund.completed", "refund is not completed", { refundId, status: refund.status });
      return { businessId: refund.businessId, object: presentRefund(refund), simulated: refund.simulated };
    }),
};
