import type { AdminApiMonitoring, ApiUsageSummary } from "@suitrade/types";
import { prisma } from "../../lib/prisma";
import { developerBusinessIds } from "./sandbox.service";

/**
 * API usage. A merchant sees only its own business and sandbox; the platform view is for platform
 * administrators. Neither shows request bodies, keys or webhook payloads: the records do not hold them.
 */

function since(hours: number): Date {
  return new Date(Date.now() - hours * 3_600_000);
}

export async function merchantApiUsage(parentBusinessId: string, hours: number): Promise<ApiUsageSummary> {
  const ids = await developerBusinessIds(parentBusinessId);
  const where = { businessId: { in: [ids.live, ...(ids.test ? [ids.test] : [])] }, createdAt: { gte: since(hours) } };
  const [requests, errors, rateLimited, byRoute, byRouteErrors, byKey, byKeyLimited, recent] = await Promise.all([
    prisma.apiRequestLog.count({ where }),
    prisma.apiRequestLog.count({ where: { ...where, statusCode: { gte: 400 } } }),
    prisma.apiRequestLog.count({ where: { ...where, rateLimited: true } }),
    prisma.apiRequestLog.groupBy({ by: ["method", "route"], where, _count: { _all: true } }),
    prisma.apiRequestLog.groupBy({ by: ["method", "route"], where: { ...where, statusCode: { gte: 400 } }, _count: { _all: true } }),
    prisma.apiRequestLog.groupBy({ by: ["keyPrefix", "environment"], where, _count: { _all: true } }),
    prisma.apiRequestLog.groupBy({ by: ["keyPrefix"], where: { ...where, rateLimited: true }, _count: { _all: true } }),
    prisma.apiRequestLog.findMany({ where, orderBy: { createdAt: "desc" }, take: 25 }),
  ]);
  const errorCount = new Map(byRouteErrors.map((row) => [`${row.method} ${row.route}`, row._count._all]));
  const limitedCount = new Map(byKeyLimited.map((row) => [row.keyPrefix, row._count._all]));
  return {
    since: since(hours).toISOString(),
    requests,
    errors,
    rateLimited,
    byRoute: byRoute
      .map((row) => ({ method: row.method, route: row.route, requests: row._count._all, errors: errorCount.get(`${row.method} ${row.route}`) ?? 0 }))
      .sort((a, b) => b.requests - a.requests),
    byKey: byKey
      .filter((row) => row.keyPrefix)
      .map((row) => ({ keyPrefix: row.keyPrefix!, environment: row.environment ?? "TEST", requests: row._count._all, rateLimited: limitedCount.get(row.keyPrefix) ?? 0 }))
      .sort((a, b) => b.requests - a.requests),
    recent: recent.map((row) => ({
      method: row.method,
      route: row.route,
      statusCode: row.statusCode,
      errorCode: row.errorCode,
      durationMs: row.durationMs,
      keyPrefix: row.keyPrefix,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/** Thresholds for the "suspicious activity" list. Signals for a person to look at, not verdicts. */
const SUSPICIOUS_REVOKED_USE = 5;
const SUSPICIOUS_INVALID_KEYS = 20;

export async function adminApiMonitoring(hours: number): Promise<AdminApiMonitoring> {
  const from = since(hours);
  const window = { createdAt: { gte: from } };
  const [requests, errors, rateLimited, rejectedAuth, keysCreated, keysRevoked, activeKeys, deliveries, endpoints, byBusiness, byBusinessLimited, byBusinessErrors, revokedUse, liveAttempts, invalidKeys] =
    await Promise.all([
      prisma.apiRequestLog.count({ where: window }),
      prisma.apiRequestLog.count({ where: { ...window, statusCode: { gte: 400 } } }),
      prisma.apiRequestLog.count({ where: { ...window, rateLimited: true } }),
      prisma.apiRequestLog.count({ where: { ...window, statusCode: 401 } }),
      prisma.apiKey.count({ where: window }),
      prisma.apiKey.count({ where: { revokedAt: { gte: from } } }),
      prisma.apiKey.groupBy({ by: ["environment"], where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, _count: { _all: true } }),
      prisma.webhookDelivery.groupBy({ by: ["deliveryStatus"], _count: { _all: true } }),
      prisma.webhookEndpoint.findMany({
        where: { OR: [{ consecutiveFailures: { gt: 0 } }, { status: "DISABLED" }] },
        include: { business: { select: { businessName: true, isSandbox: true } } },
        orderBy: { consecutiveFailures: "desc" },
        take: 50,
      }),
      prisma.apiRequestLog.groupBy({ by: ["businessId"], where: { ...window, businessId: { not: null } }, _count: { _all: true }, orderBy: { _count: { businessId: "desc" } }, take: 20 }),
      prisma.apiRequestLog.groupBy({ by: ["businessId"], where: { ...window, businessId: { not: null }, rateLimited: true }, _count: { _all: true } }),
      prisma.apiRequestLog.groupBy({ by: ["businessId"], where: { ...window, businessId: { not: null }, statusCode: { gte: 400 } }, _count: { _all: true } }),
      prisma.apiRequestLog.groupBy({ by: ["keyPrefix", "businessId"], where: { ...window, errorCode: { in: ["API_KEY_REVOKED", "API_KEY_EXPIRED"] } }, _count: { _all: true } }),
      prisma.apiRequestLog.groupBy({ by: ["keyPrefix", "businessId"], where: { ...window, errorCode: "LIVE_KEYS_DISABLED" }, _count: { _all: true } }),
      prisma.apiRequestLog.count({ where: { ...window, errorCode: { in: ["API_KEY_INVALID", "API_KEY_MISSING"] } } }),
    ]);

  const businessIds = new Set<string>();
  for (const row of [...byBusiness, ...revokedUse, ...liveAttempts]) if (row.businessId) businessIds.add(row.businessId);
  const names = new Map(
    (await prisma.business.findMany({ where: { id: { in: [...businessIds] } }, select: { id: true, businessName: true } })).map((row) => [row.id, row.businessName]),
  );
  const limited = new Map(byBusinessLimited.map((row) => [row.businessId, row._count._all]));
  const failed = new Map(byBusinessErrors.map((row) => [row.businessId, row._count._all]));

  const suspicious: AdminApiMonitoring["suspicious"] = [];
  for (const row of revokedUse) {
    if (row._count._all >= SUSPICIOUS_REVOKED_USE) {
      suspicious.push({ kind: "revoked_key_in_use", detail: "Requests keep arriving with a revoked or expired key", businessName: names.get(row.businessId ?? "") ?? null, keyPrefix: row.keyPrefix, count: row._count._all });
    }
  }
  for (const row of liveAttempts) {
    suspicious.push({ kind: "live_key_attempt", detail: "A LIVE key was used; live keys are disabled", businessName: names.get(row.businessId ?? "") ?? null, keyPrefix: row.keyPrefix, count: row._count._all });
  }
  if (invalidKeys >= SUSPICIOUS_INVALID_KEYS) {
    suspicious.push({ kind: "invalid_keys", detail: "Many requests with missing or unknown keys (possible key guessing)", businessName: null, keyPrefix: null, count: invalidKeys });
  }
  for (const [businessId, count] of limited) {
    if (businessId) suspicious.push({ kind: "rate_limited", detail: "Requests were rate limited", businessName: names.get(businessId) ?? null, keyPrefix: null, count });
  }

  const deliveryCounts = Object.fromEntries(deliveries.map((row) => [row.deliveryStatus, row._count._all]));
  const keyCounts = Object.fromEntries(activeKeys.map((row) => [row.environment, row._count._all]));
  return {
    since: from.toISOString(),
    requests,
    errors,
    rateLimited,
    rejectedAuth,
    keysCreated,
    keysRevoked,
    activeKeys: { TEST: keyCounts.TEST ?? 0, LIVE: keyCounts.LIVE ?? 0 },
    deliveries: deliveryCounts,
    retryQueue: (deliveryCounts.FAILED ?? 0) + (deliveryCounts.PENDING ?? 0),
    exhausted: deliveryCounts.EXHAUSTED ?? 0,
    endpoints: endpoints.map((endpoint) => {
      let host = "invalid";
      try {
        host = new URL(endpoint.url).host;
      } catch {
        // stored URLs are validated; keep "invalid" if one is not
      }
      return {
        id: endpoint.id,
        businessName: endpoint.business.businessName,
        environment: endpoint.business.isSandbox ? "TEST" : "LIVE",
        host,
        status: endpoint.status,
        consecutiveFailures: endpoint.consecutiveFailures,
        lastFailureAt: endpoint.lastFailureAt?.toISOString() ?? null,
        lastSuccessAt: endpoint.lastSuccessAt?.toISOString() ?? null,
      };
    }),
    topBusinesses: byBusiness.map((row) => ({
      businessId: row.businessId!,
      businessName: names.get(row.businessId!) ?? "Unknown",
      requests: row._count._all,
      rateLimited: limited.get(row.businessId) ?? 0,
      errors: failed.get(row.businessId) ?? 0,
    })),
    suspicious,
  };
}
