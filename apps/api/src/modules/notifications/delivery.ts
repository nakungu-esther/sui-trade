import { isNotificationType } from "@suitrade/shared";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { EmailProviderError, getEmailProvider } from "./email/provider";
import { renderEmail } from "./email/templates";
import { notificationLink } from "./notification.presenter";

export type DeliveryOutcome = "sent" | "skipped" | "retry" | "failed" | "not_claimed";

/** How long one worker may hold a delivery. A crashed worker's lease expires and the row is retried. */
const LEASE_MS = 2 * 60 * 1000;
const MAX_DELAY_MS = 6 * 60 * 60 * 1000;

/** Exponential backoff: base, 2x base, 4x base, and so on, capped at six hours. */
export function retryDelayMs(attempt: number, baseMs = env.email.retryBaseMs): number {
  return Math.min(baseMs * 2 ** Math.max(0, attempt - 1), MAX_DELAY_MS);
}

type SendOptions = {
  now?: Date;
  /** The DB sweeper waits for nextAttemptAt. BullMQ applies its own backoff and skips that check. */
  respectSchedule?: boolean;
  maxAttempts?: number;
  retryBaseMs?: number;
};

async function emailLabel(notification: {
  businessId: string | null;
  referenceType: string | null;
  referenceId: string | null;
}): Promise<string | null> {
  const id = notification.referenceId;
  if (id) {
    switch (notification.referenceType) {
      case "invoice": {
        const invoice = await prisma.invoice.findUnique({ where: { id }, select: { invoiceNumber: true } });
        if (invoice) return invoice.invoiceNumber;
        break;
      }
      case "payment": {
        const payment = await prisma.payment.findUnique({ where: { id }, select: { invoice: { select: { invoiceNumber: true } } } });
        if (payment) return `invoice ${payment.invoice.invoiceNumber}`;
        break;
      }
      case "settlement": {
        const settlement = await prisma.settlement.findUnique({
          where: { id },
          select: { payment: { select: { invoice: { select: { invoiceNumber: true } } } } },
        });
        if (settlement) return `invoice ${settlement.payment.invoice.invoiceNumber}`;
        break;
      }
      case "business": {
        const business = await prisma.business.findUnique({ where: { id }, select: { businessName: true } });
        if (business) return business.businessName;
        break;
      }
      default:
        break;
    }
  }
  if (notification.businessId) {
    const business = await prisma.business.findUnique({ where: { id: notification.businessId }, select: { businessName: true } });
    return business?.businessName ?? null;
  }
  return null;
}

function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "Unknown delivery error";
  return message.slice(0, 300);
}

/**
 * Makes one attempt to send one email delivery. Safe to call from several workers at once:
 * the row is claimed with a lease first, and only the holder sends.
 * Never throws for provider errors; the outcome says what happened.
 */
export async function sendEmail(deliveryId: string, options: SendOptions = {}): Promise<DeliveryOutcome> {
  const now = options.now ?? new Date();
  const maxAttempts = options.maxAttempts ?? env.email.maxAttempts;
  const claim = await prisma.notificationDelivery.updateMany({
    where: {
      id: deliveryId,
      channel: "EMAIL",
      status: "QUEUED",
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      ...(options.respectSchedule ? { nextAttemptAt: { lte: now } } : {}),
    },
    data: { attemptCount: { increment: 1 }, lastAttemptAt: now, lockedUntil: new Date(now.getTime() + LEASE_MS) },
  });
  if (claim.count === 0) return "not_claimed";

  const delivery = await prisma.notificationDelivery.findUniqueOrThrow({
    where: { id: deliveryId },
    include: {
      notification: {
        include: { user: { select: { email: true, fullName: true, status: true } } },
      },
    },
  });
  const { notification } = delivery;
  const provider = getEmailProvider();

  const finish = async (
    status: "SENT" | "FAILED" | "SKIPPED",
    data: { providerReference?: string | null; failureReason?: string | null },
  ) => {
    await prisma.$transaction([
      prisma.notificationDelivery.update({
        where: { id: delivery.id },
        data: {
          status,
          provider: provider.name,
          providerReference: data.providerReference ?? null,
          failureReason: data.failureReason ?? null,
          lockedUntil: null,
        },
      }),
      // An EMAIL-only notification has no in-app copy, so its status follows the email.
      prisma.notification.updateMany({
        where: { id: notification.id, channel: "EMAIL" },
        data: { status: status === "SENT" ? "DELIVERED" : "FAILED" },
      }),
    ]);
  };

  if (notification.user.status !== "ACTIVE") {
    await finish("SKIPPED", { failureReason: "The account is not active" });
    return "skipped";
  }
  const type = isNotificationType(notification.type) ? notification.type : null;
  const rendered = type
    ? renderEmail(type, {
        recipientName: notification.user.fullName,
        label: await emailLabel(notification),
        link: notificationLink(notification),
      })
    : null;
  if (!rendered) {
    await finish("SKIPPED", { failureReason: "This notification type is not sent by email" });
    return "skipped";
  }

  try {
    const result = await provider.send({ to: notification.user.email, ...rendered, idempotencyKey: delivery.id });
    if (result.outcome === "sent") {
      await finish("SENT", { providerReference: result.providerReference });
      return "sent";
    }
    await finish("SKIPPED", { failureReason: result.reason });
    return "skipped";
  } catch (error) {
    const transient = error instanceof EmailProviderError ? error.transient : true;
    const failureReason = reasonOf(error);
    if (transient && delivery.attemptCount < maxAttempts) {
      await prisma.notificationDelivery.update({
        where: { id: delivery.id },
        data: {
          status: "QUEUED",
          provider: provider.name,
          failureReason,
          lockedUntil: null,
          nextAttemptAt: new Date(now.getTime() + retryDelayMs(delivery.attemptCount, options.retryBaseMs)),
        },
      });
      logger.warn({ deliveryId, attempt: delivery.attemptCount, reason: failureReason }, "Email delivery will be retried");
      return "retry";
    }
    await finish("FAILED", { failureReason });
    logger.error({ deliveryId, attempt: delivery.attemptCount, reason: failureReason }, "Email delivery failed");
    return "failed";
  }
}

export type QueueRunSummary = Record<DeliveryOutcome, number>;

/**
 * Sends queued email deliveries that are due. Without Redis this is the delivery loop.
 * With Redis it is a safety net: staleAfterMs makes it pick up only rows that BullMQ appears to have lost.
 */
export async function processNotificationQueue(
  options: { now?: Date; limit?: number; staleAfterMs?: number; maxAttempts?: number; retryBaseMs?: number } = {},
): Promise<QueueRunSummary> {
  const now = options.now ?? new Date();
  const dueBefore = new Date(now.getTime() - (options.staleAfterMs ?? 0));
  const rows = await prisma.notificationDelivery.findMany({
    where: {
      channel: "EMAIL",
      status: "QUEUED",
      nextAttemptAt: { lte: dueBefore },
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    },
    orderBy: { nextAttemptAt: "asc" },
    take: options.limit ?? 50,
    select: { id: true },
  });
  const summary: QueueRunSummary = { sent: 0, skipped: 0, retry: 0, failed: 0, not_claimed: 0 };
  for (const row of rows) {
    const outcome = await sendEmail(row.id, {
      now,
      respectSchedule: true,
      maxAttempts: options.maxAttempts,
      retryBaseMs: options.retryBaseMs,
    });
    summary[outcome] += 1;
  }
  return summary;
}
