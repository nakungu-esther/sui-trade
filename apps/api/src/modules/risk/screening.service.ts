import type { ScreeningResultRecord } from "@suitrade/types";
import type { ScreeningResultQuery, ScreenWalletInput } from "@suitrade/validation";
import type { Prisma } from "../../../generated/prisma/client";
import { screeningProvider, type ComplianceCheckOutcome } from "../../lib/compliance/providers";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { logger } from "../../lib/logger";
import { prisma, type Db } from "../../lib/prisma";
import { walletRiskProvider, type WalletRiskOutcome } from "../../lib/risk/wallet-risk-provider";
import { assertNoConflict, memberBusinessIds, type Reviewer } from "./reviewers";

/**
 * Screening records. Every provider answer is stored as returned, including "unavailable" and
 * "inconclusive", which are never treated as clear. A provider can report only a POTENTIAL match;
 * only a reviewer can confirm one. Subject names stay in this table and are never written to
 * application logs or audit metadata.
 */

type Normalized = {
  outcome: "CLEAR" | "POTENTIAL_MATCH" | "INCONCLUSIVE" | "UNAVAILABLE";
  provider: string;
  simulated: boolean;
  providerReference: string | null;
  summary: string;
  details: Prisma.InputJsonValue;
  screenedAt: Date;
};

function fromCompliance(outcome: ComplianceCheckOutcome, providerName: string, simulated: boolean): Normalized {
  switch (outcome.status) {
    case "clear":
      return { outcome: "CLEAR", provider: outcome.provider, simulated: outcome.simulated ?? simulated, providerReference: outcome.reference, summary: "No match reported", details: {}, screenedAt: outcome.checkedAt };
    case "review_required":
      return {
        outcome: "POTENTIAL_MATCH",
        provider: outcome.provider,
        simulated: outcome.simulated ?? simulated,
        providerReference: outcome.reference,
        summary: "Potential match reported; needs review",
        details: { reasons: outcome.reasons, matches: outcome.matches ?? [] },
        screenedAt: outcome.checkedAt,
      };
    case "inconclusive":
      return { outcome: "INCONCLUSIVE", provider: outcome.provider, simulated: outcome.simulated ?? simulated, providerReference: outcome.reference, summary: "Provider could not decide; needs review", details: { reason: outcome.reason }, screenedAt: outcome.checkedAt };
    case "not_performed":
      return { outcome: "UNAVAILABLE", provider: providerName, simulated, providerReference: null, summary: outcome.reason, details: {}, screenedAt: new Date() };
  }
}

function fromWalletRisk(outcome: WalletRiskOutcome, providerName: string, simulated: boolean): Normalized {
  switch (outcome.status) {
    case "no_indicators":
      return { outcome: "CLEAR", provider: outcome.provider, simulated: outcome.simulated, providerReference: outcome.reference, summary: "No risk indicators reported", details: {}, screenedAt: outcome.assessedAt };
    case "risk_indicators":
      return {
        outcome: "POTENTIAL_MATCH",
        provider: outcome.provider,
        simulated: outcome.simulated,
        providerReference: outcome.reference,
        summary: "Risk indicators reported; needs review",
        details: { indicators: outcome.indicators },
        screenedAt: outcome.assessedAt,
      };
    case "inconclusive":
      return { outcome: "INCONCLUSIVE", provider: outcome.provider, simulated: outcome.simulated, providerReference: outcome.reference, summary: "Provider could not decide; needs review", details: { reason: outcome.reason }, screenedAt: outcome.assessedAt };
    case "unavailable":
      return { outcome: "UNAVAILABLE", provider: providerName, simulated, providerReference: null, summary: outcome.reason, details: {}, screenedAt: new Date() };
  }
}

/** A provider error is recorded as UNAVAILABLE. Only the provider name and error class are logged. */
function unavailable(providerName: string, simulated: boolean, error: unknown, check: string): Normalized {
  logger.warn({ provider: providerName, check, error: error instanceof Error ? error.name : "unknown" }, "Screening provider call failed");
  return { outcome: "UNAVAILABLE", provider: providerName, simulated, providerReference: null, summary: "The provider could not be reached", details: {}, screenedAt: new Date() };
}

type Subject = {
  businessId: string | null;
  subjectType: "BUSINESS" | "BENEFICIAL_OWNER" | "WALLET" | "TRANSACTION";
  subjectId: string | null;
  subjectLabel: string;
  paymentId?: string | null;
  requestedByUserId: string | null;
};

async function store(db: Db, subject: Subject, checkType: "SANCTIONS" | "WALLET_RISK", result: Normalized) {
  return db.screeningResult.create({
    data: {
      businessId: subject.businessId,
      subjectType: subject.subjectType,
      subjectId: subject.subjectId,
      subjectLabel: subject.subjectLabel,
      paymentId: subject.paymentId ?? null,
      checkType,
      requestedByUserId: subject.requestedByUserId,
      ...result,
    },
  });
}

export async function runSanctionsCheck(
  subject: Subject,
  call: () => Promise<ComplianceCheckOutcome>,
  db: Db = prisma,
) {
  const provider = screeningProvider();
  let result: Normalized;
  try {
    result = fromCompliance(await call(), provider.name, provider.simulated);
  } catch (error) {
    result = unavailable(provider.name, provider.simulated, error, "sanctions");
  }
  return store(db, subject, "SANCTIONS", result);
}

export async function runWalletRiskCheck(subject: Subject, call: () => Promise<WalletRiskOutcome>, db: Db = prisma) {
  const provider = walletRiskProvider();
  let result: Normalized;
  try {
    result = fromWalletRisk(await call(), provider.name, provider.simulated);
  } catch (error) {
    result = unavailable(provider.name, provider.simulated, error, "wallet_risk");
  }
  return store(db, subject, "WALLET_RISK", result);
}

/** Screens the business and its current beneficial owners. Records each result; never decides anything. */
export async function screenBusinessAndOwners(businessId: string, actorUserId: string | null) {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { id: true, legalName: true, country: true, registrationNumber: true, owners: { where: { removedAt: null, isBeneficialOwner: true }, select: { id: true, fullName: true, countryOfResidence: true } } },
  });
  if (!business) throw new AppError(404, "NOT_FOUND", "Business not found");
  const provider = screeningProvider();
  const results = [
    await runSanctionsCheck(
      { businessId, subjectType: "BUSINESS", subjectId: businessId, subjectLabel: business.legalName, requestedByUserId: actorUserId },
      () => provider.screenBusiness({ businessId, name: business.legalName, country: business.country, registrationNumber: business.registrationNumber }),
    ),
  ];
  for (const owner of business.owners) {
    results.push(
      await runSanctionsCheck(
        { businessId, subjectType: "BENEFICIAL_OWNER", subjectId: owner.id, subjectLabel: owner.fullName, requestedByUserId: actorUserId },
        () => provider.screenBeneficialOwner({ ownerId: owner.id, fullName: owner.fullName, country: owner.countryOfResidence }),
      ),
    );
  }
  return results;
}

export async function screenWalletAddress(input: ScreenWalletInput, actorUserId: string | null, paymentId: string | null = null) {
  let businessId = input.businessId ?? null;
  if (!businessId) {
    const wallet = await prisma.wallet.findUnique({ where: { walletAddress_network: { walletAddress: input.walletAddress, network: input.network } }, select: { businessId: true } });
    businessId = wallet?.businessId ?? null;
  }
  const subject: Subject = { businessId, subjectType: paymentId ? "TRANSACTION" : "WALLET", subjectId: null, subjectLabel: input.walletAddress, paymentId, requestedByUserId: actorUserId };
  const sanctions = await runSanctionsCheck(subject, () => screeningProvider().screenWallet({ address: input.walletAddress, network: input.network }));
  const risk = await runWalletRiskCheck(subject, () => walletRiskProvider().assessWallet({ address: input.walletAddress, network: input.network }));
  return { businessId, results: [sanctions, risk] };
}

/** Latest acceptable-or-not screening per subject, for the payout gate. */
export function screeningAcceptable(row: { outcome: string; reviewDecision: string | null }): boolean {
  return row.outcome === "CLEAR" || row.reviewDecision === "FALSE_POSITIVE";
}

type Row = Prisma.ScreeningResultGetPayload<{ include: { business: { select: { businessName: true } }; reviewedBy: { select: { id: true; fullName: true } } } }>;

export function toScreeningRecord(row: Row): ScreeningResultRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.business?.businessName ?? null,
    subjectType: row.subjectType as ScreeningResultRecord["subjectType"],
    subjectLabel: row.subjectLabel,
    checkType: row.checkType as ScreeningResultRecord["checkType"],
    provider: row.provider,
    simulated: row.simulated,
    outcome: row.outcome as ScreeningResultRecord["outcome"],
    providerReference: row.providerReference,
    summary: row.summary,
    details: (row.details ?? {}) as Record<string, unknown>,
    screenedAt: row.screenedAt.toISOString(),
    reviewDecision: row.reviewDecision as ScreeningResultRecord["reviewDecision"],
    reviewReason: row.reviewReason,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}

const include = { business: { select: { businessName: true } }, reviewedBy: { select: { id: true, fullName: true } } } as const;

export async function listScreeningResults(query: ScreeningResultQuery, viewer: Reviewer, meta: RequestMeta) {
  const excluded = await memberBusinessIds(viewer.id);
  const rows = await prisma.screeningResult.findMany({
    where: {
      ...(query.businessId ? { businessId: query.businessId } : {}),
      ...(excluded.length > 0 ? { OR: [{ businessId: null }, { businessId: { notIn: excluded } }] } : {}),
      ...(query.outcome ? { outcome: query.outcome } : {}),
      ...(query.pendingReview === "true" ? { outcome: { in: ["POTENTIAL_MATCH", "INCONCLUSIVE"] }, reviewDecision: null } : {}),
      ...(query.from || query.to ? { screenedAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(query.to) } : {}) } } : {}),
    },
    include,
    orderBy: { screenedAt: "desc" },
    take: query.limit,
  });
  // Screening data is sensitive: record who looked, not what they saw.
  await prisma.auditLog.create({
    data: { actorUserId: viewer.id, action: "screening.results_viewed", entityType: "screening_result", metadata: { count: rows.length, businessId: query.businessId ?? null }, ipAddress: meta.ipAddress },
  });
  return rows.map(toScreeningRecord);
}

export async function reviewScreeningResult(
  id: string,
  input: { decision: "CONFIRMED_MATCH" | "FALSE_POSITIVE"; reason: string },
  reviewer: Reviewer,
  meta: RequestMeta,
) {
  const row = await prisma.screeningResult.findUnique({ where: { id }, select: { id: true, businessId: true, outcome: true, reviewDecision: true } });
  if (!row) throw new AppError(404, "NOT_FOUND", "Screening result not found");
  await assertNoConflict(reviewer.id, row.businessId);
  if (row.outcome !== "POTENTIAL_MATCH" && row.outcome !== "INCONCLUSIVE") {
    throw new AppError(409, "NOTHING_TO_REVIEW", "Only potential matches and inconclusive results need a review decision");
  }
  const updated = await prisma.$transaction(async (tx) => {
    const moved = await tx.screeningResult.updateMany({
      where: { id, reviewDecision: null },
      data: { reviewDecision: input.decision, reviewReason: input.reason, reviewedByUserId: reviewer.id, reviewedAt: new Date() },
    });
    if (moved.count === 0) throw new AppError(409, "ALREADY_REVIEWED", "This result already has a review decision");
    await tx.auditLog.create({
      data: { actorUserId: reviewer.id, action: "screening.reviewed", entityType: "screening_result", entityId: id, metadata: { businessId: row.businessId, decision: input.decision }, ipAddress: meta.ipAddress },
    });
    return tx.screeningResult.findUniqueOrThrow({ where: { id }, include });
  });
  return toScreeningRecord(updated);
}
