import { MoneyError, formatRate, parseRate } from "@suitrade/shared";
import type { ExchangeProviderInfo, ExchangeRateEntry } from "@suitrade/types";
import type { ManualExchangeRateInput } from "@suitrade/validation";
import { requireCurrency } from "../../lib/currencies";
import { AppError } from "../../lib/errors";
import { exchangeRateProvider, type ProviderRate } from "../../lib/exchange-rates/provider";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";

/** A rate must stay valid at least this long to be quoted, so a quote never outlives its rate by surprise. */
export const MIN_RATE_REMAINING_MS = 30_000;
const MAX_MANUAL_RATE_DAYS = 7;

type RateRow = Awaited<ReturnType<typeof prisma.exchangeRate.findFirstOrThrow>>;

/** Decimal column -> 18-decimal scaled bigint, via its string form. Never via a JavaScript number. */
export function scaledRate(rate: { toFixed(digits: number): string }): bigint {
  return parseRate(rate.toFixed(18));
}

export function toRateEntry(row: RateRow, now = new Date()): ExchangeRateEntry {
  return {
    id: row.id,
    baseCurrency: row.baseCurrency,
    quoteCurrency: row.quoteCurrency,
    rate: formatRate(scaledRate(row.rate)),
    provider: row.provider,
    simulated: row.simulated,
    sourceReference: row.sourceReference,
    effectiveAt: row.effectiveAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    status: row.status === "REVOKED" ? "REVOKED" : row.expiresAt <= now ? "EXPIRED" : "ACTIVE",
    revocationReason: row.revocationReason,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function providerInfo(): Promise<ExchangeProviderInfo> {
  const provider = exchangeRateProvider();
  if (!provider) {
    return { name: "none", simulated: false, available: false, detail: "No exchange-rate provider is configured. Conversion is unavailable." };
  }
  const status = await provider.getProviderStatus().catch(() => ({ available: false, detail: "The provider could not be reached." }));
  return { name: provider.name, simulated: provider.simulated, ...status };
}

function unavailable(message: string): AppError {
  return new AppError(422, "RATE_UNAVAILABLE", message);
}

/** Validates what a provider returned. Anything doubtful is refused rather than repaired. */
function checkProviderRate(rate: ProviderRate, base: string, quote: string, now: number): bigint {
  if (rate.baseCurrency !== base || rate.quoteCurrency !== quote) throw unavailable("The provider returned a rate for a different pair");
  let scaled: bigint;
  try {
    scaled = parseRate(rate.rate);
  } catch {
    throw unavailable("The provider returned an invalid rate");
  }
  if (Number.isNaN(rate.effectiveAt.getTime()) || Number.isNaN(rate.expiresAt.getTime())) throw unavailable("The provider returned an invalid rate time");
  if (rate.effectiveAt.getTime() > now + 60_000) throw unavailable("The provider's rate is not in effect yet");
  if (rate.expiresAt.getTime() - now < MIN_RATE_REMAINING_MS) throw unavailable(`The ${base}/${quote} rate has expired`);
  return scaled;
}

/**
 * The rate to quote with, recorded with its provider and timestamps. Exactly the configured provider
 * is asked; if it has no valid rate the request fails. An older or other rate is never substituted.
 */
export async function currentRate(baseCurrency: string, quoteCurrency: string): Promise<RateRow> {
  const provider = exchangeRateProvider();
  if (!provider) throw unavailable("Currency conversion is unavailable: no exchange-rate provider is configured");
  let fetched: ProviderRate | null;
  try {
    fetched = await provider.getRate(baseCurrency, quoteCurrency);
  } catch {
    throw unavailable("The exchange-rate provider could not be reached");
  }
  if (!fetched) throw unavailable(`No ${baseCurrency}/${quoteCurrency} rate is available`);
  const now = Date.now();
  const scaled = checkProviderRate(fetched, baseCurrency, quoteCurrency, now);

  if (fetched.recordId) {
    const row = await prisma.exchangeRate.findUnique({ where: { id: fetched.recordId } });
    if (!row || row.status !== "ACTIVE" || row.expiresAt.getTime() - now < MIN_RATE_REMAINING_MS || scaledRate(row.rate) !== scaled) {
      throw unavailable(`No ${baseCurrency}/${quoteCurrency} rate is available`);
    }
    return row;
  }
  // Reuse an identical stored observation that is still valid, so repeated quotes do not duplicate rows.
  const rateText = formatRate(scaled);
  const existing = await prisma.exchangeRate.findFirst({
    where: {
      provider: provider.name,
      baseCurrency,
      quoteCurrency,
      status: "ACTIVE",
      rate: rateText,
      expiresAt: { gt: new Date(now + MIN_RATE_REMAINING_MS) },
    },
    orderBy: { effectiveAt: "desc" },
  });
  if (existing) return existing;
  return prisma.exchangeRate.create({
    data: {
      baseCurrency,
      quoteCurrency,
      rate: rateText,
      provider: provider.name,
      simulated: provider.simulated,
      sourceReference: fetched.sourceReference,
      effectiveAt: fetched.effectiveAt,
      expiresAt: fetched.expiresAt,
    },
  });
}

export async function rateHistory(filter: { base?: string; quote?: string; limit: number }) {
  const rows = await prisma.exchangeRate.findMany({
    where: { ...(filter.base ? { baseCurrency: filter.base } : {}), ...(filter.quote ? { quoteCurrency: filter.quote } : {}) },
    orderBy: [{ effectiveAt: "desc" }, { createdAt: "desc" }],
    take: filter.limit,
  });
  const now = new Date();
  return rows.map((row) => toRateEntry(row, now));
}

/** A platform administrator records a rate from a named source. It is audited and can only be revoked, never edited. */
export async function recordManualRate(input: ManualExchangeRateInput, actorUserId: string, meta: RequestMeta) {
  const [base, quote] = await Promise.all([requireCurrency(input.baseCurrency), requireCurrency(input.quoteCurrency)]);
  if (base.code === quote.code) throw new AppError(422, "SAME_CURRENCY", "Choose two different currencies");
  let scaled: bigint;
  try {
    scaled = parseRate(input.rate);
  } catch (error) {
    throw new AppError(422, "INVALID_RATE", error instanceof MoneyError ? error.message : "The rate is invalid");
  }
  const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : new Date();
  const expiresAt = new Date(input.expiresAt);
  if (expiresAt <= effectiveAt) throw new AppError(422, "INVALID_RATE", "The rate must expire after it takes effect");
  if (expiresAt.getTime() <= Date.now()) throw new AppError(422, "INVALID_RATE", "The rate has already expired");
  if (expiresAt.getTime() - effectiveAt.getTime() > MAX_MANUAL_RATE_DAYS * 86_400_000) {
    throw new AppError(422, "INVALID_RATE", `A recorded rate can be valid for at most ${MAX_MANUAL_RATE_DAYS} days`);
  }
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.exchangeRate.create({
      data: {
        baseCurrency: base.code,
        quoteCurrency: quote.code,
        rate: formatRate(scaled),
        provider: "manual",
        simulated: false,
        sourceReference: input.sourceReference,
        effectiveAt,
        expiresAt,
        createdByUserId: actorUserId,
      },
    });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: "exchange_rate.recorded",
        entityType: "exchange_rate",
        entityId: created.id,
        metadata: { pair: `${base.code}/${quote.code}`, rate: formatRate(scaled), sourceReference: input.sourceReference },
        ipAddress: meta.ipAddress,
      },
    });
    return created;
  });
  return toRateEntry(row);
}

/** Revoked rates stop being quoted at once. Quotes already made from them keep their record but cannot be used. */
export async function revokeRate(rateId: string, reason: string, actorUserId: string, meta: RequestMeta) {
  const row = await prisma.$transaction(async (tx) => {
    const claimed = await tx.exchangeRate.updateMany({
      where: { id: rateId, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: actorUserId, revocationReason: reason },
    });
    if (claimed.count === 0) throw new AppError(404, "NOT_FOUND", "No active rate with that id");
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: "exchange_rate.revoked",
        entityType: "exchange_rate",
        entityId: rateId,
        metadata: { reason },
        ipAddress: meta.ipAddress,
      },
    });
    return tx.exchangeRate.findUniqueOrThrow({ where: { id: rateId } });
  });
  return toRateEntry(row);
}
