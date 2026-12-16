import type { CreateWebhookEndpointInput, UpdateWebhookEndpointInput, WebhookDeliveryQuery } from "@suitrade/validation";
import type { CreatedWebhookEndpoint, WebhookDeliveryRecord, WebhookEndpointRecord, WebhookTestResult } from "@suitrade/types";
import type { Prisma } from "../../../generated/prisma/client";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { encryptSecret, generateSigningSecret, hashSigningSecret } from "../../lib/webhooks/secret-box";
import { assertAllowedWebhookUrl, BlockedTargetError, resolveAndCheck } from "../../lib/webhooks/url-guard";
import { recordEvent } from "./merchant-events";
import { developerBusinessIds, environmentBusinessId } from "./sandbox.service";
import { attemptDelivery } from "./webhook-delivery";

/**
 * Webhook endpoints. URLs are checked against the SSRF rules when registered or changed, and again
 * on every delivery. The signing secret is shown once; rotation keeps the previous secret signing
 * deliveries for 24 hours so the receiver can switch without dropping events.
 */

const MAX_ENDPOINTS_PER_ENVIRONMENT = 10;
const PREVIOUS_SECRET_TTL_MS = 24 * 60 * 60 * 1000;

type EndpointRow = Prisma.WebhookEndpointGetPayload<{ include: { business: { select: { isSandbox: true } } } }>;
const include = { business: { select: { isSandbox: true } } } as const;

function toRecord(endpoint: EndpointRow, now = new Date()): WebhookEndpointRecord {
  return {
    id: endpoint.id,
    businessId: endpoint.businessId,
    environment: endpoint.business.isSandbox ? "TEST" : "LIVE",
    url: endpoint.url,
    description: endpoint.description,
    events: endpoint.subscribedEvents,
    status: endpoint.status as "ACTIVE" | "DISABLED",
    consecutiveFailures: endpoint.consecutiveFailures,
    lastSuccessAt: endpoint.lastSuccessAt?.toISOString() ?? null,
    lastFailureAt: endpoint.lastFailureAt?.toISOString() ?? null,
    previousSecretActiveUntil:
      endpoint.previousSecretExpiresAt && endpoint.previousSecretExpiresAt > now ? endpoint.previousSecretExpiresAt.toISOString() : null,
    createdAt: endpoint.createdAt.toISOString(),
    updatedAt: endpoint.updatedAt.toISOString(),
  };
}

async function checkUrl(raw: string): Promise<string> {
  try {
    const url = assertAllowedWebhookUrl(raw);
    await resolveAndCheck(url);
    return url.toString();
  } catch (error) {
    if (error instanceof BlockedTargetError) throw new AppError(422, "WEBHOOK_URL_NOT_ALLOWED", error.message);
    throw error;
  }
}

async function audit(action: string, parentBusinessId: string, endpointId: string, actorUserId: string, meta: RequestMeta, metadata: Record<string, unknown>) {
  await prisma.auditLog.create({
    data: {
      actorUserId,
      action,
      entityType: "webhook_endpoint",
      entityId: endpointId,
      businessId: parentBusinessId,
      metadata: metadata as object,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    },
  });
}

/** Only the host goes in the audit log: webhook paths sometimes carry tokens. */
function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid";
  }
}

async function ownedBusinessIds(parentBusinessId: string): Promise<string[]> {
  const ids = await developerBusinessIds(parentBusinessId);
  return [ids.live, ...(ids.test ? [ids.test] : [])];
}

async function loadOwned(parentBusinessId: string, endpointId: string): Promise<EndpointRow> {
  const endpoint = await prisma.webhookEndpoint.findFirst({
    where: { id: endpointId, businessId: { in: await ownedBusinessIds(parentBusinessId) } },
    include,
  });
  if (!endpoint) throw new AppError(404, "NOT_FOUND", "Webhook endpoint not found");
  return endpoint;
}

export async function createWebhookEndpoint(
  parentBusinessId: string,
  input: CreateWebhookEndpointInput,
  actorUserId: string,
  meta: RequestMeta,
): Promise<CreatedWebhookEndpoint> {
  if (input.environment === "LIVE" && !env.merchantApi.liveKeysEnabled) {
    throw new AppError(403, "LIVE_MODE_DISABLED", "Live webhook endpoints are not enabled. Register a sandbox (TEST) endpoint.");
  }
  const url = await checkUrl(input.url);
  const businessId = (await environmentBusinessId(parentBusinessId, input.environment, { userId: actorUserId, meta }))!;
  const count = await prisma.webhookEndpoint.count({ where: { businessId } });
  if (count >= MAX_ENDPOINTS_PER_ENVIRONMENT) {
    throw new AppError(409, "TOO_MANY_ENDPOINTS", `A business can have at most ${MAX_ENDPOINTS_PER_ENVIRONMENT} webhook endpoints per environment`);
  }
  const secret = generateSigningSecret();
  const endpoint = await prisma.webhookEndpoint.create({
    data: {
      businessId,
      url,
      description: input.description ?? null,
      subscribedEvents: input.events,
      signingSecretHash: hashSigningSecret(secret),
      signingSecretEncrypted: encryptSecret(secret),
      createdByUserId: actorUserId,
    },
    include,
  });
  await audit("webhook_endpoint.create", parentBusinessId, endpoint.id, actorUserId, meta, { host: host(url), environment: input.environment, events: input.events });
  return { endpoint: toRecord(endpoint), signingSecret: secret };
}

export async function listWebhookEndpoints(parentBusinessId: string): Promise<WebhookEndpointRecord[]> {
  const endpoints = await prisma.webhookEndpoint.findMany({
    where: { businessId: { in: await ownedBusinessIds(parentBusinessId) } },
    include,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return endpoints.map((endpoint) => toRecord(endpoint));
}

export async function updateWebhookEndpoint(
  parentBusinessId: string,
  endpointId: string,
  input: UpdateWebhookEndpointInput,
  actorUserId: string,
  meta: RequestMeta,
): Promise<WebhookEndpointRecord> {
  const current = await loadOwned(parentBusinessId, endpointId);
  const url = input.url ? await checkUrl(input.url) : undefined;
  const updated = await prisma.webhookEndpoint.update({
    where: { id: current.id },
    data: {
      ...(url ? { url } : {}),
      ...(input.description !== undefined ? { description: input.description || null } : {}),
      ...(input.events ? { subscribedEvents: input.events } : {}),
      ...(input.status ? { status: input.status, ...(input.status === "ACTIVE" ? { consecutiveFailures: 0 } : {}) } : {}),
    },
    include,
  });
  const action = input.status === "DISABLED" ? "webhook_endpoint.disable" : input.status === "ACTIVE" && current.status !== "ACTIVE" ? "webhook_endpoint.enable" : "webhook_endpoint.update";
  await audit(action, parentBusinessId, current.id, actorUserId, meta, {
    changed: Object.keys(input),
    ...(url ? { host: host(url) } : {}),
  });
  return toRecord(updated);
}

export async function rotateWebhookSecret(parentBusinessId: string, endpointId: string, actorUserId: string, meta: RequestMeta): Promise<CreatedWebhookEndpoint> {
  const current = await loadOwned(parentBusinessId, endpointId);
  const secret = generateSigningSecret();
  const updated = await prisma.webhookEndpoint.update({
    where: { id: current.id },
    data: {
      signingSecretHash: hashSigningSecret(secret),
      signingSecretEncrypted: encryptSecret(secret),
      previousSecretEncrypted: current.signingSecretEncrypted,
      previousSecretExpiresAt: new Date(Date.now() + PREVIOUS_SECRET_TTL_MS),
    },
    include,
  });
  await audit("webhook_endpoint.rotate_secret", parentBusinessId, current.id, actorUserId, meta, { previousSecretHours: 24 });
  return { endpoint: toRecord(updated), signingSecret: secret };
}

/** Sends a signed webhook.test event to this endpoint only, now, and reports what happened. */
export async function testWebhookEndpoint(parentBusinessId: string, endpointId: string, actorUserId: string, meta: RequestMeta): Promise<WebhookTestResult & { eventId: string }> {
  const endpoint = await loadOwned(parentBusinessId, endpointId);
  if (endpoint.status !== "ACTIVE") throw new AppError(409, "ENDPOINT_DISABLED", "Enable the endpoint before testing it");
  const recorded = await recordEvent({
    businessId: endpoint.businessId,
    type: "webhook.test",
    dedupeKey: `webhook.test:${endpoint.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
    object: { object: "webhook_test", endpointId: endpoint.id, message: "Test event from SuiTrade Africa. No action is needed." },
    simulated: true,
    onlyEndpointId: endpoint.id,
  });
  if (!recorded || recorded.deliveryIds.length !== 1) throw new AppError(500, "TEST_FAILED", "The test event could not be recorded");
  const outcome = await attemptDelivery(recorded.deliveryIds[0]!, { force: true });
  await audit("webhook_endpoint.test", parentBusinessId, endpoint.id, actorUserId, meta, { delivered: outcome?.result.ok ?? false, responseStatus: outcome?.result.status ?? null });
  return {
    eventId: recorded.eventId,
    delivered: outcome?.result.ok ?? false,
    responseStatus: outcome?.result.status ?? null,
    error: outcome?.result.error ?? "The delivery could not be attempted",
    durationMs: outcome?.result.durationMs ?? 0,
  };
}

type DeliveryRow = Prisma.WebhookDeliveryGetPayload<{
  include: { event: { select: { eventType: true; simulated: true } }; endpoint: { select: { url: true } } };
}>;

function toDeliveryRecord(row: DeliveryRow): WebhookDeliveryRecord {
  return {
    id: row.id,
    eventId: row.eventId,
    eventType: row.event.eventType,
    simulated: row.event.simulated,
    endpointId: row.endpointId,
    endpointUrl: row.endpoint.url,
    deliveryStatus: row.deliveryStatus as WebhookDeliveryRecord["deliveryStatus"],
    attemptCount: row.attemptCount,
    responseStatus: row.responseStatus,
    responseBodySummary: row.responseBodySummary,
    lastError: row.lastError,
    nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const deliveryInclude = { event: { select: { eventType: true, simulated: true } }, endpoint: { select: { url: true } } } as const;

export async function listWebhookDeliveries(parentBusinessId: string, query: WebhookDeliveryQuery) {
  const where: Prisma.WebhookDeliveryWhereInput = {
    endpoint: { businessId: { in: await ownedBusinessIds(parentBusinessId) } },
    ...(query.status ? { deliveryStatus: query.status } : {}),
    ...(query.endpointId ? { endpointId: query.endpointId } : {}),
  };
  const [total, rows] = await prisma.$transaction([
    prisma.webhookDelivery.count({ where }),
    prisma.webhookDelivery.findMany({
      where,
      include: deliveryInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);
  return { deliveries: rows.map(toDeliveryRecord), page: query.page, limit: query.limit, total };
}

/** Event payload for the delivery history panel. It is the merchant's own event. */
export async function getWebhookDelivery(parentBusinessId: string, deliveryId: string) {
  const row = await prisma.webhookDelivery.findFirst({
    where: { id: deliveryId, endpoint: { businessId: { in: await ownedBusinessIds(parentBusinessId) } } },
    include: { ...deliveryInclude, event: { select: { eventType: true, simulated: true, payload: true } } },
  });
  if (!row) throw new AppError(404, "NOT_FOUND", "Delivery not found");
  return { delivery: toDeliveryRecord(row), payload: row.event.payload };
}

/** Manual retry of a FAILED or EXHAUSTED delivery: one attempt now. */
export async function retryWebhookDelivery(parentBusinessId: string, deliveryId: string, actorUserId: string, meta: RequestMeta) {
  const row = await prisma.webhookDelivery.findFirst({
    where: { id: deliveryId, endpoint: { businessId: { in: await ownedBusinessIds(parentBusinessId) } } },
  });
  if (!row) throw new AppError(404, "NOT_FOUND", "Delivery not found");
  if (row.deliveryStatus !== "FAILED" && row.deliveryStatus !== "EXHAUSTED") {
    throw new AppError(409, "DELIVERY_NOT_RETRYABLE", "Only failed or exhausted deliveries can be retried");
  }
  const reopened = await prisma.webhookDelivery.updateMany({
    where: { id: row.id, deliveryStatus: { in: ["FAILED", "EXHAUSTED"] } },
    data: { deliveryStatus: "PENDING", nextRetryAt: new Date() },
  });
  if (reopened.count === 0) throw new AppError(409, "DELIVERY_NOT_RETRYABLE", "The delivery changed. Refresh and try again.");
  await attemptDelivery(row.id, { force: true });
  await audit("webhook_delivery.retry", parentBusinessId, row.endpointId, actorUserId, meta, { deliveryId: row.id });
  const updated = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id }, include: deliveryInclude });
  return toDeliveryRecord(updated);
}
