import {
  maxRiskLevel,
  riskLevelRank,
  ruleAppliesTo,
  ruleTypes,
  scoreFactors,
  type AssessmentStatus,
  type AssessmentType,
  type RiskFactor,
  type RiskLevel,
  type RuleType,
} from "@suitrade/shared";
import type { RiskAssessmentRecord } from "@suitrade/types";
import { parseRuleConfiguration, type RiskAssessmentQuery } from "@suitrade/validation";
import type { Prisma } from "../../../generated/prisma/client";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { walletRiskProvider } from "../../lib/risk/wallet-risk-provider";
import { screeningProvider } from "../../lib/compliance/providers";
import { notificationEvents } from "../notifications/events";
import { assertNoConflict, memberBusinessIds, type Reviewer } from "./reviewers";
import { evaluators, type CheckFact, type PaymentFact, type RiskContext } from "./rules";
import { runSanctionsCheck, runWalletRiskCheck, screenWalletAddress } from "./screening.service";

/**
 * RiskAssessmentService. Assessments are review aids: they record which configured rules matched and
 * why. They never change a payment's blockchain verification, never move or freeze funds, and an
 * alert is a request for human review, not a conclusion.
 */

export type AssessmentSubject =
  | { type: "BUSINESS"; businessId: string }
  | { type: "PAYMENT"; paymentId: string }
  | { type: "PAYOUT"; settlementId: string }
  | { type: "WALLET"; walletAddress: string; network: string; businessId: string };

export type AssessmentTrigger =
  | { by: "SYSTEM" }
  | { by: "REVIEWER"; userId: string; reason: string; supersedesId: string | null };

const LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ROWS = 5000;

/** Rules about the business as a whole raise one open alert per business, not one per payment. */
const businessScoped: ReadonlySet<RuleType> = new Set<RuleType>([
  "VERIFICATION_STATUS",
  "SCREENING",
  "WALLET_CHANGES",
  "PAYOUT_DESTINATION_CHANGES",
  "FREQUENCY_CHANGE",
  "FAILED_ATTEMPTS",
]);

function isRuleType(value: string): value is RuleType {
  return (ruleTypes as readonly string[]).includes(value);
}

function checkFact(row: { id: string; checkType: string; outcome: string; reviewDecision: string | null; simulated: boolean; summary: string }): CheckFact {
  return {
    id: row.id,
    checkType: row.checkType as CheckFact["checkType"],
    outcome: row.outcome as CheckFact["outcome"],
    reviewDecision: row.reviewDecision as CheckFact["reviewDecision"],
    simulated: row.simulated,
    summary: row.summary,
  };
}

type Loaded = {
  context: RiskContext;
  subjectKey: string;
  paymentId: string | null;
  settlementId: string | null;
  walletAddress: string | null;
};

async function loadContext(subject: AssessmentSubject, rules: Array<{ ruleType: string; configuration: unknown }>): Promise<Loaded> {
  const now = new Date();
  let businessId: string;
  let at = now;
  let payment: RiskContext["payment"] = null;
  let settlement: RiskContext["settlement"] = null;
  let walletChecks: CheckFact[] | null = null;
  let paymentId: string | null = null;
  let settlementId: string | null = null;
  let walletAddress: string | null = null;
  let subjectKey: string;
  const wantsWallet = rules.some((rule) => rule.ruleType === "WALLET_RISK");

  if (subject.type === "PAYMENT") {
    const row = await prisma.payment.findUnique({
      where: { id: subject.paymentId },
      include: {
        paymentIntent: { select: { tokenType: true, network: true, supportedAsset: { select: { isActive: true, tokenType: true, network: true, verifiedAt: true } } } },
        invoice: { select: { buyerCountry: true } },
        blockchainTransaction: { select: { senderAddress: true, recipientAddress: true, digest: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Payment not found");
    businessId = row.businessId;
    at = row.createdAt;
    paymentId = row.id;
    subjectKey = `payment:${row.id}`;
    const asset = row.paymentIntent.supportedAsset;
    const assetSupported = Boolean(
      asset &&
        asset.isActive &&
        asset.tokenType === row.paymentIntent.tokenType &&
        asset.network === row.paymentIntent.network &&
        (row.paymentIntent.network !== "mainnet" || asset.verifiedAt),
    );
    const sender = row.senderAddress ?? row.blockchainTransaction?.senderAddress ?? null;
    payment = {
      id: row.id,
      reference: row.reference,
      status: row.status,
      amountBase: row.amountBase,
      tokenType: row.paymentIntent.tokenType,
      senderAddress: sender,
      invoiceId: row.invoiceId,
      createdAt: row.createdAt,
      assetSupported,
      buyerCountry: row.invoice.buyerCountry,
      network: row.paymentIntent.network,
    };
    if (wantsWallet && sender) {
      // The paying wallet is checked at assessment time; results are stored whatever they say.
      const checkSubject = { businessId, subjectType: "TRANSACTION" as const, subjectId: null, subjectLabel: sender, paymentId: row.id, requestedByUserId: null };
      const sanctions = await runSanctionsCheck(checkSubject, () => screeningProvider().screenWallet({ address: sender, network: row.paymentIntent.network }));
      const risk = await runWalletRiskCheck(checkSubject, () =>
        walletRiskProvider().assessTransaction({
          digest: row.blockchainTransaction?.digest ?? null,
          network: row.paymentIntent.network,
          senderAddress: sender,
          recipientAddress: row.blockchainTransaction?.recipientAddress ?? null,
          tokenType: row.paymentIntent.tokenType,
          amountBase: row.amountBase,
        }),
      );
      walletChecks = [checkFact(sanctions), checkFact(risk)];
    }
  } else if (subject.type === "PAYOUT") {
    const row = await prisma.settlement.findUnique({ where: { id: subject.settlementId }, select: { id: true, businessId: true, payoutCurrency: true, createdAt: true, paymentId: true } });
    if (!row) throw new AppError(404, "NOT_FOUND", "Settlement not found");
    businessId = row.businessId;
    at = row.createdAt;
    settlementId = row.id;
    paymentId = row.paymentId;
    subjectKey = `settlement:${row.id}`;
    settlement = { id: row.id, payoutCurrency: row.payoutCurrency?.trim() ?? null, createdAt: row.createdAt };
  } else if (subject.type === "WALLET") {
    businessId = subject.businessId;
    walletAddress = subject.walletAddress;
    subjectKey = `wallet:${subject.network}:${subject.walletAddress}`;
    const latest = await Promise.all(
      (["SANCTIONS", "WALLET_RISK"] as const).map((checkType) =>
        prisma.screeningResult.findFirst({ where: { subjectLabel: subject.walletAddress, checkType }, orderBy: { screenedAt: "desc" } }),
      ),
    );
    walletChecks = latest.filter((row): row is NonNullable<typeof row> => row !== null).map(checkFact);
  } else {
    businessId = subject.businessId;
    subjectKey = `business:${subject.businessId}`;
  }

  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { id: true, country: true, verificationStatus: true } });
  if (!business) throw new AppError(404, "NOT_FOUND", "Business not found");
  const from = new Date(at.getTime() - LOOKBACK_MS);
  const actions = new Set<string>();
  for (const rule of rules) {
    const configured = (rule.configuration as { actions?: unknown }).actions;
    if (Array.isArray(configured)) for (const action of configured) if (typeof action === "string") actions.add(action);
  }

  const [paymentRows, settlementRows, auditRows, screening] = await Promise.all([
    prisma.payment.findMany({
      where: { businessId, createdAt: { gte: from, lte: at } },
      select: {
        id: true,
        reference: true,
        status: true,
        amountBase: true,
        senderAddress: true,
        invoiceId: true,
        createdAt: true,
        paymentIntent: { select: { tokenType: true } },
        blockchainTransaction: { select: { senderAddress: true } },
      },
      orderBy: { createdAt: "desc" },
      take: MAX_ROWS,
    }),
    prisma.settlement.findMany({
      where: { businessId, createdAt: { gte: from, lte: at } },
      select: { id: true, payoutCurrency: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: MAX_ROWS,
    }),
    actions.size > 0
      ? prisma.auditLog.findMany({
          where: { businessId, action: { in: [...actions] }, createdAt: { gte: from, lte: at } },
          select: { action: true, createdAt: true },
          take: MAX_ROWS,
        })
      : Promise.resolve([]),
    prisma.screeningResult.findFirst({ where: { businessId, subjectType: "BUSINESS", checkType: "SANCTIONS" }, orderBy: { screenedAt: "desc" } }),
  ]);

  const payments: PaymentFact[] = paymentRows.map((row) => ({
    id: row.id,
    reference: row.reference,
    status: row.status,
    amountBase: row.amountBase,
    tokenType: row.paymentIntent.tokenType,
    senderAddress: row.senderAddress ?? row.blockchainTransaction?.senderAddress ?? null,
    invoiceId: row.invoiceId,
    createdAt: row.createdAt,
  }));

  return {
    context: {
      type: subject.type,
      at,
      business,
      payment,
      settlement,
      payments,
      settlements: settlementRows.map((row) => ({ id: row.id, payoutCurrency: row.payoutCurrency?.trim() ?? null, createdAt: row.createdAt })),
      auditEvents: auditRows,
      businessScreening: screening ? checkFact(screening) : null,
      walletChecks,
    },
    subjectKey,
    paymentId,
    settlementId,
    walletAddress,
  };
}

type RuleRow = { id: string; ruleName: string; ruleType: string; configuration: unknown; severity: string; scoreWeight: number; version: number };

/** Evaluates one rule. A configuration that no longer validates is reported, never guessed. */
export function evaluateRule(rule: RuleRow, context: RiskContext): RiskFactor {
  const base = { ruleId: rule.id, ruleName: rule.ruleName, ruleVersion: rule.version, severity: rule.severity as RiskLevel };
  if (!isRuleType(rule.ruleType)) {
    return { ...base, ruleType: "VELOCITY", outcome: "UNAVAILABLE", points: 0, explanation: `Unknown rule type ${rule.ruleType}.`, evidence: {} };
  }
  const type = rule.ruleType;
  let config: unknown;
  try {
    config = parseRuleConfiguration(type, rule.configuration);
  } catch {
    return { ...base, ruleType: type, outcome: "UNAVAILABLE", points: 0, explanation: "The rule configuration is invalid; fix it before relying on this rule.", evidence: {} };
  }
  const evaluation = (evaluators[type] as (ctx: RiskContext, cfg: unknown) => ReturnType<(typeof evaluators)[RuleType]>)(context, config);
  return {
    ...base,
    ruleType: type,
    outcome: evaluation.outcome,
    points: evaluation.outcome === "TRIGGERED" ? rule.scoreWeight : 0,
    explanation: evaluation.explanation,
    evidence: evaluation.evidence,
  };
}

type PlannedAlert = {
  ruleId: string | null;
  alertType: string;
  severity: RiskLevel;
  description: string;
  dedupeKey: string;
  paymentId: string | null;
  settlementId: string | null;
  screeningResultId: string | null;
};

export function planAlerts(
  factors: RiskFactor[],
  riskLevel: RiskLevel,
  subject: { key: string; businessKey: string; paymentId: string | null; settlementId: string | null },
  policy: { alertMinimumSeverity: RiskLevel; payoutHoldLevels: readonly RiskLevel[] } = env.risk,
): PlannedAlert[] {
  const minimum = riskLevelRank(policy.alertMinimumSeverity);
  const alerts: PlannedAlert[] = [];
  let highest: RiskLevel | null = null;
  for (const factor of factors) {
    if (factor.outcome !== "TRIGGERED" || riskLevelRank(factor.severity) < minimum) continue;
    const scoped = businessScoped.has(factor.ruleType);
    const screeningResultId = typeof factor.evidence.screeningResultId === "string" ? factor.evidence.screeningResultId : null;
    alerts.push({
      ruleId: factor.ruleId,
      alertType: factor.ruleType,
      severity: factor.severity,
      description: `${factor.ruleName}: ${factor.explanation}`,
      dedupeKey: `${factor.ruleId}:${scoped ? subject.businessKey : subject.key}`,
      paymentId: scoped ? null : subject.paymentId,
      settlementId: scoped ? null : subject.settlementId,
      screeningResultId,
    });
    highest = highest ? maxRiskLevel(highest, factor.severity) : factor.severity;
  }
  // Several quieter rules can add up to a level that needs review. Raise one combined alert so a
  // reviewer has something to resolve; a hold must never be left with nothing to review.
  const needsReview = riskLevelRank(riskLevel) >= minimum || policy.payoutHoldLevels.includes(riskLevel);
  if (needsReview && (highest === null || riskLevelRank(highest) < riskLevelRank(riskLevel))) {
    alerts.push({
      ruleId: null,
      alertType: "COMBINED_SCORE",
      severity: riskLevel,
      description: `Combined risk level ${riskLevel} from ${factors.filter((factor) => factor.outcome === "TRIGGERED").length} matched rules. Review suggested.`,
      dedupeKey: `combined:${subject.key}`,
      paymentId: subject.paymentId,
      settlementId: subject.settlementId,
      screeningResultId: null,
    });
  }
  return alerts;
}

export async function runAssessment(subject: AssessmentSubject, trigger: AssessmentTrigger = { by: "SYSTEM" }) {
  const rules = (await prisma.riskRule.findMany({ where: { enabled: true }, orderBy: { createdAt: "asc" } })).filter(
    (rule) => isRuleType(rule.ruleType) && ruleAppliesTo[rule.ruleType].includes(subject.type),
  );
  const loaded = await loadContext(subject, rules);
  const factors = rules.map((rule) => evaluateRule(rule, loaded.context));
  const thresholds = env.risk.thresholds;
  const scored = scoreFactors(factors, thresholds);
  const businessId = loaded.context.business.id;
  const planned = planAlerts(factors, scored.riskLevel, {
    key: loaded.subjectKey,
    businessKey: `business:${businessId}`,
    paymentId: loaded.paymentId,
    settlementId: loaded.settlementId,
  });
  const incompleteChecks = factors.filter((factor) => factor.outcome === "UNAVAILABLE").map((factor) => `${factor.ruleName}: ${factor.explanation}`);
  const status: AssessmentStatus = planned.length > 0 ? "FLAGGED" : incompleteChecks.length > 0 ? "PENDING" : "ASSESSED";

  const { assessment, created } = await prisma.$transaction(async (tx) => {
    const assessment = await tx.riskAssessment.create({
      data: {
        businessId,
        assessmentType: subject.type,
        paymentId: subject.type === "PAYOUT" ? null : loaded.paymentId,
        settlementId: loaded.settlementId,
        walletAddress: loaded.walletAddress,
        riskScore: scored.riskScore,
        riskLevel: scored.riskLevel,
        riskFactors: factors as unknown as Prisma.InputJsonValue,
        incompleteChecks,
        thresholds,
        assessmentStatus: status,
        triggeredBy: trigger.by,
        triggeredByUserId: trigger.by === "REVIEWER" ? trigger.userId : null,
        reason: trigger.by === "REVIEWER" ? trigger.reason : null,
        supersedesId: trigger.by === "REVIEWER" ? trigger.supersedesId : null,
        assessedAt: new Date(),
      },
    });
    if (planned.length > 0) {
      // ON CONFLICT DO NOTHING against the partial unique index: an alert already open for the same
      // rule and subject is not duplicated.
      await tx.riskAlert.createMany({
        data: planned.map((alert) => ({ ...alert, businessId, assessmentId: assessment.id })),
        skipDuplicates: true,
      });
    }
    const created = await tx.riskAlert.findMany({ where: { assessmentId: assessment.id }, select: { id: true, severity: true } });
    await tx.auditLog.create({
      data: {
        actorUserId: trigger.by === "REVIEWER" ? trigger.userId : null,
        action: trigger.by === "REVIEWER" ? "risk.reassessed" : "risk.assessed",
        entityType: "risk_assessment",
        entityId: assessment.id,
        metadata: { businessId, assessmentType: subject.type, riskLevel: scored.riskLevel, riskScore: scored.riskScore, alertsCreated: created.length, incompleteChecks: incompleteChecks.length },
      },
    });
    return { assessment, created };
  });
  for (const alert of created) if (alert.severity === "CRITICAL") notificationEvents.riskCriticalAlert(alert.id);
  return assessment;
}

/** Hook for the payments core: call after a payment is verified on chain. It never changes the payment. */
export async function assessPayment(paymentId: string) {
  return runAssessment({ type: "PAYMENT", paymentId });
}

export async function assessPayout(settlementId: string) {
  return runAssessment({ type: "PAYOUT", settlementId });
}

export async function assessBusiness(businessId: string) {
  return runAssessment({ type: "BUSINESS", businessId });
}

/** Background use: an assessment failure is logged (ids only) and never fails the business action. */
export async function assessQuietly(subject: AssessmentSubject): Promise<void> {
  try {
    await runAssessment(subject);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.name : "unknown", assessmentType: subject.type }, "Risk assessment failed");
  }
}

// Presentation and history -----------------------------------------------------------------------

const assessmentInclude = {
  business: { select: { businessName: true } },
  payment: { select: { reference: true } },
} as const;

type AssessmentRow = Prisma.RiskAssessmentGetPayload<{ include: typeof assessmentInclude }>;

export function toAssessmentRecord(row: AssessmentRow): RiskAssessmentRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.business.businessName,
    assessmentType: row.assessmentType as AssessmentType,
    paymentId: row.paymentId,
    paymentReference: row.payment?.reference ?? null,
    settlementId: row.settlementId,
    walletAddress: row.walletAddress,
    riskScore: row.riskScore,
    riskLevel: row.riskLevel as RiskLevel,
    riskFactors: row.riskFactors as unknown as RiskFactor[],
    incompleteChecks: row.incompleteChecks as string[],
    assessmentStatus: row.assessmentStatus as AssessmentStatus,
    thresholds: row.thresholds as RiskAssessmentRecord["thresholds"],
    supersedesId: row.supersedesId,
    triggeredBy: row.triggeredBy as "SYSTEM" | "REVIEWER",
    reason: row.reason,
    assessedAt: row.assessedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

function dateRange(from?: string, to?: string) {
  if (!from && !to) return undefined;
  return { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
}

export async function listAssessments(query: RiskAssessmentQuery, viewer: Reviewer) {
  const excluded = await memberBusinessIds(viewer.id);
  const rows = await prisma.riskAssessment.findMany({
    where: {
      ...(query.businessId ? { businessId: query.businessId } : {}),
      ...(excluded.length > 0 ? { NOT: { businessId: { in: excluded } } } : {}),
      ...(query.assessmentType ? { assessmentType: query.assessmentType } : {}),
      ...(query.riskLevel ? { riskLevel: query.riskLevel } : {}),
      ...(query.reference ? { payment: { reference: query.reference } } : {}),
      ...(dateRange(query.from, query.to) ? { assessedAt: dateRange(query.from, query.to) } : {}),
    },
    include: assessmentInclude,
    orderBy: { assessedAt: "desc" },
    take: query.limit,
  });
  return rows.map(toAssessmentRecord);
}

/** Runs the same assessment again with current rules and data. The previous one is kept unchanged. */
export async function reassess(assessmentId: string, reason: string, reviewer: Reviewer) {
  const previous = await prisma.riskAssessment.findUnique({ where: { id: assessmentId } });
  if (!previous) throw new AppError(404, "NOT_FOUND", "Assessment not found");
  await assertNoConflict(reviewer.id, previous.businessId);
  let subject: AssessmentSubject;
  switch (previous.assessmentType) {
    case "PAYMENT":
      subject = { type: "PAYMENT", paymentId: previous.paymentId as string };
      break;
    case "PAYOUT":
      subject = { type: "PAYOUT", settlementId: previous.settlementId as string };
      break;
    case "WALLET": {
      const address = previous.walletAddress as string;
      const wallet = await prisma.wallet.findFirst({ where: { walletAddress: address }, select: { network: true } });
      const network = (wallet?.network ?? "testnet") as "testnet" | "mainnet" | "devnet";
      await screenWalletAddress({ walletAddress: address, network, businessId: previous.businessId }, reviewer.id);
      subject = { type: "WALLET", walletAddress: address, network, businessId: previous.businessId };
      break;
    }
    default:
      subject = { type: "BUSINESS", businessId: previous.businessId };
  }
  const next = await runAssessment(subject, { by: "REVIEWER", userId: reviewer.id, reason, supersedesId: previous.id });
  const row = await prisma.riskAssessment.findUniqueOrThrow({ where: { id: next.id }, include: assessmentInclude });
  return toAssessmentRecord(row);
}
