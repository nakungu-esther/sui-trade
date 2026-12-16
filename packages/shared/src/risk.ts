/**
 * Risk monitoring vocabulary shared by the API and the web app.
 *
 * A risk score is a review aid. It sums the weights of configured rules that matched. It does not
 * show that anyone did anything wrong, and the thresholds are platform settings, not AML standards.
 */

export const riskLevels = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type RiskLevel = (typeof riskLevels)[number];

export const riskLevelLabels: Record<RiskLevel, string> = {
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
  CRITICAL: "Critical",
};

export function riskLevelRank(level: RiskLevel): number {
  return riskLevels.indexOf(level);
}

export function maxRiskLevel(a: RiskLevel, b: RiskLevel): RiskLevel {
  return riskLevelRank(a) >= riskLevelRank(b) ? a : b;
}

export const assessmentTypes = ["BUSINESS", "PAYMENT", "PAYOUT", "WALLET"] as const;
export type AssessmentType = (typeof assessmentTypes)[number];

/**
 * PENDING: some required check could not run (provider unavailable or inconclusive), nothing matched.
 * ASSESSED: every check ran and no alert was raised.
 * FLAGGED: at least one alert was raised for review.
 * UNDER_REVIEW onward follow the case opened for one of its alerts.
 */
export const assessmentStatuses = [
  "PENDING",
  "ASSESSED",
  "FLAGGED",
  "UNDER_REVIEW",
  "ESCALATED",
  "RESOLVED",
  "FALSE_POSITIVE",
  "CLOSED",
] as const;
export type AssessmentStatus = (typeof assessmentStatuses)[number];

export const assessmentTransitions: Record<AssessmentStatus, readonly AssessmentStatus[]> = {
  PENDING: ["FLAGGED", "UNDER_REVIEW", "CLOSED"],
  ASSESSED: ["CLOSED"],
  FLAGGED: ["UNDER_REVIEW", "CLOSED"],
  UNDER_REVIEW: ["ESCALATED", "RESOLVED", "FALSE_POSITIVE", "CLOSED"],
  ESCALATED: ["UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE", "CLOSED"],
  RESOLVED: ["CLOSED"],
  FALSE_POSITIVE: ["CLOSED"],
  CLOSED: [],
};

export const alertStatuses = ["OPEN", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE"] as const;
export type AlertStatus = (typeof alertStatuses)[number];
export const openAlertStatuses: readonly AlertStatus[] = ["OPEN", "UNDER_REVIEW"];

/** A case is closed only after a decision is recorded, so closing can never silently clear a hold. */
export const caseStatuses = ["UNDER_REVIEW", "ESCALATED", "RESOLVED", "FALSE_POSITIVE", "CLOSED"] as const;
export type CaseStatus = (typeof caseStatuses)[number];

export const caseTransitions: Record<CaseStatus, readonly CaseStatus[]> = {
  UNDER_REVIEW: ["ESCALATED", "RESOLVED", "FALSE_POSITIVE"],
  ESCALATED: ["UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE"],
  RESOLVED: ["CLOSED"],
  FALSE_POSITIVE: ["CLOSED"],
  CLOSED: [],
};

export const openCaseStatuses: readonly CaseStatus[] = ["UNDER_REVIEW", "ESCALATED"];

export function canTransitionCase(from: CaseStatus, to: CaseStatus): boolean {
  return caseTransitions[from].includes(to);
}

export function canTransitionAssessment(from: AssessmentStatus, to: AssessmentStatus): boolean {
  return assessmentTransitions[from].includes(to);
}

/**
 * Reviewer decisions. None of them moves, freezes or returns funds.
 * CLEARED: no concern after review; a payout hold for this matter is lifted.
 * FALSE_POSITIVE: the rule matched, but the activity was not what the rule looks for.
 * RESTRICTED: payouts for the business stay held until a later case clears it.
 * REFERRED: referred to a compliance officer outside the platform; payouts stay held.
 */
export const caseDecisions = ["CLEARED", "FALSE_POSITIVE", "RESTRICTED", "REFERRED"] as const;
export type CaseDecision = (typeof caseDecisions)[number];

export const caseDecisionLabels: Record<CaseDecision, string> = {
  CLEARED: "Cleared after review",
  FALSE_POSITIVE: "False positive",
  RESTRICTED: "Payouts restricted",
  REFERRED: "Referred to compliance",
};

export const ruleTypes = [
  "VELOCITY",
  "LARGE_AMOUNT",
  "FAILED_ATTEMPTS",
  "WALLET_CHANGES",
  "PAYOUT_DESTINATION_CHANGES",
  "DUPLICATE_TRANSACTION",
  "UNSUPPORTED_ASSET",
  "FREQUENCY_CHANGE",
  "REPEATED_AMOUNT",
  "UNEXPECTED_SETTLEMENT",
  "VERIFICATION_STATUS",
  "COUNTRY_RISK",
  "WALLET_RISK",
  "SCREENING",
] as const;
export type RuleType = (typeof ruleTypes)[number];

/** Which assessments each rule type takes part in. */
export const ruleAppliesTo: Record<RuleType, readonly AssessmentType[]> = {
  VELOCITY: ["PAYMENT"],
  LARGE_AMOUNT: ["PAYMENT"],
  FAILED_ATTEMPTS: ["PAYMENT", "BUSINESS"],
  WALLET_CHANGES: ["BUSINESS", "PAYMENT", "PAYOUT"],
  PAYOUT_DESTINATION_CHANGES: ["BUSINESS", "PAYOUT"],
  DUPLICATE_TRANSACTION: ["PAYMENT"],
  UNSUPPORTED_ASSET: ["PAYMENT"],
  FREQUENCY_CHANGE: ["PAYMENT", "BUSINESS"],
  REPEATED_AMOUNT: ["PAYMENT"],
  UNEXPECTED_SETTLEMENT: ["PAYOUT"],
  VERIFICATION_STATUS: ["BUSINESS", "PAYMENT", "PAYOUT"],
  COUNTRY_RISK: ["BUSINESS", "PAYMENT", "PAYOUT"],
  WALLET_RISK: ["PAYMENT", "WALLET"],
  SCREENING: ["BUSINESS", "PAYOUT"],
};

export const screeningOutcomes = ["CLEAR", "POTENTIAL_MATCH", "INCONCLUSIVE", "UNAVAILABLE"] as const;
export type ScreeningOutcomeCode = (typeof screeningOutcomes)[number];

/** Only a reviewer can confirm a match. A provider can only report a potential one. */
export const screeningReviewDecisions = ["CONFIRMED_MATCH", "FALSE_POSITIVE"] as const;
export type ScreeningReviewDecision = (typeof screeningReviewDecisions)[number];

export type RiskThresholds = { medium: number; high: number; critical: number };
export const defaultRiskThresholds: RiskThresholds = { medium: 25, high: 50, critical: 75 };

export function levelForScore(score: number, thresholds: RiskThresholds = defaultRiskThresholds): RiskLevel {
  if (score >= thresholds.critical) return "CRITICAL";
  if (score >= thresholds.high) return "HIGH";
  if (score >= thresholds.medium) return "MEDIUM";
  return "LOW";
}

export type FactorOutcome = "TRIGGERED" | "NOT_TRIGGERED" | "NOT_APPLICABLE" | "UNAVAILABLE";

/** One rule's contribution, stored on the assessment so the score can always be explained. */
export type RiskFactor = {
  ruleId: string;
  ruleName: string;
  ruleType: RuleType;
  ruleVersion: number;
  outcome: FactorOutcome;
  severity: RiskLevel;
  /** Weight added to the score when TRIGGERED, otherwise 0. */
  points: number;
  explanation: string;
  evidence: Record<string, string | number | boolean | null>;
};

/**
 * Score = sum of triggered weights, capped at 100.
 * Level = the higher of the score band and the most severe triggered rule, so one serious
 * rule is not diluted by many quiet ones. UNAVAILABLE checks add nothing but are reported.
 */
export function scoreFactors(
  factors: readonly Pick<RiskFactor, "outcome" | "points" | "severity">[],
  thresholds: RiskThresholds = defaultRiskThresholds,
): { riskScore: number; riskLevel: RiskLevel; triggered: number; unavailable: number } {
  let score = 0;
  let level: RiskLevel = "LOW";
  let triggered = 0;
  let unavailable = 0;
  for (const factor of factors) {
    if (factor.outcome === "TRIGGERED") {
      score += factor.points;
      level = maxRiskLevel(level, factor.severity);
      triggered += 1;
    } else if (factor.outcome === "UNAVAILABLE") {
      unavailable += 1;
    }
  }
  const riskScore = Math.min(100, score);
  return { riskScore, riskLevel: maxRiskLevel(level, levelForScore(riskScore, thresholds)), triggered, unavailable };
}
