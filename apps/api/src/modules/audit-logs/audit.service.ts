import type { Prisma } from "../../../generated/prisma/client";
import type { AuditLogEntry, AuditLogPage } from "@suitrade/types";
import type { CursorPaginationQuery } from "@suitrade/validation";
import { z } from "zod";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";

const cursorSchema = z.object({
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});

type AuditInput = {
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string | null;
};

export async function recordAudit(input: AuditInput): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      metadata: input.metadata,
      ipAddress: input.ipAddress ?? null,
    },
  });
}

export async function listAuditLogs(query: CursorPaginationQuery): Promise<AuditLogPage> {
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const rows = await prisma.auditLog.findMany({
    where: cursor
      ? {
          OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ],
        }
      : undefined,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const hasMore = rows.length > query.limit;
  const last = page.at(-1);
  return {
    entries: page.map(toEntry),
    nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

function toEntry(row: {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorUserId: string | null;
  businessId: string | null;
  requestId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: unknown;
  createdAt: Date;
}): AuditLogEntry {
  return {
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    actorUserId: row.actorUserId,
    businessId: row.businessId,
    requestId: row.requestId,
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    metadata: sanitizeMetadata(row.metadata),
    createdAt: row.createdAt.toISOString(),
  };
}

function sanitizeMetadata(metadata: unknown): unknown {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return metadata;
  const clone = { ...(metadata as Record<string, unknown>) };
  delete clone.password;
  delete clone.passwordHash;
  delete clone.token;
  delete clone.secret;
  return clone;
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id }), "utf8").toString("base64url");
}

function decodeCursor(value: string): { createdAt: Date; id: string } {
  try {
    const json = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    const parsed = cursorSchema.safeParse(json);
    if (!parsed.success) throw new Error("invalid");
    return { createdAt: new Date(parsed.data.createdAt), id: parsed.data.id };
  } catch {
    throw new AppError(400, "INVALID_CURSOR", "The pagination cursor is invalid");
  }
}
