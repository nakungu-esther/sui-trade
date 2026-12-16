import { openAlertStatuses, type RiskLevel } from "@suitrade/shared";
import type { PayoutAuthorization } from "@suitrade/types";
import { env } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { screeningAcceptable } from "./screening.service";

/**
 * Fiat payout authorization. Separate from blockchain verification (which proved the payment arrived)
 * and from risk assessment (which suggested what to review). This only answers: may this payout be
 * sent to the payout provider now? A hold never moves, freezes or returns funds.
 *
 * Holds, all of which must be clear:
 * - BUSINESS_NOT_VERIFIED: the business has not passed manual verification review.
 * - RISK_ASSESSMENT_MISSING / RISK_ASSESSMENT_INCOMPLETE: no payout assessment, or a required check could not run.
 * - RISK_LEVEL_HOLD: the payout assessment is at a configured hold level and its alerts are not all
 *   closed by a reviewer.
 * - OPEN_CRITICAL_ALERT: the business has an unresolved critical alert.
 * - BUSINESS_RESTRICTED: a reviewer restricted or referred the business and no later case cleared it.
 * - SCREENING_REQUIRED / SCREENING_NOT_CLEARED: required sanctions screening is missing, unavailable,
 *   or has an unreviewed or confirmed match (business and current beneficial owners).
 */
export async function authorizePayout(settlementId: string): Promise<PayoutAuthorization> {
  const holds: PayoutAuthorization["holds"] = [];
  const settlement = await prisma.settlement.findUnique({
    where: { id: settlementId },
    select: { id: true, businessId: true, paymentId: true, business: { select: { verificationStatus: true } } },
  });
  if (!settlement) return { allowed: false, holds: [{ code: "NOT_FOUND", detail: "Settlement not found" }] };
  const businessId = settlement.businessId;

  if (settlement.business.verificationStatus !== "APPROVED") {
    holds.push({ code: "BUSINESS_NOT_VERIFIED", detail: "The business has not passed verification review." });
  }

  const assessment = await prisma.riskAssessment.findFirst({
    where: { settlementId, assessmentType: "PAYOUT" },
    orderBy: { assessedAt: "desc" },
    select: { id: true, riskLevel: true, assessmentStatus: true, incompleteChecks: true },
  });
  if (!assessment) {
    holds.push({ code: "RISK_ASSESSMENT_MISSING", detail: "No payout risk assessment has been recorded." });
  } else {
    // Any check that could not run holds the payout, even when other rules already flagged it.
    if ((assessment.incompleteChecks as unknown[]).length > 0) {
      holds.push({ code: "RISK_ASSESSMENT_INCOMPLETE", detail: "A required risk check could not run. Resolve it and reassess." });
    }
    if ((env.risk.payoutHoldLevels as readonly RiskLevel[]).includes(assessment.riskLevel as RiskLevel)) {
      // Alerts that belong to this payout: raised for the settlement or its payment, or business-wide.
      const open = await prisma.riskAlert.count({
        where: {
          businessId,
          status: { in: [...openAlertStatuses] },
          OR: [{ settlementId }, { paymentId: settlement.paymentId }, { settlementId: null, paymentId: null }],
        },
      });
      const restrictedOnThis = await prisma.riskCase.count({
        where: { alert: { assessmentId: assessment.id }, decision: { in: ["RESTRICTED", "REFERRED"] } },
      });
      if (open > 0 || restrictedOnThis > 0) {
        holds.push({ code: "RISK_LEVEL_HOLD", detail: `Risk level ${assessment.riskLevel} requires a reviewer to clear the related alerts.` });
      }
    }
  }

  const critical = await prisma.riskAlert.count({ where: { businessId, severity: "CRITICAL", status: { in: [...openAlertStatuses] } } });
  if (critical > 0) holds.push({ code: "OPEN_CRITICAL_ALERT", detail: "The business has an unresolved critical alert." });

  const lastDecision = await prisma.riskCase.findFirst({
    where: { businessId, decision: { in: ["RESTRICTED", "REFERRED", "CLEARED"] } },
    orderBy: { decidedAt: "desc" },
    select: { decision: true },
  });
  if (lastDecision && lastDecision.decision !== "CLEARED") {
    holds.push({ code: "BUSINESS_RESTRICTED", detail: "A reviewer restricted payouts for this business." });
  }

  if (env.risk.requireScreeningForPayout) {
    const owners = await prisma.businessOwner.findMany({ where: { businessId, removedAt: null, isBeneficialOwner: true }, select: { id: true } });
    const subjects: Array<{ subjectType: "BUSINESS" | "BENEFICIAL_OWNER"; subjectId: string }> = [
      { subjectType: "BUSINESS", subjectId: businessId },
      ...owners.map((owner) => ({ subjectType: "BENEFICIAL_OWNER" as const, subjectId: owner.id })),
    ];
    let missing = 0;
    let notCleared = 0;
    for (const subject of subjects) {
      const latest = await prisma.screeningResult.findFirst({
        where: { businessId, checkType: "SANCTIONS", subjectType: subject.subjectType, subjectId: subject.subjectId },
        orderBy: { screenedAt: "desc" },
        select: { outcome: true, reviewDecision: true },
      });
      if (!latest || latest.outcome === "UNAVAILABLE") missing += 1;
      else if (!screeningAcceptable(latest)) notCleared += 1;
    }
    if (missing > 0) holds.push({ code: "SCREENING_REQUIRED", detail: `${missing} required screening result(s) are missing or unavailable.` });
    if (notCleared > 0) holds.push({ code: "SCREENING_NOT_CLEARED", detail: `${notCleared} screening result(s) need a reviewer to clear them.` });
  }

  return { allowed: holds.length === 0, holds };
}
