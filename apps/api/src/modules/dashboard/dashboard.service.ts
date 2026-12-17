import { buildDailyCounts, formatMinorUnits, roleHasPermission, type BusinessPermission, type BusinessRole } from "@suitrade/shared";
import type { DashboardSummary, PublicUser, RecentTransaction } from "@suitrade/types";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { countUnread } from "../notifications/notification.service";

const ACTIVITY_DAYS = 14;

/** Each figure on the dashboard needs the business permission for the records it counts. */
const INVOICE_PERMISSION: BusinessPermission = "invoice:view";
const PAYMENT_PERMISSION: BusinessPermission = "payment:view";
const SETTLEMENT_PERMISSION: BusinessPermission = "settlement:view";

type BusinessFilter = { businessId?: { in: string[] } };

/**
 * Platform administrators see platform totals. Everyone else sees, per figure, only businesses
 * where their membership role grants the matching permission. Membership alone is not enough:
 * a role without payment:view must not learn payment counts or amounts through the dashboard.
 */
type Scope =
  | { mode: "platform" }
  | { mode: "account" | "business"; businessId: string | null; invoices: string[]; payments: string[]; settlements: string[] };

/**
 * `businessId` narrows the figures to one business. It comes from the browser, so it is only used
 * after the caller's own membership of that business is confirmed; platform administrators need a
 * membership too, because the business view is a member's view.
 */
export async function getDashboardSummary(user: PublicUser, businessId?: string): Promise<DashboardSummary> {
  const scope = await resolveScope(user, businessId);
  const emptySeries = buildDailyCounts(new Date(), ACTIVITY_DAYS, []);
  const firstDay = emptySeries[0];
  if (!firstDay) {
    throw new Error("Activity window was empty");
  }
  const windowStart = new Date(`${firstDay.date}T00:00:00.000Z`);

  // A null filter means "no business may be read for this figure": the query is skipped entirely.
  const filterFor = (key: "invoices" | "payments" | "settlements"): BusinessFilter | null => {
    if (scope.mode === "platform") return {};
    const ids = scope[key];
    return ids.length === 0 ? null : { businessId: { in: ids } };
  };
  const invoiceFilter = filterFor("invoices");
  const paymentFilter = filterFor("payments");
  const settlementFilter = filterFor("settlements");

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
    invoiceFilter ? prisma.invoice.count({ where: invoiceFilter }) : 0,
    paymentFilter ? prisma.payment.count({ where: { ...paymentFilter, status: "CONFIRMED" } }) : 0,
    paymentFilter
      ? prisma.payment.count({ where: { ...paymentFilter, status: { in: ["CREATED", "PENDING", "CONFIRMING"] } } })
      : 0,
    settlementFilter ? prisma.settlement.count({ where: { ...settlementFilter, status: "COMPLETED" } }) : 0,
    paymentFilter ? prisma.payment.count({ where: { ...paymentFilter, status: "FAILED" } }) : 0,
    countUnread(user.id),
    paymentFilter
      ? prisma.payment.findMany({
          where: paymentFilter,
          orderBy: { createdAt: "desc" },
          take: 8,
          include: {
            invoice: { select: { invoiceNumber: true } },
            paymentIntent: { select: { tokenType: true, network: true, decimals: true } },
            blockchainTransaction: { select: { digest: true } },
          },
        })
      : [],
    paymentFilter
      ? prisma.payment.findMany({
          where: { ...paymentFilter, status: "CONFIRMED", confirmedAt: { gte: windowStart } },
          select: { confirmedAt: true },
        })
      : [],
    settlementFilter
      ? prisma.settlement.findMany({
          where: { ...settlementFilter, status: "COMPLETED", completedAt: { gte: windowStart } },
          select: { completedAt: true },
        })
      : [],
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
    businessId: scope.mode === "platform" ? null : scope.businessId,
    access: {
      invoices: invoiceFilter !== null,
      payments: paymentFilter !== null,
      settlements: settlementFilter !== null,
    },
  };
}

async function resolveScope(user: PublicUser, businessId?: string): Promise<Scope> {
  if (businessId) {
    const member = await prisma.businessMember.findUnique({
      where: { businessId_userId: { businessId, userId: user.id } },
      select: { businessId: true, role: true },
    });
    // Same answer for a business that does not exist and one the caller is not a member of.
    if (!member) throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
    return scopeFrom("business", businessId, [member]);
  }
  if (user.platformRole === "PLATFORM_ADMIN") return { mode: "platform" };
  const memberships = await prisma.businessMember.findMany({
    where: { userId: user.id },
    select: { businessId: true, role: true },
  });
  return scopeFrom("account", null, memberships);
}

function scopeFrom(
  mode: "account" | "business",
  businessId: string | null,
  memberships: Array<{ businessId: string; role: BusinessRole }>,
): Scope {
  const allowed = (permission: BusinessPermission) =>
    memberships.filter((member) => roleHasPermission(member.role, permission)).map((member) => member.businessId);
  return {
    mode,
    businessId,
    invoices: allowed(INVOICE_PERMISSION),
    payments: allowed(PAYMENT_PERMISSION),
    settlements: allowed(SETTLEMENT_PERMISSION),
  };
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
