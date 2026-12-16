import type { CreateApiKeyInput } from "@suitrade/validation";
import type { ApiKeyRecord, CreatedApiKey } from "@suitrade/types";
import type { Prisma } from "../../../generated/prisma/client";
import { env } from "../../config/env";
import { generateApiKey } from "../../lib/api-keys";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma, type TransactionClient } from "../../lib/prisma";
import { developerBusinessIds, environmentBusinessId } from "./sandbox.service";

/**
 * API key management for business members with developer:manage. The full key is returned once,
 * by create and rotate, and is never stored or logged: only its public prefix and a SHA-256 hash.
 * Every create, revoke and rotate is written to the audit log with the prefix, never the secret.
 */

const MAX_ACTIVE_KEYS_PER_ENVIRONMENT = 20;

type KeyRow = Prisma.ApiKeyGetPayload<{ include: { createdBy: { select: { fullName: true } } } }>;

function status(key: { revokedAt: Date | null; expiresAt: Date | null }, now = new Date()): ApiKeyRecord["status"] {
  if (key.revokedAt) return "REVOKED";
  if (key.expiresAt && key.expiresAt <= now) return "EXPIRED";
  return "ACTIVE";
}

export function toApiKeyRecord(key: KeyRow): ApiKeyRecord {
  const keyStatus = status(key);
  return {
    id: key.id,
    businessId: key.businessId,
    name: key.name,
    keyPrefix: key.keyPrefix,
    environment: key.environment as "TEST" | "LIVE",
    permissions: key.permissions,
    status: keyStatus,
    usable: keyStatus === "ACTIVE" && (key.environment === "TEST" || env.merchantApi.liveKeysEnabled),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    revokeReason: key.revokeReason,
    rotatedFromId: key.rotatedFromId,
    createdBy: key.createdBy?.fullName ?? null,
    createdAt: key.createdAt.toISOString(),
  };
}

const include = { createdBy: { select: { fullName: true } } } as const;

async function audit(
  tx: TransactionClient,
  action: string,
  parentBusinessId: string,
  key: { id: string; keyPrefix: string; environment: string },
  actorUserId: string,
  meta: RequestMeta,
  extra: Record<string, unknown> = {},
) {
  await tx.auditLog.create({
    data: {
      actorUserId,
      action,
      entityType: "api_key",
      entityId: key.id,
      businessId: parentBusinessId,
      metadata: { keyPrefix: key.keyPrefix, environment: key.environment, ...extra } as object,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    },
  });
}

async function assertCapacity(businessId: string, environment: string) {
  const active = await prisma.apiKey.count({
    where: { businessId, environment, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
  });
  if (active >= MAX_ACTIVE_KEYS_PER_ENVIRONMENT) {
    throw new AppError(409, "TOO_MANY_KEYS", `A business can have at most ${MAX_ACTIVE_KEYS_PER_ENVIRONMENT} active keys per environment. Revoke one first.`);
  }
}

export async function createApiKey(parentBusinessId: string, input: CreateApiKeyInput, actorUserId: string, meta: RequestMeta): Promise<CreatedApiKey> {
  const businessId = (await environmentBusinessId(parentBusinessId, input.environment, { userId: actorUserId, meta }))!;
  await assertCapacity(businessId, input.environment);
  const generated = generateApiKey(input.environment);
  const key = await prisma.$transaction(async (tx) => {
    const created = await tx.apiKey.create({
      data: {
        businessId,
        name: input.name,
        keyPrefix: generated.prefix,
        hashedSecret: generated.hash,
        environment: input.environment,
        permissions: input.permissions,
        expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
        createdByUserId: actorUserId,
      },
      include,
    });
    await audit(tx, "api_key.create", parentBusinessId, created, actorUserId, meta, { permissions: input.permissions, expiresAt: created.expiresAt?.toISOString() ?? null });
    return created;
  });
  return { apiKey: toApiKeyRecord(key), secret: generated.fullKey };
}

export async function listApiKeys(parentBusinessId: string): Promise<ApiKeyRecord[]> {
  const ids = await developerBusinessIds(parentBusinessId);
  const keys = await prisma.apiKey.findMany({
    where: { businessId: { in: [ids.live, ...(ids.test ? [ids.test] : [])] } },
    include,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
  });
  return keys.map(toApiKeyRecord);
}

async function loadOwnedKey(parentBusinessId: string, keyId: string) {
  const ids = await developerBusinessIds(parentBusinessId);
  const key = await prisma.apiKey.findFirst({
    where: { id: keyId, businessId: { in: [ids.live, ...(ids.test ? [ids.test] : [])] } },
    include,
  });
  if (!key) throw new AppError(404, "NOT_FOUND", "API key not found");
  return key;
}

export async function revokeApiKey(parentBusinessId: string, keyId: string, reason: string, actorUserId: string, meta: RequestMeta): Promise<ApiKeyRecord> {
  const key = await loadOwnedKey(parentBusinessId, keyId);
  if (key.revokedAt) throw new AppError(409, "API_KEY_ALREADY_REVOKED", "This key is already revoked");
  const revoked = await prisma.$transaction(async (tx) => {
    const updated = await tx.apiKey.update({
      where: { id: key.id },
      data: { revokedAt: new Date(), revokeReason: reason, revokedByUserId: actorUserId },
      include,
    });
    await audit(tx, "api_key.revoke", parentBusinessId, key, actorUserId, meta, { reason });
    return updated;
  });
  return toApiKeyRecord(revoked);
}

/**
 * Issues a new key with the same name, environment, permissions and expiry, and retires the old one:
 * revoked now, or (with an overlap) expiring after the given minutes so callers can switch over.
 */
export async function rotateApiKey(
  parentBusinessId: string,
  keyId: string,
  overlapMinutes: number,
  actorUserId: string,
  meta: RequestMeta,
): Promise<CreatedApiKey & { previous: ApiKeyRecord }> {
  const old = await loadOwnedKey(parentBusinessId, keyId);
  if (status(old) !== "ACTIVE") throw new AppError(409, "API_KEY_NOT_ACTIVE", "Only an active key can be rotated");
  const generated = generateApiKey(old.environment as "TEST" | "LIVE");
  const now = new Date();
  const overlapEnd = new Date(now.getTime() + overlapMinutes * 60_000);
  const result = await prisma.$transaction(async (tx) => {
    const created = await tx.apiKey.create({
      data: {
        businessId: old.businessId,
        name: old.name,
        keyPrefix: generated.prefix,
        hashedSecret: generated.hash,
        environment: old.environment,
        permissions: old.permissions,
        expiresAt: old.expiresAt,
        rotatedFromId: old.id,
        createdByUserId: actorUserId,
      },
      include,
    });
    const previous = await tx.apiKey.update({
      where: { id: old.id },
      data:
        overlapMinutes === 0
          ? { revokedAt: now, revokeReason: "Rotated", revokedByUserId: actorUserId }
          : { expiresAt: old.expiresAt && old.expiresAt < overlapEnd ? old.expiresAt : overlapEnd },
      include,
    });
    await audit(tx, "api_key.rotate", parentBusinessId, old, actorUserId, meta, { newKeyId: created.id, newKeyPrefix: created.keyPrefix, overlapMinutes });
    return { created, previous };
  });
  return { apiKey: toApiKeyRecord(result.created), secret: generated.fullKey, previous: toApiKeyRecord(result.previous) };
}
