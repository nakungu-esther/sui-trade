import { createHash } from "node:crypto";
import {
  FULL_OWNERSHIP_BASIS_POINTS,
  merchantEditableStatuses,
  onboardingCountry,
  requiredDocumentsFor,
} from "@suitrade/shared";
import type { BusinessVerificationStatus, DocumentCategory } from "@suitrade/shared";
import type {
  BusinessOwnerProfile,
  OnboardingProfile,
  OnboardingStatus,
  ProviderSessionProfile,
  VerificationEventEntry,
} from "@suitrade/types";
import type { BusinessOwnerInput, OnboardingProfileInput, UpdateBusinessOwnerInput } from "@suitrade/validation";
import { getDocumentStorage, reservePrivateDocument } from "../../lib/document-storage";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { logger } from "../../lib/logger";
import { scanDocument } from "../../lib/malware-scanner";
import { prisma } from "../../lib/prisma";
import type { TransactionClient } from "../../lib/prisma";
import { verificationProvider } from "../../lib/verification/provider";
import { toDocumentProfile } from "../businesses/business.presenter";
import {
  contentMatchesType,
  documentSelect,
  MAX_DOCUMENT_BYTES,
  transitionVerification,
} from "../businesses/verification.service";
import { merchantReadiness } from "./readiness.service";

type Viewer = { id: string; platformRole: string };
type Access = { role: "OWNER" | "ADMINISTRATOR" | null; reviewer: boolean };

/**
 * Onboarding data includes personal details of owners and identity documents, so only the
 * business owner, its administrators and platform administrators (reviewers) can read it, and
 * only the owner and administrators can change it. Unknown or foreign businesses look the same: 404.
 */
export async function onboardingAccess(businessId: string, user: Viewer, mode: "read" | "write"): Promise<Access> {
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId: user.id } },
    select: { role: true },
  });
  const role = member?.role === "OWNER" || member?.role === "ADMINISTRATOR" ? member.role : null;
  const reviewer = user.platformRole === "PLATFORM_ADMIN";
  if (role) return { role, reviewer };
  if (mode === "read" && reviewer) {
    const exists = await prisma.business.findUnique({ where: { id: businessId }, select: { id: true } });
    if (exists) return { role: null, reviewer };
  }
  if (member) throw new AppError(403, "FORBIDDEN", "Only the business owner or an administrator can manage onboarding");
  throw new AppError(404, "NOT_FOUND", "Business not found");
}

const PROFILE_REQUIRED: Array<[keyof OnboardingProfile, string]> = [
  ["businessName", "Business name"],
  ["legalName", "Registered legal name"],
  ["businessType", "Business type"],
  ["industry", "Industry"],
  ["country", "Country of registration"],
  ["operatingCountries", "Countries of operation"],
  ["businessAddress", "Business address"],
  ["city", "City"],
  ["contactEmail", "Contact email"],
  ["contactPhone", "Contact phone"],
  ["expectedMonthlyVolume", "Expected monthly volume"],
  ["mainActivities", "Main business activities"],
];

type BusinessRow = Awaited<ReturnType<typeof loadBusiness>>;

async function loadBusiness(businessId: string, db: TransactionClient | typeof prisma = prisma) {
  const business = await db.business.findUnique({ where: { id: businessId } });
  if (!business) throw new AppError(404, "NOT_FOUND", "Business not found");
  return business;
}

function toProfile(business: NonNullable<BusinessRow>): OnboardingProfile {
  return {
    businessName: business.businessName,
    legalName: business.legalName,
    tradingName: business.tradingName,
    registrationNumber: business.registrationNumber,
    businessType: business.businessType,
    industry: business.industry,
    country: business.country.trim(),
    operatingCountries: business.operatingCountries.map((code) => code.trim()),
    businessAddress: business.addressLine,
    city: business.city,
    contactEmail: business.email,
    contactPhone: business.phone,
    website: business.website,
    description: business.description,
    expectedMonthlyVolume: business.expectedMonthlyVolume,
    mainActivities: business.mainActivities,
  };
}

export function missingProfileFields(profile: OnboardingProfile): string[] {
  const missing = PROFILE_REQUIRED.filter(([field]) => {
    const value = profile[field];
    return Array.isArray(value) ? value.length === 0 : value === null || value === "";
  }).map(([, label]) => label);
  if (!onboardingCountry(profile.country)) missing.push("A country where onboarding is available");
  return missing;
}

function toOwner(owner: {
  id: string;
  fullName: string;
  roles: string[];
  ownershipBasisPoints: number | null;
  countryOfResidence: string | null;
  isBeneficialOwner: boolean;
  createdAt: Date;
  updatedAt: Date;
}): BusinessOwnerProfile {
  return {
    id: owner.id,
    fullName: owner.fullName,
    roles: owner.roles,
    ownershipBasisPoints: owner.ownershipBasisPoints,
    countryOfResidence: owner.countryOfResidence?.trim() ?? null,
    isBeneficialOwner: owner.isBeneficialOwner,
    createdAt: owner.createdAt.toISOString(),
    updatedAt: owner.updatedAt.toISOString(),
  };
}

/** Draft documents plus those attached to the latest submission, unless that one was rejected. */
async function activeDocuments(businessId: string) {
  const latest = await prisma.businessVerification.findFirst({
    where: { businessId },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true },
  });
  const attached = latest && latest.status !== "REJECTED" ? [{ verificationId: latest.id }] : [];
  return prisma.verificationDocument.findMany({
    where: { businessId, OR: [{ verificationId: null }, ...attached] },
    orderBy: { createdAt: "asc" },
    select: documentSelect,
  });
}

function usableDocument(document: { uploadedAt: Date | null; scanStatus: string }): boolean {
  return document.uploadedAt !== null && document.scanStatus !== "INFECTED" && document.scanStatus !== "FAILED";
}

export async function getOnboardingStatus(businessId: string, user: Viewer): Promise<OnboardingStatus> {
  await onboardingAccess(businessId, user, "read");
  const [business, documents, owners, latest, sessions, viewer] = await Promise.all([
    loadBusiness(businessId),
    activeDocuments(businessId),
    prisma.businessOwner.findMany({ where: { businessId, removedAt: null }, orderBy: { createdAt: "asc" } }),
    prisma.businessVerification.findFirst({
      where: { businessId },
      orderBy: { createdAt: "desc" },
      select: { rejectionReason: true, requestedInformation: true, status: true },
    }),
    prisma.verificationProviderSession.findMany({ where: { businessId }, orderBy: { createdAt: "desc" }, take: 5 }),
    prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerifiedAt: true } }),
  ]);
  const profile = toProfile(business);
  const required = requiredDocumentsFor(profile.country);
  const present = new Set(documents.filter(usableDocument).map((document) => document.category));
  const readiness = await merchantReadiness(businessId, user.id);
  return {
    businessId,
    verificationStatus: business.verificationStatus,
    editable: merchantEditableStatuses.includes(business.verificationStatus),
    emailVerified: viewer.emailVerifiedAt !== null,
    profile,
    missingProfileFields: missingProfileFields(profile),
    requiredDocuments: [...required],
    missingDocuments: required.filter((category) => !present.has(category)),
    documents: documents.map(toDocumentProfile),
    owners: owners.map(toOwner),
    ownershipBasisPointsTotal: owners.reduce((sum, owner) => sum + (owner.ownershipBasisPoints ?? 0), 0),
    rejectionReason: latest?.status === "REJECTED" ? latest.rejectionReason : null,
    requestedInformation: latest?.status === "REQUIRES_MORE_INFORMATION" ? latest.requestedInformation : null,
    providerSessions: sessions.map(
      (session): ProviderSessionProfile => ({
        id: session.id,
        provider: session.provider,
        status: session.status,
        simulated: session.simulated,
        resultSummary: session.resultSummary,
        createdAt: session.createdAt.toISOString(),
      }),
    ),
    readiness,
  };
}

/** Refuses edits while a review is open or after approval, and moves a fresh draft to IN_PROGRESS. */
async function beginEdit(tx: TransactionClient, businessId: string, userId: string, meta: RequestMeta): Promise<BusinessVerificationStatus> {
  const business = await tx.business.findUnique({ where: { id: businessId }, select: { verificationStatus: true } });
  if (!business) throw new AppError(404, "NOT_FOUND", "Business not found");
  const status = business.verificationStatus;
  if (!merchantEditableStatuses.includes(status)) {
    throw new AppError(
      409,
      "VERIFICATION_LOCKED",
      status === "APPROVED"
        ? "This business is approved. Its verified details cannot be changed here."
        : "Onboarding details cannot change while the verification is being reviewed",
    );
  }
  if (status === "NOT_STARTED" || status === "REJECTED") {
    await transitionVerification(tx, {
      businessId,
      verificationId: null,
      from: status,
      to: "IN_PROGRESS",
      actorType: "MERCHANT",
      actorUserId: userId,
      action: "business.onboarding_started",
      ipAddress: meta.ipAddress,
    });
    return "IN_PROGRESS";
  }
  return status;
}

export async function updateOnboardingProfile(input: OnboardingProfileInput, user: Viewer, meta: RequestMeta) {
  const { businessId, ...fields } = input;
  await onboardingAccess(businessId, user, "write");
  if (fields.country !== undefined && !onboardingCountry(fields.country)) {
    throw new AppError(422, "COUNTRY_NOT_SUPPORTED", "Onboarding is not available for that country yet");
  }
  const changed = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  try {
    await prisma.$transaction(async (tx) => {
      await beginEdit(tx, businessId, user.id, meta);
      await tx.business.update({
        where: { id: businessId },
        data: {
          ...(fields.businessName !== undefined ? { businessName: fields.businessName } : {}),
          ...(fields.legalName !== undefined ? { legalName: fields.legalName } : {}),
          ...(fields.tradingName !== undefined ? { tradingName: fields.tradingName } : {}),
          ...(fields.registrationNumber !== undefined ? { registrationNumber: fields.registrationNumber } : {}),
          ...(fields.businessType !== undefined ? { businessType: fields.businessType } : {}),
          ...(fields.industry !== undefined ? { industry: fields.industry } : {}),
          ...(fields.country !== undefined ? { country: fields.country } : {}),
          ...(fields.operatingCountries !== undefined ? { operatingCountries: fields.operatingCountries } : {}),
          ...(fields.businessAddress !== undefined ? { addressLine: fields.businessAddress } : {}),
          ...(fields.city !== undefined ? { city: fields.city } : {}),
          ...(fields.contactEmail !== undefined ? { email: fields.contactEmail } : {}),
          ...(fields.contactPhone !== undefined ? { phone: fields.contactPhone } : {}),
          ...(fields.website !== undefined ? { website: fields.website } : {}),
          ...(fields.description !== undefined ? { description: fields.description } : {}),
          ...(fields.expectedMonthlyVolume !== undefined ? { expectedMonthlyVolume: fields.expectedMonthlyVolume } : {}),
          ...(fields.mainActivities !== undefined ? { mainActivities: fields.mainActivities } : {}),
        },
      });
      // Field names only: values can be personal data.
      await tx.auditLog.create({
        data: {
          actorUserId: user.id,
          action: "business.onboarding_profile_updated",
          entityType: "business",
          entityId: businessId,
          metadata: { fields: changed },
          ipAddress: meta.ipAddress,
        },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "REGISTRATION_IN_USE", "A business with this registration number already exists");
    }
    throw error;
  }
  return getOnboardingStatus(businessId, user);
}

function safeFileName(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop()?.replaceAll("\u0000", "") ?? "document";
  return base.slice(0, 180) || "document";
}

export async function uploadOnboardingDocument(
  input: { businessId: string; category: DocumentCategory; fileName: string; contentType: string; bytes: Uint8Array },
  user: Viewer,
  meta: RequestMeta,
) {
  await onboardingAccess(input.businessId, user, "write");
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw new AppError(413, "DOCUMENT_SIZE", "Documents must be between 1 byte and 5 MB");
  }
  if (!contentMatchesType(input.bytes, input.contentType)) {
    throw new AppError(415, "DOCUMENT_TYPE", "The file does not match the declared document type");
  }
  const business = await prisma.business.findUnique({ where: { id: input.businessId }, select: { verificationStatus: true } });
  if (!business || !merchantEditableStatuses.includes(business.verificationStatus)) {
    throw new AppError(409, "VERIFICATION_LOCKED", "Documents cannot be added while the verification is being reviewed");
  }
  const draftCount = await prisma.verificationDocument.count({ where: { businessId: input.businessId, verificationId: null } });
  if (draftCount >= 20) throw new AppError(409, "TOO_MANY_DOCUMENTS", "Remove a document before adding another");

  const scanStatus = await scanDocument(input.bytes, input.contentType);
  if (scanStatus === "INFECTED" || scanStatus === "FAILED") {
    await prisma.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "verification.document_refused",
        entityType: "business",
        entityId: input.businessId,
        metadata: { businessId: input.businessId, scanStatus },
        ipAddress: meta.ipAddress,
      },
    });
    throw new AppError(
      422,
      "DOCUMENT_REFUSED",
      scanStatus === "INFECTED" ? "The file was refused by the malware scanner" : "The file could not be scanned. Try again.",
    );
  }
  const { storageKey } = reservePrivateDocument();
  const digest = createHash("sha256").update(input.bytes).digest("hex");
  await getDocumentStorage().put(storageKey, input.bytes, input.contentType);
  try {
    const document = await prisma.$transaction(async (tx) => {
      await beginEdit(tx, input.businessId, user.id, meta);
      const created = await tx.verificationDocument.create({
        data: {
          businessId: input.businessId,
          category: input.category,
          scanStatus,
          uploadedByUserId: user.id,
          fileName: safeFileName(input.fileName),
          contentType: input.contentType,
          storageKey,
          sizeBytes: input.bytes.byteLength,
          sha256: digest,
          uploadedAt: new Date(),
        },
        select: documentSelect,
      });
      await tx.auditLog.create({
        data: {
          actorUserId: user.id,
          action: "verification.document_uploaded",
          entityType: "verification_document",
          entityId: created.id,
          metadata: { businessId: input.businessId, category: input.category, sizeBytes: input.bytes.byteLength, scanStatus },
          ipAddress: meta.ipAddress,
        },
      });
      return created;
    });
    return toDocumentProfile(document);
  } catch (error) {
    // The record was not saved, so the stored file would be unreachable. Remove it.
    await getDocumentStorage()
      .delete(storageKey)
      .catch(() => undefined);
    throw error;
  }
}

export async function listOnboardingDocuments(businessId: string, user: Viewer) {
  await onboardingAccess(businessId, user, "read");
  return (await activeDocuments(businessId)).map(toDocumentProfile);
}

/** Only drafts can be deleted. Submitted documents are part of the review record and are kept. */
export async function deleteOnboardingDocument(businessId: string, documentId: string, user: Viewer, meta: RequestMeta) {
  await onboardingAccess(businessId, user, "write");
  const document = await prisma.verificationDocument.findFirst({
    where: { id: documentId, businessId },
    select: { id: true, verificationId: true, storageKey: true, category: true },
  });
  if (!document) throw new AppError(404, "NOT_FOUND", "Document not found");
  if (document.verificationId) {
    throw new AppError(409, "DOCUMENT_SUBMITTED", "Submitted documents are kept with the review and cannot be deleted");
  }
  await prisma.$transaction(async (tx) => {
    await beginEdit(tx, businessId, user.id, meta);
    await tx.verificationDocument.delete({ where: { id: document.id } });
    await tx.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "verification.document_deleted",
        entityType: "verification_document",
        entityId: document.id,
        metadata: { businessId, category: document.category },
        ipAddress: meta.ipAddress,
      },
    });
  });
  await getDocumentStorage()
    .delete(document.storageKey)
    .catch((error: unknown) => logger.warn({ err: error }, "draft document file not removed"));
}

export async function listOwners(businessId: string, user: Viewer) {
  await onboardingAccess(businessId, user, "read");
  const owners = await prisma.businessOwner.findMany({ where: { businessId, removedAt: null }, orderBy: { createdAt: "asc" } });
  return owners.map(toOwner);
}

async function assertOwnershipTotal(tx: TransactionClient, businessId: string, excludeOwnerId: string | null, adding: number | null | undefined) {
  const others = await tx.businessOwner.findMany({
    where: { businessId, removedAt: null, ...(excludeOwnerId ? { id: { not: excludeOwnerId } } : {}) },
    select: { ownershipBasisPoints: true },
  });
  const total = others.reduce((sum, owner) => sum + (owner.ownershipBasisPoints ?? 0), 0) + (adding ?? 0);
  if (total > FULL_OWNERSHIP_BASIS_POINTS) {
    throw new AppError(422, "OWNERSHIP_EXCEEDS_TOTAL", "Ownership across all owners cannot exceed 100 %");
  }
}

function ownerSnapshot(owner: { fullName: string; roles: string[]; ownershipBasisPoints: number | null; countryOfResidence: string | null; isBeneficialOwner: boolean }) {
  return {
    fullName: owner.fullName,
    roles: owner.roles,
    ownershipBasisPoints: owner.ownershipBasisPoints,
    countryOfResidence: owner.countryOfResidence?.trim() ?? null,
    isBeneficialOwner: owner.isBeneficialOwner,
  };
}

export async function addOwner(input: BusinessOwnerInput, user: Viewer, meta: RequestMeta) {
  const { businessId, ...fields } = input;
  await onboardingAccess(businessId, user, "write");
  const owner = await prisma.$transaction(async (tx) => {
    await beginEdit(tx, businessId, user.id, meta);
    // Serialise owner changes per business so two requests cannot together pass 100 %.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`owners:${businessId}`}))`;
    const count = await tx.businessOwner.count({ where: { businessId, removedAt: null } });
    if (count >= 25) throw new AppError(409, "TOO_MANY_OWNERS", "A business can list at most 25 owners and directors");
    await assertOwnershipTotal(tx, businessId, null, fields.ownershipBasisPoints);
    const created = await tx.businessOwner.create({
      data: {
        businessId,
        fullName: fields.fullName,
        roles: fields.roles,
        ownershipBasisPoints: fields.ownershipBasisPoints ?? null,
        countryOfResidence: fields.countryOfResidence ?? null,
        isBeneficialOwner: fields.isBeneficialOwner ?? false,
        createdByUserId: user.id,
      },
    });
    await tx.businessOwnerHistory.create({
      data: { ownerId: created.id, businessId, action: "CREATED", snapshot: ownerSnapshot(created), actorUserId: user.id },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "business.owner_added",
        entityType: "business_owner",
        entityId: created.id,
        metadata: { businessId },
        ipAddress: meta.ipAddress,
      },
    });
    return created;
  });
  return toOwner(owner);
}

export async function updateOwner(ownerId: string, input: UpdateBusinessOwnerInput, user: Viewer, meta: RequestMeta) {
  const { businessId, ...fields } = input;
  await onboardingAccess(businessId, user, "write");
  const owner = await prisma.$transaction(async (tx) => {
    await beginEdit(tx, businessId, user.id, meta);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`owners:${businessId}`}))`;
    const existing = await tx.businessOwner.findFirst({ where: { id: ownerId, businessId, removedAt: null } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Owner not found");
    const nextBasisPoints = fields.ownershipBasisPoints === undefined ? existing.ownershipBasisPoints : fields.ownershipBasisPoints;
    await assertOwnershipTotal(tx, businessId, ownerId, nextBasisPoints);
    const updated = await tx.businessOwner.update({
      where: { id: ownerId },
      data: {
        ...(fields.fullName !== undefined ? { fullName: fields.fullName } : {}),
        ...(fields.roles !== undefined ? { roles: fields.roles } : {}),
        ...(fields.ownershipBasisPoints !== undefined ? { ownershipBasisPoints: fields.ownershipBasisPoints } : {}),
        ...(fields.countryOfResidence !== undefined ? { countryOfResidence: fields.countryOfResidence } : {}),
        ...(fields.isBeneficialOwner !== undefined ? { isBeneficialOwner: fields.isBeneficialOwner } : {}),
      },
    });
    await tx.businessOwnerHistory.create({
      data: { ownerId, businessId, action: "UPDATED", snapshot: ownerSnapshot(updated), actorUserId: user.id },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "business.owner_updated",
        entityType: "business_owner",
        entityId: ownerId,
        metadata: { businessId, fields: Object.keys(fields).filter((key) => fields[key as keyof typeof fields] !== undefined) },
        ipAddress: meta.ipAddress,
      },
    });
    return updated;
  });
  return toOwner(owner);
}

/** Owners are marked removed, not deleted, so the history of who was declared stays intact. */
export async function removeOwner(businessId: string, ownerId: string, user: Viewer, meta: RequestMeta) {
  await onboardingAccess(businessId, user, "write");
  await prisma.$transaction(async (tx) => {
    await beginEdit(tx, businessId, user.id, meta);
    const existing = await tx.businessOwner.findFirst({ where: { id: ownerId, businessId, removedAt: null } });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Owner not found");
    await tx.businessOwner.update({ where: { id: ownerId }, data: { removedAt: new Date() } });
    await tx.businessOwnerHistory.create({
      data: { ownerId, businessId, action: "REMOVED", snapshot: ownerSnapshot(existing), actorUserId: user.id },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "business.owner_removed",
        entityType: "business_owner",
        entityId: ownerId,
        metadata: { businessId },
        ipAddress: meta.ipAddress,
      },
    });
  });
}

/**
 * Sends the onboarding data for manual review. Submission never approves anything: only a
 * platform administrator can, and only after review.
 */
export async function submitOnboarding(businessId: string, user: Viewer, meta: RequestMeta) {
  await onboardingAccess(businessId, user, "write");
  const status = await getOnboardingStatus(businessId, user);
  const problems: string[] = [];
  if (!status.emailVerified) problems.push("Confirm your email address");
  problems.push(...status.missingProfileFields.map((field) => `Add: ${field}`));
  problems.push(...status.missingDocuments.map((category) => `Upload: ${category}`));
  if (status.owners.length === 0) problems.push("List at least one owner, director or signatory");
  if (problems.length > 0) {
    throw new AppError(422, "ONBOARDING_INCOMPLETE", "Onboarding is not complete", { problems });
  }
  const from = status.verificationStatus;
  if (from !== "IN_PROGRESS" && from !== "REQUIRES_MORE_INFORMATION") {
    throw new AppError(409, "VERIFICATION_LOCKED", "This business cannot be submitted in its current state");
  }
  const profile = status.profile;
  const snapshot = {
    registrationNumber: profile.registrationNumber,
    businessAddress: profile.businessAddress ?? "",
    contactEmail: profile.contactEmail ?? "",
    contactPhone: profile.contactPhone ?? "",
    website: profile.website,
    description: profile.description,
  };
  const verificationId = await prisma.$transaction(async (tx) => {
    const reopened =
      from === "REQUIRES_MORE_INFORMATION"
        ? await tx.businessVerification.findFirst({
            where: { businessId, status: "REQUIRES_MORE_INFORMATION" },
            orderBy: { createdAt: "desc" },
            select: { id: true },
          })
        : null;
    const verification = reopened
      ? await tx.businessVerification.update({
          where: { id: reopened.id },
          data: { ...snapshot, status: "SUBMITTED", submittedByUserId: user.id },
          select: { id: true },
        })
      : await tx.businessVerification.create({
          data: { businessId, ...snapshot, status: "SUBMITTED", submittedByUserId: user.id },
          select: { id: true },
        });
    const attached = await tx.verificationDocument.updateMany({
      where: { businessId, verificationId: null },
      data: { verificationId: verification.id },
    });
    await transitionVerification(tx, {
      businessId,
      verificationId: verification.id,
      from,
      to: "SUBMITTED",
      actorType: "MERCHANT",
      actorUserId: user.id,
      action: "business.verification_submitted",
      note: reopened ? "Resubmitted with more information" : null,
      metadata: { documentsAttached: attached.count, ownerCount: status.owners.length },
      ipAddress: meta.ipAddress,
    });
    return verification.id;
  });
  await startProviderSession(businessId, profile, meta);
  return { verificationId, status: await getOnboardingStatus(businessId, user) };
}

/** Starts a provider session when one is configured. A failure is recorded and leaves manual review in place. */
async function startProviderSession(businessId: string, profile: OnboardingProfile, meta: RequestMeta) {
  const provider = verificationProvider();
  if (!provider) return;
  try {
    const created = await provider.createVerificationSession({
      businessId,
      legalName: profile.legalName,
      country: profile.country,
      registrationNumber: profile.registrationNumber,
    });
    const submitted = await provider.submitVerification(created.externalReference);
    await prisma.$transaction(async (tx) => {
      const session = await tx.verificationProviderSession.create({
        data: {
          businessId,
          provider: provider.name,
          externalReference: created.externalReference,
          status: submitted.status,
          simulated: provider.simulated,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: null,
          action: "verification.provider_session_started",
          entityType: "verification_provider_session",
          entityId: session.id,
          metadata: { businessId, provider: provider.name, simulated: provider.simulated },
          ipAddress: meta.ipAddress,
        },
      });
    });
  } catch (error) {
    logger.error({ err: error, businessId }, "verification provider session failed");
    await prisma.auditLog.create({
      data: {
        actorUserId: null,
        action: "verification.provider_session_failed",
        entityType: "business",
        entityId: businessId,
        metadata: { businessId, provider: provider.name },
        ipAddress: meta.ipAddress,
      },
    });
  }
}

export async function verificationHistory(businessId: string, user: Viewer): Promise<VerificationEventEntry[]> {
  await onboardingAccess(businessId, user, "read");
  const events = await prisma.businessVerificationEvent.findMany({
    where: { businessId },
    orderBy: { createdAt: "asc" },
    select: { id: true, fromStatus: true, toStatus: true, actorType: true, note: true, createdAt: true },
  });
  return events.map((event) => ({
    id: event.id,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorType: event.actorType as VerificationEventEntry["actorType"],
    note: event.note,
    createdAt: event.createdAt.toISOString(),
  }));
}
