import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { AppError, isUniqueViolation } from "../lib/errors";
import { logger } from "../lib/logger";
import { prisma } from "../lib/prisma";

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const IN_PROGRESS = 0;
const RESERVATION_MS = 60_000;
const RESPONSE_TTL_MS = 24 * 60 * 60 * 1000;

export function hashIdempotentRequest(method: string, path: string, body: unknown): string {
  return createHash("sha256")
    .update(`${method.toUpperCase()} ${path}\n${stableJson(body ?? null)}`)
    .digest("base64url");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function requestPath(req: Request): string {
  return req.originalUrl.split("?")[0] ?? req.path;
}

export function idempotencyMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!["POST", "PUT", "PATCH"].includes(req.method)) {
    next();
    return;
  }
  const key = req.header("idempotency-key");
  if (!key) {
    next();
    return;
  }
  handleIdempotency(req, res, next, key).catch(next);
}

async function handleIdempotency(req: Request, res: Response, next: NextFunction, key: string): Promise<void> {
  if (!KEY_PATTERN.test(key)) {
    throw new AppError(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key must be 8 to 128 letters, numbers, underscores, or hyphens");
  }
  // Merchant API keys share one scope per business, so a retry with a rotated key still replays.
  const actorKey = req.apiKey ? `business:${req.apiKey.businessId}` : req.user ? `user:${req.user.id}` : null;
  if (!actorKey) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  }

  const method = req.method;
  const path = requestPath(req);
  const requestHash = hashIdempotentRequest(method, path, req.body);
  const where = { actorKey_key_method_path: { actorKey, key, method, path } };

  const existing = await prisma.idempotencyKey.findUnique({ where });
  if (existing && existing.expiresAt.getTime() > Date.now()) {
    if (existing.requestHash !== requestHash) {
      throw new AppError(409, "IDEMPOTENCY_CONFLICT", "This idempotency key was already used for a different request");
    }
    if (existing.statusCode === IN_PROGRESS) {
      throw new AppError(409, "IDEMPOTENCY_IN_PROGRESS", "A request with this idempotency key is already being processed");
    }
    res.setHeader("Idempotency-Replayed", "true");
    res.status(existing.statusCode).json(existing.responseBody);
    return;
  }

  const reservation = {
    requestHash,
    statusCode: IN_PROGRESS,
    responseBody: { pending: true },
    expiresAt: new Date(Date.now() + RESERVATION_MS),
  };

  if (existing) {
    await prisma.idempotencyKey.update({ where: { id: existing.id }, data: reservation });
  } else {
    try {
      await prisma.idempotencyKey.create({
        data: { actorKey, key, method, path, ...reservation },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const winner = await prisma.idempotencyKey.findUnique({ where });
      if (winner && winner.statusCode !== IN_PROGRESS && winner.requestHash === requestHash) {
        res.setHeader("Idempotency-Replayed", "true");
        res.status(winner.statusCode).json(winner.responseBody);
        return;
      }
      throw new AppError(409, "IDEMPOTENCY_IN_PROGRESS", "A request with this idempotency key is already being processed");
    }
  }

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const statusCode = res.statusCode || 200;
    void persist(actorKey, key, method, path, requestHash, statusCode, body)
      .then(() => {
        originalJson(body);
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, "Failed to store idempotent response");
        if (!res.headersSent) {
          res.status(500);
          originalJson({
            success: false,
            error: { code: "INTERNAL_ERROR", message: "Something went wrong" },
          });
        }
      });
    return res;
  }) as Response["json"];
  next();
}

async function persist(
  actorKey: string,
  key: string,
  method: string,
  path: string,
  requestHash: string,
  statusCode: number,
  body: unknown,
): Promise<void> {
  if (statusCode >= 500) {
    await prisma.idempotencyKey.deleteMany({ where: { actorKey, key, method, path, statusCode: IN_PROGRESS } });
    return;
  }
  await prisma.idempotencyKey.updateMany({
    where: { actorKey, key, method, path },
    data: {
      requestHash,
      statusCode,
      responseBody: body as object,
      expiresAt: new Date(Date.now() + RESPONSE_TTL_MS),
    },
  });
}
