import { CURRENCY_CODE_PATTERN, type CurrencyInfo, type CurrencyType } from "@suitrade/shared";
import { AppError } from "./errors";
import type { RequestMeta } from "./http";
import { prisma } from "./prisma";

/**
 * The single place currency facts come from. The `currencies` table is the registry; nothing else
 * in the API keeps a list of codes, symbols or decimal places.
 */

function toInfo(row: { code: string; name: string; symbol: string; decimals: number; type: string; enabled: boolean }): CurrencyInfo {
  return {
    code: row.code,
    name: row.name,
    symbol: row.symbol,
    decimals: row.decimals,
    type: row.type === "DIGITAL" ? "DIGITAL" : "FIAT",
    enabled: row.enabled,
  };
}

export async function listCurrencies(options: { includeDisabled?: boolean; type?: CurrencyType } = {}): Promise<CurrencyInfo[]> {
  const rows = await prisma.currency.findMany({
    where: { ...(options.includeDisabled ? {} : { enabled: true }), ...(options.type ? { type: options.type } : {}) },
    orderBy: [{ type: "desc" }, { code: "asc" }],
  });
  return rows.map(toInfo);
}

/** Validates a code against the registry. Unknown, disabled or wrong-type codes are rejected. */
export async function requireCurrency(code: string, options: { type?: CurrencyType; allowDisabled?: boolean } = {}): Promise<CurrencyInfo> {
  const normalized = code.trim().toUpperCase();
  const row = CURRENCY_CODE_PATTERN.test(normalized) ? await prisma.currency.findUnique({ where: { code: normalized } }) : null;
  if (!row || (!row.enabled && !options.allowDisabled)) {
    throw new AppError(422, "UNSUPPORTED_CURRENCY", `${normalized || "That currency"} is not a supported currency`);
  }
  if (options.type && row.type !== options.type) {
    throw new AppError(422, "UNSUPPORTED_CURRENCY", `${normalized} cannot be used here`);
  }
  return toInfo(row);
}

/** Enabling or disabling never changes existing invoices, quotes or rates, which keep their currency. */
export async function setCurrencyEnabled(code: string, enabled: boolean, reason: string, actorUserId: string, meta: RequestMeta) {
  const current = await requireCurrency(code, { allowDisabled: true });
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.currency.update({ where: { code: current.code }, data: { enabled, updatedByUserId: actorUserId } });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: enabled ? "currency.enabled" : "currency.disabled",
        entityType: "currency",
        entityId: null,
        metadata: { code: current.code, previous: current.enabled, reason },
        ipAddress: meta.ipAddress,
      },
    });
    return updated;
  });
  return toInfo(row);
}
