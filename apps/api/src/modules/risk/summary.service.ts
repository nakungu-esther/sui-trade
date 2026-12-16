import { alertStatuses, caseDecisions, caseStatuses, maxRiskLevel, openAlertStatuses, openCaseStatuses, riskLevels, type RiskLevel } from "@suitrade/shared";
import type { RiskSummary } from "@suitrade/types";
import { env } from "../../config/env";
import { screeningProvider } from "../../lib/compliance/providers";
import { prisma } from "../../lib/prisma";
import { walletRiskProvider } from "../../lib/risk/wallet-risk-provider";
import { memberBusinessIds, type Reviewer } from "./reviewers";

function zeroed<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

async function status(provider: { name: string; simulated: boolean }, call: () => Promise<{ available: boolean; detail: string }>) {
  const result = await call().catch(() => ({ available: false, detail: "The provider could not be reached." }));
  return { name: provider.name, simulated: provider.simulated, ...result };
}

export async function riskSummary(viewer: Reviewer): Promise<RiskSummary> {
  const excluded = await memberBusinessIds(viewer.id);
  const scope = excluded.length > 0 ? { NOT: { businessId: { in: excluded } } } : {};
  const now = new Date();
  const [alertGroups, caseGroups, decisionGroups, overdue, unassigned, mine, paymentsUnderReview, openByBusiness, screeningPending] = await Promise.all([
    prisma.riskAlert.groupBy({ by: ["status", "severity"], where: scope, _count: { _all: true } }),
    prisma.riskCase.groupBy({ by: ["caseStatus"], where: scope, _count: { _all: true } }),
    prisma.riskCase.groupBy({ by: ["decision"], where: { ...scope, decision: { not: null } }, _count: { _all: true } }),
    prisma.riskCase.count({ where: { ...scope, caseStatus: { in: [...openCaseStatuses] }, dueAt: { lt: now } } }),
    prisma.riskCase.count({ where: { ...scope, caseStatus: { in: [...openCaseStatuses] }, assignedReviewerId: null } }),
    prisma.riskCase.count({ where: { caseStatus: { in: [...openCaseStatuses] }, assignedReviewerId: viewer.id } }),
    prisma.riskAlert.findMany({ where: { ...scope, status: { in: [...openAlertStatuses] }, paymentId: { not: null } }, distinct: ["paymentId"], select: { paymentId: true } }),
    prisma.riskAlert.groupBy({ by: ["businessId", "severity"], where: { ...scope, status: { in: [...openAlertStatuses] } }, _count: { _all: true } }),
    prisma.screeningResult.count({
      where: {
        outcome: { in: ["POTENTIAL_MATCH", "INCONCLUSIVE"] },
        reviewDecision: null,
        ...(excluded.length > 0 ? { OR: [{ businessId: null }, { businessId: { notIn: excluded } }] } : {}),
      },
    }),
  ]);

  const openAlertsBySeverity = zeroed(riskLevels);
  const alertsByStatus = zeroed(alertStatuses);
  for (const group of alertGroups) {
    alertsByStatus[group.status as keyof typeof alertsByStatus] += group._count._all;
    if ((openAlertStatuses as readonly string[]).includes(group.status)) openAlertsBySeverity[group.severity as RiskLevel] += group._count._all;
  }
  const casesByStatus = zeroed(caseStatuses);
  for (const group of caseGroups) casesByStatus[group.caseStatus as keyof typeof casesByStatus] += group._count._all;
  const decisions = zeroed(caseDecisions);
  for (const group of decisionGroups) if (group.decision) decisions[group.decision as keyof typeof decisions] += group._count._all;

  const byBusiness = new Map<string, { openAlerts: number; highestSeverity: RiskLevel }>();
  for (const group of openByBusiness) {
    const entry = byBusiness.get(group.businessId) ?? { openAlerts: 0, highestSeverity: "LOW" as RiskLevel };
    entry.openAlerts += group._count._all;
    entry.highestSeverity = maxRiskLevel(entry.highestSeverity, group.severity as RiskLevel);
    byBusiness.set(group.businessId, entry);
  }
  const names = await prisma.business.findMany({ where: { id: { in: [...byBusiness.keys()] } }, select: { id: true, businessName: true } });
  const businessesRequiringReview = names
    .map((business) => ({ businessId: business.id, businessName: business.businessName, ...byBusiness.get(business.id)! }))
    .sort((a, b) => riskLevels.indexOf(b.highestSeverity) - riskLevels.indexOf(a.highestSeverity) || b.openAlerts - a.openAlerts)
    .slice(0, 20);

  const screening = screeningProvider();
  const wallet = walletRiskProvider();
  return {
    openAlertsBySeverity,
    alertsByStatus,
    casesByStatus,
    overdueCases: overdue,
    unassignedCases: unassigned,
    myOpenCases: mine,
    paymentsUnderReview: paymentsUnderReview.length,
    businessesRequiringReview,
    resolution: { resolved: casesByStatus.RESOLVED, falsePositive: casesByStatus.FALSE_POSITIVE, closed: casesByStatus.CLOSED, decisions },
    screeningPendingReview: screeningPending,
    providers: {
      screening: await status(screening, () => screening.getScreeningStatus()),
      walletRisk: await status(wallet, () => wallet.getProviderStatus()),
    },
    policy: {
      thresholds: env.risk.thresholds,
      payoutHoldLevels: [...env.risk.payoutHoldLevels],
      alertMinimumSeverity: env.risk.alertMinimumSeverity,
      screeningRequiredForPayout: env.risk.requireScreeningForPayout,
      caseReviewHours: env.risk.caseReviewHours,
    },
  };
}
