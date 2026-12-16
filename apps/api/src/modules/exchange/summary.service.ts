import { formatMinorUnits } from "@suitrade/shared";
import type { CurrencySummary } from "@suitrade/types";
import { prisma } from "../../lib/prisma";

/**
 * Totals per currency and status. Amounts in different currencies or assets are never added
 * together: each row is one currency (or one on-chain asset), formatted with its own precision.
 */
export async function currencySummary(businessId: string): Promise<CurrencySummary> {
  const [invoiceGroups, paymentGroups, settlementGroups, quoteGroups] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["currency", "currencyDecimals", "status"],
      where: { businessId },
      _sum: { totalMinor: true },
      _count: { _all: true },
    }),
    prisma.payment.findMany({
      where: { businessId, status: "CONFIRMED" },
      select: {
        amountBase: true,
        paymentIntent: {
          select: { tokenType: true, network: true, decimals: true, supportedAsset: { select: { symbol: true, currencyCode: true } } },
        },
      },
    }),
    prisma.settlement.groupBy({
      by: ["payoutCurrency", "payoutDecimals", "status"],
      where: { businessId, payoutCurrency: { not: null } },
      _sum: { netPayoutMinor: true, expectedPayoutMinor: true },
      _count: { _all: true },
    }),
    prisma.exchangeQuote.groupBy({ by: ["status"], where: { businessId }, _count: { _all: true } }),
  ]);

  const paymentTotals = new Map<string, { asset: string; network: string; currency: string | null; decimals: number; amount: bigint; count: number }>();
  for (const payment of paymentGroups) {
    const intent = payment.paymentIntent;
    const key = `${intent.network}|${intent.tokenType}`;
    const entry = paymentTotals.get(key) ?? {
      asset: intent.supportedAsset?.symbol ?? intent.tokenType,
      network: intent.network,
      currency: intent.supportedAsset?.currencyCode ?? null,
      decimals: intent.decimals,
      amount: BigInt(0),
      count: 0,
    };
    entry.amount += payment.amountBase;
    entry.count += 1;
    paymentTotals.set(key, entry);
  }

  return {
    businessId,
    invoices: invoiceGroups.map((group) => ({
      currency: group.currency.trim(),
      status: group.status,
      amount: formatMinorUnits(group._sum.totalMinor ?? BigInt(0), group.currencyDecimals),
      count: group._count._all,
    })),
    payments: [...paymentTotals.values()].map((entry) => ({
      asset: entry.asset,
      network: entry.network,
      currency: entry.currency,
      amount: formatMinorUnits(entry.amount, entry.decimals),
      count: entry.count,
    })),
    settlements: settlementGroups.map((group) => ({
      currency: (group.payoutCurrency ?? "").trim(),
      status: group.status,
      // Net payout when recorded; older rows only have the expected payout.
      amount: formatMinorUnits(group._sum.netPayoutMinor ?? group._sum.expectedPayoutMinor ?? BigInt(0), group.payoutDecimals ?? 0),
      count: group._count._all,
    })),
    quotes: quoteGroups.map((group) => ({ status: group.status, count: group._count._all })),
  };
}
