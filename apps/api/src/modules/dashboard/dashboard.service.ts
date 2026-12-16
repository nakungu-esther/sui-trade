import { buildDailyCounts, formatMinorUnits } from "@suitrade/shared";
import type { DashboardSummary, PublicUser, RecentTransaction } from "@suitrade/types";
import { prisma } from "../../lib/prisma";
import { countUnread } from "../notifications/notification.service";

const ACTIVITY_DAYS = 14;

type Scope = { mode: "platform" } | { mode: "account"; ids: string[] };

export async function getDashboardSummary(user: PublicUser): Promise<DashboardSummary> {
  const scope = await resolveScope(user);
  const emptySeries = buildDailyCounts(new Date(), ACTIVITY_DAYS, []);
  const firstDay = emptySeries[0];
  if (!firstDay) {
    throw new Error("Activity window was empty");
  }
  const windowStart = new Date(`${firstDay.date}T00:00:00.000Z`);

  if (scope.mode === "account" && scope.ids.length === 0) {
    const unreadNotifications = await countUnread(user.id);
    return {
      totalInvoices: 0,
      confirmedPayments: 0,
      pendingPayments: 0,
      completedSettlements: 0,
      failedTransactions: 0,
      unreadNotifications,
      recentTransactions: [],
      paymentActivity: emptySeries,
      settlementActivity: emptySeries,
      scope: "account",
    };
  }

  const businessFilter = scope.mode === "platform" ? {} : { businessId: { in: scope.ids } };

  const [
    totalInvoices,
    confirmedPayments,
    pendingPayments,
    completedSettlements,
    failedTransactions,
    unreadNotifications,
    recent,
    confirmedEvents,
    completedEvents,
  ] = await Promise.all([
    prisma.invoice.count({ where: businessFilter }),
    prisma.payment.count({ where: { ...businessFilter, status: "CONFIRMED" } }),
    prisma.payment.count({
      where: { ...businessFilter, status: { in: ["CREATED", "PENDING", "CONFIRMING"] } },
    }),
    prisma.settlement.count({ where: { ...businessFilter, status: "COMPLETED" } }),
    prisma.payment.count({ where: { ...businessFilter, status: "FAILED" } }),
    countUnread(user.id),
    prisma.payment.findMany({
      where: businessFilter,
      orderBy: { createdAt: "desc" },
      take: 8,
      include: {
        invoice: { select: { invoiceNumber: true } },
        paymentIntent: { select: { tokenType: true, network: true, decimals: true } },
        blockchainTransaction: { select: { digest: true } },
      },
    }),
    prisma.payment.findMany({
      where: { ...businessFilter, status: "CONFIRMED", confirmedAt: { gte: windowStart } },
      select: { confirmedAt: true },
    }),
    prisma.settlement.findMany({
      where: { ...businessFilter, status: "COMPLETED", completedAt: { gte: windowStart } },
      select: { completedAt: true },
    }),
  ]);

  return {
    totalInvoices,
    confirmedPayments,
    pendingPayments,
    completedSettlements,
    failedTransactions,
    unreadNotifications,
    recentTransactions: recent.map(toRecentTransaction),
    paymentActivity: buildDailyCounts(
      new Date(),
      ACTIVITY_DAYS,
      confirmedEvents.flatMap((event) => (event.confirmedAt ? [event.confirmedAt] : [])),
    ),
    settlementActivity: buildDailyCounts(
      new Date(),
      ACTIVITY_DAYS,
      completedEvents.flatMap((event) => (event.completedAt ? [event.completedAt] : [])),
    ),
    scope: scope.mode,
  };
}

async function resolveScope(user: PublicUser): Promise<Scope> {
  if (user.platformRole === "PLATFORM_ADMIN") return { mode: "platform" };
  const memberships = await prisma.businessMember.findMany({
    where: { userId: user.id },
    select: { businessId: true },
  });
  return { mode: "account", ids: memberships.map((member) => member.businessId) };
}

function toRecentTransaction(payment: {
  id: string;
  reference: string;
  status: string;
  amountBase: bigint;
  createdAt: Date;
  invoice: { invoiceNumber: string };
  paymentIntent: { tokenType: string; network: string; decimals: number };
  blockchainTransaction: { digest: string } | null;
}): RecentTransaction {
  return {
    id: payment.id,
    reference: payment.reference,
    invoiceNumber: payment.invoice.invoiceNumber,
    status: payment.status,
    asset: payment.paymentIntent.tokenType,
    amount: formatMinorUnits(payment.amountBase, payment.paymentIntent.decimals),
    network: payment.paymentIntent.network,
    digest: payment.blockchainTransaction?.digest ?? null,
    createdAt: payment.createdAt.toISOString(),
  };
}
