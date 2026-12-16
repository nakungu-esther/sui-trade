import { AppError, isUniqueViolation } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { verificationProvider, WebhookRejected } from "../../lib/verification/provider";

const TERMINAL = new Set(["COMPLETED_CLEAR", "COMPLETED_REVIEW", "FAILED"]);

/**
 * Records a provider result for the reviewer. It never changes the business verification status:
 * approval is always a person's decision. Duplicate deliveries are acknowledged and ignored.
 */
export async function handleVerificationWebhook(rawBody: Buffer, headers: Record<string, string | undefined>) {
  const provider = verificationProvider();
  if (!provider) throw new AppError(404, "NOT_FOUND", "Not found");
  let result;
  try {
    result = provider.processVerificationWebhook(rawBody, headers);
  } catch (error) {
    if (error instanceof WebhookRejected) {
      logger.warn({ provider: provider.name, reason: error.message }, "verification webhook rejected");
      throw new AppError(401, "WEBHOOK_REJECTED", "Webhook signature or body is invalid");
    }
    throw error;
  }
  try {
    return await prisma.$transaction(async (tx) => {
      // Inserted inside the transaction: if processing fails, the provider's retry is not mistaken for a duplicate.
      await tx.webhookEvent.create({ data: { provider: provider.name, eventId: result.eventId } });
      const session = await tx.verificationProviderSession.findUnique({
        where: { provider_externalReference: { provider: provider.name, externalReference: result.externalReference } },
      });
      if (!session) {
        await tx.auditLog.create({
          data: {
            actorUserId: null,
            action: "verification.webhook_unmatched",
            entityType: "webhook_event",
            entityId: null,
            metadata: { provider: provider.name, eventId: result.eventId },
            ipAddress: null,
          },
        });
        await tx.webhookEvent.update({
          where: { provider_eventId: { provider: provider.name, eventId: result.eventId } },
          data: { processedAt: new Date() },
        });
        return { accepted: true, applied: false };
      }
      const applied = !TERMINAL.has(session.status);
      if (applied) {
        await tx.verificationProviderSession.update({
          where: { id: session.id },
          data: { status: result.status, resultSummary: result.resultSummary },
        });
      }
      await tx.auditLog.create({
        data: {
          actorUserId: null,
          action: applied ? "verification.provider_result_recorded" : "verification.provider_result_ignored",
          entityType: "verification_provider_session",
          entityId: session.id,
          metadata: {
            businessId: session.businessId,
            provider: provider.name,
            status: result.status,
            previousStatus: session.status,
            simulated: session.simulated,
          },
          ipAddress: null,
        },
      });
      await tx.webhookEvent.update({
        where: { provider_eventId: { provider: provider.name, eventId: result.eventId } },
        data: { processedAt: new Date() },
      });
      return { accepted: true, applied };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { accepted: true, applied: false, duplicate: true };
    throw error;
  }
}
