import { randomBytes } from "node:crypto";
import { parseMinorUnits } from "@suitrade/shared";
import type { CreatePaymentLinkInput } from "@suitrade/validation";
import { requireCurrency } from "../../lib/currencies";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import type { InvoiceActor } from "../invoices/invoice.service";
import { merchantEvents } from "./merchant-events";
import { presentPaymentLink } from "./presenters";

/**
 * Payment links record an amount a business wants to collect. They cannot be paid yet: checkout
 * needs the payments core, so every link reports paymentAvailable: false and has no public page.
 */

const MAX_EXPIRY_MS = 365 * 86_400_000;

function reference(): string {
  return `PL-${randomBytes(6).toString("hex").toUpperCase()}`;
}

export async function createPaymentLink(businessId: string, input: CreatePaymentLinkInput, actor: InvoiceActor, meta: RequestMeta) {
  const currency = await requireCurrency(input.currency, { type: "FIAT" });
  let amountMinor: bigint;
  try {
    amountMinor = parseMinorUnits(input.amount, currency.decimals);
  } catch (error) {
    throw new AppError(422, "INVALID_AMOUNT", error instanceof Error ? error.message : "The amount is not valid");
  }
  if (amountMinor <= BigInt(0)) throw new AppError(422, "INVALID_AMOUNT", "The amount must be greater than zero");
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt && (expiresAt.getTime() <= Date.now() || expiresAt.getTime() > Date.now() + MAX_EXPIRY_MS)) {
    throw new AppError(422, "INVALID_EXPIRY", "expiresAt must be in the future and within one year");
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const link = await prisma.$transaction(async (tx) => {
        const created = await tx.paymentLink.create({
          data: {
            businessId,
            reference: reference(),
            title: input.title,
            description: input.description ?? null,
            currency: currency.code,
            currencyDecimals: currency.decimals,
            amountMinor,
            expiresAt,
            createdByUserId: actor.userId,
            createdByApiKeyId: actor.userId === null ? actor.apiKeyId : null,
          },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: actor.userId,
            action: "payment_link.create",
            entityType: "payment_link",
            entityId: created.id,
            businessId,
            metadata: { reference: created.reference, ...(actor.userId === null ? { apiKeyId: actor.apiKeyId, keyPrefix: actor.keyPrefix } : {}) },
            ipAddress: meta.ipAddress,
          },
        });
        return created;
      });
      merchantEvents.paymentLinkCreated(link.id);
      return presentPaymentLink(link);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new AppError(503, "REFERENCE_UNAVAILABLE", "Could not allocate a payment link reference. Try again.");
}
