import {
  apiUsageQuerySchema,
  createApiKeySchema,
  createWebhookEndpointSchema,
  revokeApiKeySchema,
  rotateApiKeySchema,
  sandboxSimulationSchema,
  updateWebhookEndpointSchema,
  webhookDeliveryQuerySchema,
} from "@suitrade/validation";
import { Router, type Request } from "express";
import type { ZodType } from "zod";
import { z } from "zod";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { asyncHandler, firstQuery, parseBody, requestMeta } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { prisma } from "../../lib/prisma";
import { authenticate } from "../../middleware/authenticate";
import { requireBusinessPermission, requirePlatformRole } from "../../middleware/authorize";
import { csrfMiddleware } from "../../middleware/csrf";
import { createApiKey, listApiKeys, revokeApiKey, rotateApiKey } from "./api-key.service";
import { adminApiMonitoring, merchantApiUsage } from "./monitoring.service";
import { ensureSandbox, findSandbox, simulateSandboxEvent } from "./sandbox.service";
import {
  createWebhookEndpoint,
  getWebhookDelivery,
  listWebhookDeliveries,
  listWebhookEndpoints,
  retryWebhookDelivery,
  rotateWebhookSecret,
  testWebhookEndpoint,
  updateWebhookEndpoint,
} from "./webhook-endpoint.service";

/**
 * Developer portal API for the dashboard: session authentication, CSRF on changes, and the
 * developer:manage permission (owners and administrators). API keys cannot call these routes.
 */

export const developerRouter = Router();
const limiter = sensitiveActionLimiter();
const manage = requireBusinessPermission("developer:manage");

developerRouter.use(authenticate);
developerRouter.use((_req, res, next) => {
  // Responses can carry a secret that is shown once.
  res.setHeader("Cache-Control", "no-store");
  next();
});

const uuid = z.uuid();
function param(req: Request, name: string): string {
  const raw = req.params[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !uuid.safeParse(value).success) throw new AppError(404, "NOT_FOUND", "Not found");
  return value;
}

function query<T>(schema: ZodType<T>, req: Request): T {
  const flat: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    const first = firstQuery(value);
    if (first !== undefined && first !== "") flat[key] = first;
  }
  return parseBody(schema, flat);
}

const base = "/businesses/:businessId";

developerRouter.get(
  `${base}/overview`,
  manage,
  asyncHandler(async (req, res) => {
    const businessId = req.businessId!;
    const sandbox = await findSandbox(businessId);
    const ids = [businessId, ...(sandbox ? [sandbox.id] : [])];
    const [activeKeys, endpoints, failing] = await Promise.all([
      prisma.apiKey.count({ where: { businessId: { in: ids }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }),
      prisma.webhookEndpoint.count({ where: { businessId: { in: ids } } }),
      prisma.webhookDelivery.count({ where: { endpoint: { businessId: { in: ids } }, deliveryStatus: { in: ["FAILED", "EXHAUSTED"] } } }),
    ]);
    res.json({
      success: true,
      data: {
        apiBaseUrl: `${env.apiUrl}/api/v1`,
        liveKeysEnabled: env.merchantApi.liveKeysEnabled,
        sandbox: sandbox ? { id: sandbox.id, name: sandbox.businessName, createdAt: sandbox.createdAt.toISOString() } : null,
        activeKeys,
        endpoints,
        failingDeliveries: failing,
        rateLimits: { perKeyPerMinute: env.merchantApi.keyRateLimitPerMinute, perBusinessPerMinute: env.merchantApi.businessRateLimitPerMinute },
      },
    });
  }),
);

developerRouter.post(
  `${base}/sandbox`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const sandbox = await ensureSandbox(req.businessId!, req.user!.id, requestMeta(req));
    res.status(201).json({ success: true, data: { sandbox } });
  }),
);

/** Sandbox invoices, for the simulator. They are simulated data in the sandbox business. */
developerRouter.get(
  `${base}/sandbox/invoices`,
  manage,
  asyncHandler(async (req, res) => {
    const sandbox = await findSandbox(req.businessId!);
    const invoices = sandbox
      ? await prisma.invoice.findMany({
          where: { businessId: sandbox.id },
          orderBy: { createdAt: "desc" },
          take: 50,
          select: { id: true, invoiceNumber: true, status: true, currency: true, createdAt: true },
        })
      : [];
    res.json({
      success: true,
      data: { invoices: invoices.map((invoice) => ({ ...invoice, currency: invoice.currency.trim(), createdAt: invoice.createdAt.toISOString() })) },
    });
  }),
);

developerRouter.post(
  `${base}/sandbox/simulate`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(sandboxSimulationSchema, req.body);
    const result = await simulateSandboxEvent(req.businessId!, input, req.user!.id, requestMeta(req));
    res.status(201).json({ success: true, data: result });
  }),
);

// ---------------------------------------------------------------- API keys

developerRouter.get(
  `${base}/api-keys`,
  manage,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { apiKeys: await listApiKeys(req.businessId!) } });
  }),
);

developerRouter.post(
  `${base}/api-keys`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(createApiKeySchema, req.body);
    const created = await createApiKey(req.businessId!, input, req.user!.id, requestMeta(req));
    res.status(201).json({ success: true, data: created });
  }),
);

developerRouter.post(
  `${base}/api-keys/:keyId/revoke`,
  csrfMiddleware,
  manage,
  asyncHandler(async (req, res) => {
    const input = parseBody(revokeApiKeySchema, req.body);
    const apiKey = await revokeApiKey(req.businessId!, param(req, "keyId"), input.reason, req.user!.id, requestMeta(req));
    res.json({ success: true, data: { apiKey } });
  }),
);

developerRouter.post(
  `${base}/api-keys/:keyId/rotate`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(rotateApiKeySchema, req.body ?? {});
    const rotated = await rotateApiKey(req.businessId!, param(req, "keyId"), input.overlapMinutes, req.user!.id, requestMeta(req));
    res.status(201).json({ success: true, data: rotated });
  }),
);

// ---------------------------------------------------------------- webhooks

developerRouter.get(
  `${base}/webhook-endpoints`,
  manage,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { endpoints: await listWebhookEndpoints(req.businessId!) } });
  }),
);

developerRouter.post(
  `${base}/webhook-endpoints`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const input = parseBody(createWebhookEndpointSchema, req.body);
    const created = await createWebhookEndpoint(req.businessId!, input, req.user!.id, requestMeta(req));
    res.status(201).json({ success: true, data: created });
  }),
);

developerRouter.patch(
  `${base}/webhook-endpoints/:endpointId`,
  csrfMiddleware,
  manage,
  asyncHandler(async (req, res) => {
    const input = parseBody(updateWebhookEndpointSchema, req.body);
    const endpoint = await updateWebhookEndpoint(req.businessId!, param(req, "endpointId"), input, req.user!.id, requestMeta(req));
    res.json({ success: true, data: { endpoint } });
  }),
);

developerRouter.post(
  `${base}/webhook-endpoints/:endpointId/rotate-secret`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const rotated = await rotateWebhookSecret(req.businessId!, param(req, "endpointId"), req.user!.id, requestMeta(req));
    res.json({ success: true, data: rotated });
  }),
);

developerRouter.post(
  `${base}/webhook-endpoints/:endpointId/test`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const result = await testWebhookEndpoint(req.businessId!, param(req, "endpointId"), req.user!.id, requestMeta(req));
    res.json({ success: true, data: result });
  }),
);

developerRouter.get(
  `${base}/webhook-deliveries`,
  manage,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await listWebhookDeliveries(req.businessId!, query(webhookDeliveryQuerySchema, req)) });
  }),
);

developerRouter.get(
  `${base}/webhook-deliveries/:deliveryId`,
  manage,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await getWebhookDelivery(req.businessId!, param(req, "deliveryId")) });
  }),
);

developerRouter.post(
  `${base}/webhook-deliveries/:deliveryId/retry`,
  csrfMiddleware,
  manage,
  limiter,
  asyncHandler(async (req, res) => {
    const delivery = await retryWebhookDelivery(req.businessId!, param(req, "deliveryId"), req.user!.id, requestMeta(req));
    res.json({ success: true, data: { delivery } });
  }),
);

developerRouter.get(
  `${base}/usage`,
  manage,
  asyncHandler(async (req, res) => {
    const { hours } = query(apiUsageQuerySchema, req);
    res.json({ success: true, data: await merchantApiUsage(req.businessId!, hours) });
  }),
);

// ---------------------------------------------------------------- platform monitoring

export const developerAdminRouter = Router();
developerAdminRouter.use(authenticate, requirePlatformRole("PLATFORM_ADMIN"));

developerAdminRouter.get(
  "/monitoring",
  asyncHandler(async (req, res) => {
    const { hours } = query(apiUsageQuerySchema, req);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data: await adminApiMonitoring(hours) });
  }),
);
