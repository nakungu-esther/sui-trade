import { canTransitionVerification, reviewableStatuses } from "@suitrade/shared";
import type { BusinessVerificationStatus } from "@suitrade/shared";
import { identityProvider, screeningProvider } from "../../lib/compliance/providers";
import { getDocumentStorage } from "../../lib/document-storage";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import type { TransactionClient } from "../../lib/prisma";
import { toVerificationProfile } from "./business.presenter";

export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

export const documentSelect = {
  id: true,
  fileName: true,
  contentType: true,
  category: true,
  scanStatus: true,
  sizeBytes: true,
  uploadedAt: true,
  verificationId: true,
} as const;

export const submissionSelect = {
  id: true,
  registrationNumber: true,
  businessAddress: true,
  contactEmail: true,
  contactPhone: true,
  website: true,
  description: true,
  rejectionReason: true,
  requestedInformation: true,
  reviewedAt: true,
  reviewerUserId: true,
  createdAt: true,
  documents: { select: documentSelect },
} as const;

export type VerificationActor = "MERCHANT" | "REVIEWER" | "PROVIDER" | "SYSTEM";

/**
 * The only way the verification status changes. Checks the state machine, updates the business
 * only if its status is still `from` (so concurrent requests cannot both win), and writes a
 * history event and an audit row in the same transaction.
 */
export async function transitionVerification(
  tx: TransactionClient,
  input: {
    businessId: string;
    verificationId: string | null;
    from: BusinessVerificationStatus;
    to: BusinessVerificationStatus;
    actorType: VerificationActor;
    actorUserId: string | null;
    action: string;
    note?: string | null;
    metadata?: Record<string, unknown>;
    ipAddress: string | null;
  },
): Promise<void> {
  if (!canTransitionVerification(input.from, input.to)) {
    throw new AppError(409, "INVALID_VERIFICATION_TRANSITION", `Verification cannot move from ${input.from} to ${input.to}`);
  }
  const moved = await tx.business.updateMany({
    where: { id: input.businessId, verificationStatus: input.from },
    data: { verificationStatus: input.to },
  });
  if (moved.count === 0) {
    throw new AppError(409, "VERIFICATION_CHANGED", "The verification status changed. Reload and try again.");
  }
  await tx.businessVerificationEvent.create({
    data: {
      businessId: input.businessId,
      verificationId: input.verificationId,
      fromStatus: input.from,
      toStatus: input.to,
      actorType: input.actorType,
      actorUserId: input.actorUserId,
      note: input.note ?? null,
    },
  });
  await tx.auditLog.create({
    data: {
      actorUserId: input.actorUserId,
      action: input.action,
      entityType: input.verificationId ? "business_verification" : "business",
      entityId: input.verificationId ?? input.businessId,
      metadata: { businessId: input.businessId, from: input.from, to: input.to, ...input.metadata },
      ipAddress: input.ipAddress,
    },
  });
}

export async function getVerification(businessId: string, user: { id: string; platformRole: string }) {
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId: user.id } },
    select: { id: true },
  });
  if (!member && user.platformRole !== "PLATFORM_ADMIN") {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
  }
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { verificationStatus: true },
  });
  if (!business) throw new AppError(404, "NOT_FOUND", "Business not found");
  const submission = await prisma.businessVerification.findFirst({
    where: { businessId },
    orderBy: { createdAt: "desc" },
    select: submissionSelect,
  });
  return toVerificationProfile({ status: business.verificationStatus, submission });
}

export async function listPendingVerifications() {
  const rows = await prisma.businessVerification.findMany({
    where: { status: { in: [...reviewableStatuses] } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      businessId: true,
      status: true,
      createdAt: true,
      business: { select: { businessName: true, country: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    businessId: row.businessId,
    businessName: row.business.businessName,
    country: row.business.country.trim(),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** Loads the open submission and refuses reviewers who belong to the business they would review. */
async function openReview(businessId: string, reviewerId: string) {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { verificationStatus: true, businessName: true, legalName: true, country: true, registrationNumber: true },
  });
  if (!business) throw new AppError(404, "NOT_FOUND", "Business not found");
  if (!reviewableStatuses.includes(business.verificationStatus)) {
    throw new AppError(409, "VERIFICATION_NOT_PENDING", "There is no verification waiting for review");
  }
  const membership = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId: reviewerId } },
    select: { id: true },
  });
  if (membership) throw new AppError(403, "REVIEWER_CONFLICT", "You cannot review a business you belong to");
  const current = await prisma.businessVerification.findFirst({
    where: { businessId, status: business.verificationStatus },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!current) throw new AppError(409, "VERIFICATION_NOT_PENDING", "There is no verification waiting for review");
  return { business, current };
}

async function decide(
  businessId: string,
  reviewerId: string,
  to: BusinessVerificationStatus,
  options: {
    action: string;
    note?: string | null;
    data: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    meta: RequestMeta;
    review: Awaited<ReturnType<typeof openReview>>;
  },
) {
  const { business, current } = options.review;
  const submission = await prisma.$transaction(async (tx) => {
    const updated = await tx.businessVerification.update({
      where: { id: current.id },
      data: { status: to, reviewerUserId: reviewerId, ...options.data },
      select: submissionSelect,
    });
    await transitionVerification(tx, {
      businessId,
      verificationId: current.id,
      from: business.verificationStatus,
      to,
      actorType: "REVIEWER",
      actorUserId: reviewerId,
      action: options.action,
      note: options.note ?? null,
      metadata: options.metadata,
      ipAddress: options.meta.ipAddress,
    });
    return updated;
  });
  return toVerificationProfile({ status: to, submission });
}

export async function startReview(businessId: string, reviewerId: string, meta: RequestMeta) {
  const review = await openReview(businessId, reviewerId);
  if (review.business.verificationStatus !== "SUBMITTED") {
    throw new AppError(409, "REVIEW_ALREADY_STARTED", "This verification is already under review");
  }
  return decide(businessId, reviewerId, "UNDER_REVIEW", {
    action: "business.verification_review_started",
    data: { reviewStartedAt: new Date() },
    meta,
    review,
  });
}

export async function approveVerification(businessId: string, reviewerId: string, meta: RequestMeta) {
  const review = await openReview(businessId, reviewerId);
  const { business } = review;
  // Automated checks run when a provider is configured. Without one they report not_performed and
  // the audit row says so: a manual approval is never recorded as screened.
  const [identity, screening] = await Promise.all([
    identityProvider().verifyBusiness({
      businessId,
      name: business.legalName,
      country: business.country,
      registrationNumber: business.registrationNumber,
    }),
    screeningProvider().screenBusiness({
      businessId,
      name: business.legalName,
      country: business.country,
      registrationNumber: business.registrationNumber,
    }),
  ]);
  // A potential match or an inconclusive answer needs a person to look at it first.
  const needsReview = (status: string) => status === "review_required" || status === "inconclusive";
  if (needsReview(identity.status) || needsReview(screening.status)) {
    throw new AppError(409, "COMPLIANCE_REVIEW_REQUIRED", "An automated check needs review before this business can be approved");
  }
  const sessions = await prisma.verificationProviderSession.findMany({
    where: { businessId },
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { provider: true, status: true, simulated: true },
  });
  const automatedChecks = {
    identity: identity.status,
    sanctionsScreening: screening.status,
    // A simulated provider's "clear" is never recorded as if a real screening happened.
    sanctionsScreeningSimulated: screening.status === "not_performed" ? false : screening.simulated === true,
    providerSession: sessions[0] ?? null,
  };
  return decide(businessId, reviewerId, "APPROVED", {
    action: "business.verification_approved",
    note: "Approved after manual review",
    data: { reviewedAt: new Date(), rejectionReason: null, requestedInformation: null },
    metadata: { automatedChecks },
    meta,
    review,
  });
}

export async function rejectVerification(businessId: string, reviewerId: string, reason: string, meta: RequestMeta) {
  const review = await openReview(businessId, reviewerId);
  return decide(businessId, reviewerId, "REJECTED", {
    action: "business.verification_rejected",
    note: reason,
    data: { reviewedAt: new Date(), rejectionReason: reason },
    meta,
    review,
  });
}

export async function requestMoreInformation(businessId: string, reviewerId: string, message: string, meta: RequestMeta) {
  const review = await openReview(businessId, reviewerId);
  return decide(businessId, reviewerId, "REQUIRES_MORE_INFORMATION", {
    action: "business.verification_information_requested",
    note: message,
    data: { reviewedAt: new Date(), requestedInformation: message },
    meta,
    review,
  });
}

/** Checks the leading bytes, so a renamed file cannot pass as a PDF or image. */
export function contentMatchesType(bytes: Uint8Array, contentType: string): boolean {
  const starts = (...signature: number[]) => signature.every((value, index) => bytes[index] === value);
  if (contentType === "application/pdf") return starts(0x25, 0x50, 0x44, 0x46, 0x2d);
  if (contentType === "image/png") return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (contentType === "image/jpeg") return starts(0xff, 0xd8, 0xff);
  return false;
}

/** Owners, administrators and platform administrators can read a document. Every read is audited. */
export async function readVerificationDocument(
  businessId: string,
  documentId: string,
  user: { id: string; platformRole: string },
  meta: RequestMeta,
) {
  const isAdmin = user.platformRole === "PLATFORM_ADMIN";
  if (!isAdmin) {
    const member = await prisma.businessMember.findUnique({
      where: { businessId_userId: { businessId, userId: user.id } },
      select: { role: true },
    });
    if (member?.role !== "OWNER" && member?.role !== "ADMINISTRATOR") throw new AppError(404, "NOT_FOUND", "Document not found");
  }
  const document = await prisma.verificationDocument.findFirst({
    where: { id: documentId, businessId, uploadedAt: { not: null }, scanStatus: { not: "INFECTED" } },
    select: { id: true, fileName: true, storageKey: true },
  });
  if (!document) throw new AppError(404, "NOT_FOUND", "Document not found");
  const stored = await getDocumentStorage().get(document.storageKey);
  if (!stored) throw new AppError(404, "NOT_FOUND", "Document not found");
  await prisma.auditLog.create({
    data: {
      actorUserId: user.id,
      action: "verification.document_read",
      entityType: "verification_document",
      entityId: document.id,
      metadata: { businessId },
      ipAddress: meta.ipAddress,
    },
  });
  return { fileName: document.fileName, contentType: stored.contentType, bytes: stored.bytes };
}
