import { MoneyError, convertMinor, formatMinorUnits, formatRate, parseMinorUnits, percentageFee, roleHasPermission } from "@suitrade/shared";
import type { ExchangeQuoteRecord } from "@suitrade/types";
import { env } from "../../config/env";
import { requireCurrency } from "../../lib/currencies";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import type { TransactionClient } from "../../lib/prisma";
import { MIN_RATE_REMAINING_MS, currentRate, scaledRate } from "./rate.service";

export type QuotePurpose = "PREVIEW" | "PAYMENT" | "PAYOUT";

type QuoteRow = Awaited<ReturnType<typeof prisma.exchangeQuote.findFirstOrThrow>>;

export function toQuoteRecord(row: QuoteRow, now = new Date()): ExchangeQuoteRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    purpose: row.purpose as ExchangeQuoteRecord["purpose"],
    invoiceId: row.invoiceId,
    sourceCurrency: row.sourceCurrency,
    targetCurrency: row.targetCurrency,
    sourceAmount: formatMinorUnits(row.sourceAmountMinor, row.sourceDecimals),
    exchangeRate: formatRate(scaledRate(row.rate)),
    exchangeRateId: row.exchangeRateId,
    rateEffectiveAt: row.rateEffectiveAt.toISOString(),
    targetAmount: formatMinorUnits(row.targetAmountMinor, row.targetDecimals),
    feeBasisPoints: row.feeBasisPoints,
    feeAmount: formatMinorUnits(row.feeAmountMinor, row.targetDecimals),
    totalAmount: formatMinorUnits(row.totalAmountMinor, row.targetDecimals),
    provider: row.provider,
    simulated: row.simulated,
    expiresAt: row.expiresAt.toISOString(),
    status: row.status === "ACTIVE" && row.expiresAt <= now ? "EXPIRED" : (row.status as ExchangeQuoteRecord["status"]),
    usedAt: row.usedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Quotes a conversion. Every number is computed here from the registry and a recorded rate; the
 * caller supplies only currencies and the source amount.
 *
 * Rounding: payer-side quotes (PREVIEW, PAYMENT) round the converted amount up, so the payee never
 * receives less than the source amount is worth at the quoted rate. Payout quotes round down. Fees
 * are rounded up. Payer-side total = converted + fee; payout total (net) = converted - fee.
 */
export async function createQuote(
  input: {
    businessId: string;
    sourceCurrency: string;
    targetCurrency: string;
    sourceAmount?: string;
    sourceAmountMinor?: bigint;
    purpose: QuotePurpose;
    invoiceId?: string | null;
    createdByUserId: string | null;
  },
  meta: RequestMeta,
  db: TransactionClient | typeof prisma = prisma,
) {
  const [source, target] = await Promise.all([requireCurrency(input.sourceCurrency), requireCurrency(input.targetCurrency)]);
  if (source.code === target.code) throw new AppError(422, "SAME_CURRENCY", "Choose two different currencies");

  let sourceMinor: bigint;
  try {
    sourceMinor = input.sourceAmountMinor ?? parseMinorUnits(input.sourceAmount ?? "", source.decimals);
  } catch (error) {
    throw new AppError(422, "INVALID_AMOUNT", error instanceof MoneyError ? error.message : "The amount is invalid");
  }
  if (sourceMinor <= BigInt(0)) throw new AppError(422, "INVALID_AMOUNT", "The amount must be greater than zero");
  if (sourceMinor > BigInt("9000000000000000000")) throw new AppError(422, "INVALID_AMOUNT", "The amount is too large");

  const rate = await currentRate(source.code, target.code);
  const rateScaled = scaledRate(rate.rate);
  const targetMinor = convertMinor({
    sourceMinor,
    sourceDecimals: source.decimals,
    rateScaled,
    targetDecimals: target.decimals,
    rounding: input.purpose === "PAYOUT" ? "down" : "up",
  });
  if (targetMinor <= BigInt(0)) {
    throw new AppError(422, "INVALID_AMOUNT", `The amount is too small to convert to ${target.code}`);
  }
  const feeBasisPoints = env.exchangeQuoteFeeBps;
  const feeMinor = percentageFee(targetMinor, feeBasisPoints);
  const totalMinor = input.purpose === "PAYOUT" ? targetMinor - feeMinor : targetMinor + feeMinor;
  if (totalMinor <= BigInt(0)) throw new AppError(422, "INVALID_AMOUNT", "The amount does not cover the fee");
  if (targetMinor > BigInt("9000000000000000000") || totalMinor > BigInt("9000000000000000000")) {
    throw new AppError(422, "INVALID_AMOUNT", "The converted amount is too large");
  }

  const now = Date.now();
  const expiresAt = new Date(Math.min(now + env.exchangeQuoteTtlSeconds * 1000, rate.expiresAt.getTime()));
  if (expiresAt.getTime() - now < MIN_RATE_REMAINING_MS) {
    throw new AppError(422, "RATE_UNAVAILABLE", `The ${source.code}/${target.code} rate is about to expire. Try again shortly.`);
  }

  const create = async (tx: TransactionClient) => {
    const row = await tx.exchangeQuote.create({
      data: {
        businessId: input.businessId,
        createdByUserId: input.createdByUserId,
        purpose: input.purpose,
        invoiceId: input.invoiceId ?? null,
        sourceCurrency: source.code,
        sourceDecimals: source.decimals,
        targetCurrency: target.code,
        targetDecimals: target.decimals,
        sourceAmountMinor: sourceMinor,
        exchangeRateId: rate.id,
        rate: rate.rate,
        rateEffectiveAt: rate.effectiveAt,
        targetAmountMinor: targetMinor,
        feeBasisPoints,
        feeAmountMinor: feeMinor,
        totalAmountMinor: totalMinor,
        provider: rate.provider,
        simulated: rate.simulated,
        expiresAt,
      },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: input.createdByUserId,
        action: "exchange_quote.created",
        entityType: "exchange_quote",
        entityId: row.id,
        metadata: {
          businessId: input.businessId,
          purpose: input.purpose,
          pair: `${source.code}/${target.code}`,
          exchangeRateId: rate.id,
          provider: rate.provider,
          simulated: rate.simulated,
        },
        ipAddress: meta.ipAddress,
      },
    });
    return row;
  };
  const row = db === prisma ? await prisma.$transaction(create) : await create(db as TransactionClient);
  return toQuoteRecord(row);
}

/** Quotes are visible to members of the quoting business and to nobody else (404 otherwise). */
export async function getQuote(quoteId: string, userId: string) {
  const row = await prisma.exchangeQuote.findUnique({ where: { id: quoteId } });
  if (!row) throw new AppError(404, "NOT_FOUND", "Quote not found");
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId: row.businessId, userId } },
    select: { role: true },
  });
  if (!member || !roleHasPermission(member.role, "business:view")) throw new AppError(404, "NOT_FOUND", "Quote not found");
  return toQuoteRecord(row);
}

export async function listBusinessQuotes(businessId: string, limit: number) {
  const rows = await prisma.exchangeQuote.findMany({ where: { businessId }, orderBy: { createdAt: "desc" }, take: limit });
  const now = new Date();
  return rows.map((row) => toQuoteRecord(row, now));
}

export type QuoteExpectation = {
  businessId: string;
  purpose: QuotePurpose;
  sourceCurrency: string;
  targetCurrency: string;
  sourceAmountMinor: bigint;
  invoiceId?: string | null;
  /** What uses the quote, e.g. "payment_intent:<id>" or "settlement:<id>". */
  usedFor: string;
};

/**
 * Re-validates a quote against what the server expects and marks it used, inside the caller's
 * transaction. Fails if it is unknown, for another business, purpose, pair, amount or invoice,
 * already used, expired, or if its rate was revoked. The quoted numbers are read from the stored
 * row, never from the request.
 */
export async function useQuote(tx: TransactionClient, quoteId: string, expected: QuoteExpectation): Promise<QuoteRow> {
  const unusable = (reason: string) => new AppError(409, "QUOTE_UNUSABLE", reason);
  const row = await tx.exchangeQuote.findUnique({ where: { id: quoteId }, include: { exchangeRate: { select: { status: true } } } });
  if (!row || row.businessId !== expected.businessId) throw new AppError(404, "NOT_FOUND", "Quote not found");
  if (
    row.purpose !== expected.purpose ||
    row.sourceCurrency !== expected.sourceCurrency ||
    row.targetCurrency !== expected.targetCurrency ||
    row.sourceAmountMinor !== expected.sourceAmountMinor ||
    (expected.invoiceId !== undefined && row.invoiceId !== expected.invoiceId)
  ) {
    throw unusable("The quote does not match this request. Ask for a new quote.");
  }
  if (row.exchangeRate.status !== "ACTIVE") throw unusable("The rate behind this quote was revoked. Ask for a new quote.");
  const claimed = await tx.exchangeQuote.updateMany({
    where: { id: quoteId, status: "ACTIVE", expiresAt: { gt: new Date() } },
    data: { status: "USED", usedAt: new Date(), usedFor: expected.usedFor },
  });
  if (claimed.count === 0) {
    throw unusable(row.status === "ACTIVE" ? "The quote has expired. Ask for a new quote." : "The quote was already used.");
  }
  const { exchangeRate: _rate, ...quote } = row;
  return { ...quote, status: "USED" };
}
