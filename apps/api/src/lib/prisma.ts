import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client";
import { env } from "../config/env";
import { currentRequest } from "./request-store";

const adapter = new PrismaPg({ connectionString: env.databaseUrl });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuditData = {
  requestId?: string | null;
  userAgent?: string | null;
  businessId?: string | null;
  entityType?: string;
  entityId?: string | null;
  metadata?: unknown;
};

/**
 * Fills request id, user agent and business id on every audit row, so each of the many call sites
 * does not have to. Values a caller sets explicitly win.
 */
export function withAuditContext<T extends AuditData>(data: T): T {
  const request = currentRequest();
  const metadata = data.metadata;
  const metadataBusiness =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).businessId
      : undefined;
  const entityBusiness = data.entityType === "business" ? data.entityId : undefined;
  const candidate = typeof metadataBusiness === "string" ? metadataBusiness : entityBusiness;
  return {
    ...data,
    requestId: data.requestId ?? request?.requestId ?? null,
    userAgent: data.userAgent ?? request?.userAgent ?? null,
    businessId: data.businessId ?? (typeof candidate === "string" && UUID.test(candidate) ? candidate : null),
  };
}

export const prisma = new PrismaClient({ adapter }).$extends({
  query: {
    auditLog: {
      create({ args, query }) {
        return query({ ...args, data: withAuditContext(args.data) });
      },
      createMany({ args, query }) {
        const data = Array.isArray(args.data) ? args.data.map(withAuditContext) : withAuditContext(args.data);
        return query({ ...args, data });
      },
    },
  },
});

/** The client passed to `prisma.$transaction(async (tx) => …)`. */
export type TransactionClient = Parameters<Extract<Parameters<typeof prisma.$transaction>[0], (...args: never[]) => unknown>>[0];
export type Db = TransactionClient | typeof prisma;
