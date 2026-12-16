import { randomBytes } from "node:crypto";
import { formatMinorUnits, type SandboxScenario } from "@suitrade/shared";
import type { SandboxBusinessView } from "@suitrade/types";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { invoiceInclude } from "../invoices/invoice.service";
import { recordEvent } from "./merchant-events";
import { presentInvoice } from "./presenters";
import { deliverInBackground } from "./webhook-delivery";

/**
 * Sandbox businesses.
 *
 * Every real business can have one sandbox twin: a separate businesses row with is_sandbox = true,
 * no members (so it never appears in anyone's dashboard), and no verification. TEST API keys and
 * TEST webhook endpoints belong to the twin, so a TEST key can only ever read the twin's records;
 * the database refuses a TEST key on a real business and a LIVE key on a sandbox.
 */

export type DeveloperEnvironment = "TEST" | "LIVE";

function view(business: { id: string; businessName: string; sandboxOfBusinessId: string | null; createdAt: Date }): SandboxBusinessView {
  return { id: business.id, name: business.businessName, parentBusinessId: business.sandboxOfBusinessId!, createdAt: business.createdAt.toISOString() };
}

export async function findSandbox(parentBusinessId: string) {
  return prisma.business.findUnique({ where: { sandboxOfBusinessId: parentBusinessId } });
}

export async function ensureSandbox(parentBusinessId: string, actorUserId: string, meta: RequestMeta): Promise<SandboxBusinessView> {
  const existing = await findSandbox(parentBusinessId);
  if (existing) return view(existing);
  const parent = await prisma.business.findUnique({ where: { id: parentBusinessId } });
  if (!parent || parent.isSandbox) throw new AppError(404, "NOT_FOUND", "Business not found");
  try {
    const created = await prisma.$transaction(async (tx) => {
      const sandbox = await tx.business.create({
        data: {
          ownerId: parent.ownerId,
          businessName: `${parent.businessName} (Sandbox)`.slice(0, 160),
          legalName: `${parent.legalName} (Sandbox – simulated data)`.slice(0, 200),
          country: parent.country,
          businessType: parent.businessType,
          industry: parent.industry,
          description: "SIMULATED. Sandbox business for TEST API keys. No real payments or payouts.",
          isSandbox: true,
          sandboxOfBusinessId: parent.id,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: "developer.sandbox_created",
          entityType: "business",
          entityId: sandbox.id,
          businessId: parent.id,
          metadata: { parentBusinessId: parent.id },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });
      return sandbox;
    });
    return view(created);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const winner = await findSandbox(parentBusinessId);
    if (!winner) throw error;
    return view(winner);
  }
}

/** The business that keys and endpoints of an environment belong to. TEST creates the sandbox on first use. */
export async function environmentBusinessId(
  parentBusinessId: string,
  environment: DeveloperEnvironment,
  actor?: { userId: string; meta: RequestMeta },
): Promise<string | null> {
  if (environment === "LIVE") return parentBusinessId;
  const sandbox = await findSandbox(parentBusinessId);
  if (sandbox) return sandbox.id;
  if (!actor) return null;
  return (await ensureSandbox(parentBusinessId, actor.userId, actor.meta)).id;
}

/** Ids of the business and its sandbox, for listing both environments together. */
export async function developerBusinessIds(parentBusinessId: string): Promise<{ live: string; test: string | null }> {
  const sandbox = await findSandbox(parentBusinessId);
  return { live: parentBusinessId, test: sandbox?.id ?? null };
}

// ---------------------------------------------------------------- simulator

function simulatedId(kind: string): string {
  return `sim_${kind}_${randomBytes(9).toString("base64url")}`;
}

/**
 * Emits one SIMULATED event about a sandbox invoice and delivers it to the sandbox's endpoints.
 * Nothing else changes: no payment or settlement rows, no invoice status change, no chain or payout
 * provider calls. The objects carry `simulated: true` and ids starting with sim_.
 */
export async function simulateSandboxEvent(
  parentBusinessId: string,
  input: { scenario: SandboxScenario; invoiceId: string },
  actorUserId: string,
  meta: RequestMeta,
): Promise<{ eventId: string; eventType: string; deliveries: number }> {
  const sandbox = await findSandbox(parentBusinessId);
  if (!sandbox) throw new AppError(409, "SANDBOX_NOT_CREATED", "Create a sandbox key first");
  const invoice = await prisma.invoice.findFirst({ where: { id: input.invoiceId, businessId: sandbox.id }, include: invoiceInclude });
  if (!invoice) throw new AppError(404, "NOT_FOUND", "Sandbox invoice not found");
  if (invoice.status === "DRAFT" || invoice.status === "CANCELLED") {
    throw new AppError(409, "INVOICE_NOT_ISSUED", "Issue the sandbox invoice before simulating payment events");
  }

  const now = new Date().toISOString();
  const total = formatMinorUnits(invoice.totalMinor, invoice.currencyDecimals);
  const paymentId = simulatedId("pay");
  const payment = (status: string) => ({
    id: paymentId,
    object: "payment",
    reference: `SIM-${paymentId.slice(8, 16).toUpperCase()}`,
    status,
    invoiceId: invoice.id,
    amount: total,
    asset: { symbol: "SIM", coinType: "simulated", decimals: invoice.currencyDecimals },
    network: "sandbox",
    transaction: status === "CONFIRMED" ? { digest: simulatedId("tx"), checkpoint: null, executionStatus: "SUCCESS", verifiedAt: now } : null,
    createdAt: now,
    confirmedAt: status === "CONFIRMED" ? now : null,
    simulated: true,
  });
  const settlement = (status: string) => ({
    id: simulatedId("stl"),
    object: "settlement",
    paymentId,
    status,
    source: { asset: "simulated", amount: total },
    payout: { currency: invoice.currency.trim(), estimatedAmount: total, providerFee: "0", expectedAmount: total, netAmount: null },
    simulated: true,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  });

  const objects: Record<SandboxScenario, unknown> = {
    "invoice.paid": { ...presentInvoice(invoice), status: "PAID", simulated: true },
    "payment.pending": payment("PENDING"),
    "payment.confirmed": payment("CONFIRMED"),
    "payment.failed": payment("FAILED"),
    "settlement.quoted": settlement("QUOTED"),
    "settlement.processing": settlement("PROCESSING"),
    "settlement.failed": settlement("FAILED"),
  };

  const recorded = await recordEvent({
    businessId: sandbox.id,
    type: input.scenario,
    dedupeKey: `simulated:${input.scenario}:${invoice.id}:${randomBytes(8).toString("hex")}`,
    object: objects[input.scenario],
    simulated: true,
  });
  if (!recorded) throw new AppError(409, "SIMULATION_FAILED", "The simulated event could not be recorded");
  await prisma.auditLog.create({
    data: {
      actorUserId,
      action: "developer.sandbox_event_simulated",
      entityType: "merchant_event",
      entityId: recorded.eventId,
      businessId: parentBusinessId,
      metadata: { scenario: input.scenario, sandboxBusinessId: sandbox.id, invoiceId: invoice.id },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    },
  });
  deliverInBackground(recorded.deliveryIds);
  return { eventId: recorded.eventId, eventType: input.scenario, deliveries: recorded.deliveryIds.length };
}
