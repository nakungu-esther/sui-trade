import type { NextFunction, Request, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { ApiKeyPermission } from "@suitrade/shared";
import { env } from "../../config/env";
import { apiKeyMatches, parseApiKey } from "../../lib/api-keys";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";

/**
 * Authentication for /api/v1. Only the Authorization header is read: session cookies are never
 * accepted here, so a browser session cannot be used to call the public API and CSRF does not apply.
 */

const LAST_USED_RESOLUTION_MS = 60_000;

function bearer(req: Request): string | null {
  const header = req.header("authorization");
  if (!header || !header.toLowerCase().startsWith("bearer ")) return null;
  return header.slice(7).trim() || null;
}

export async function authenticateApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const raw = bearer(req);
    if (!raw) throw new AppError(401, "API_KEY_MISSING", "Send your API key as: Authorization: Bearer sk_test_…");
    const parsed = parseApiKey(raw);
    if (!parsed) throw new AppError(401, "API_KEY_INVALID", "The API key is not valid");
    res.locals.keyPrefix = parsed.prefix;
    res.locals.keyEnvironment = parsed.environment;

    const key = await prisma.apiKey.findUnique({ where: { keyPrefix: parsed.prefix } });
    if (!key || !apiKeyMatches(raw, key.hashedSecret)) throw new AppError(401, "API_KEY_INVALID", "The API key is not valid");
    if (key.revokedAt) throw new AppError(401, "API_KEY_REVOKED", "This API key has been revoked");
    if (key.expiresAt && key.expiresAt <= new Date()) throw new AppError(401, "API_KEY_EXPIRED", "This API key has expired");
    res.locals.apiKeyId = key.id;
    res.locals.businessId = key.businessId;
    if (key.environment === "LIVE" && !env.merchantApi.liveKeysEnabled) {
      throw new AppError(403, "LIVE_KEYS_DISABLED", "Live API keys are not enabled. Use a sandbox (sk_test_) key.");
    }

    req.apiKey = {
      id: key.id,
      businessId: key.businessId,
      prefix: key.keyPrefix,
      environment: key.environment as "TEST" | "LIVE",
      permissions: key.permissions,
    };
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      track(prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }));
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function requireApiPermission(permission: ApiKeyPermission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.apiKey) {
      next(new AppError(401, "API_KEY_MISSING", "Authentication required"));
      return;
    }
    if (!req.apiKey.permissions.includes(permission)) {
      next(new AppError(403, "INSUFFICIENT_PERMISSION", `This API key does not have the ${permission} permission`, { required: permission }));
      return;
    }
    next();
  };
}

function rateLimitedResponse(req: Request, res: Response, scope: "key" | "business" | "ip") {
  res.locals.rateLimited = true;
  res.status(429).json({
    success: false,
    error: {
      code: "RATE_LIMITED",
      message: scope === "business" ? "Too many requests for this business. Try again shortly." : "Too many requests. Try again shortly.",
      details: { scope },
      requestId: req.requestId,
    },
  });
}

/** Before authentication: slows down key guessing from one address. */
export const apiIpLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => Math.max(env.merchantApi.businessRateLimitPerMinute, 300),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `v1-ip:${ipKeyGenerator(req.ip ?? "unknown")}`,
  handler: (req, res) => rateLimitedResponse(req, res, "ip"),
});

/** Per API key. */
export const apiKeyLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => env.merchantApi.keyRateLimitPerMinute,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `v1-key:${req.apiKey?.id ?? "none"}`,
  handler: (req, res) => rateLimitedResponse(req, res, "key"),
});

/** Per business, across all of its keys, so creating more keys does not raise the budget. */
export const apiBusinessLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => env.merchantApi.businessRateLimitPerMinute,
  standardHeaders: false,
  legacyHeaders: false,
  keyGenerator: (req) => `v1-business:${req.apiKey?.businessId ?? "none"}`,
  handler: (req, res) => rateLimitedResponse(req, res, "business"),
});

const pendingWrites = new Set<Promise<unknown>>();

function track(promise: Promise<unknown>): void {
  const wrapped: Promise<unknown> = promise
    .catch((error: unknown) => logger.warn({ err: error }, "API usage record failed"))
    .finally(() => pendingWrites.delete(wrapped));
  pendingWrites.add(wrapped);
}

export async function drainApiUsageWrites(): Promise<void> {
  while (pendingWrites.size > 0) await Promise.all([...pendingWrites]);
}

/**
 * Usage record for every /api/v1 request: route template (never the concrete path, query or body),
 * status, error code, duration, and the key's public prefix. Never the key or any payload.
 */
export function recordApiUsage(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
    if (typeof code === "string") res.locals.errorCode = code.slice(0, 64);
    return originalJson(body);
  }) as Response["json"];
  res.on("finish", () => {
    const routePath = (req.route as { path?: string } | undefined)?.path;
    const route = routePath ? `${req.baseUrl}${routePath}` : "(unmatched)";
    track(
      prisma.apiRequestLog.create({
        data: {
          apiKeyId: (res.locals.apiKeyId as string | undefined) ?? null,
          businessId: (res.locals.businessId as string | undefined) ?? null,
          keyPrefix: (res.locals.keyPrefix as string | undefined) ?? null,
          environment: (res.locals.keyEnvironment as string | undefined) ?? null,
          method: req.method.slice(0, 10),
          route: route.slice(0, 200),
          statusCode: res.statusCode,
          errorCode: (res.locals.errorCode as string | undefined) ?? null,
          durationMs: Number((process.hrtime.bigint() - started) / BigInt(1_000_000)),
          rateLimited: res.locals.rateLimited === true,
        },
      }),
    );
  });
  next();
}
