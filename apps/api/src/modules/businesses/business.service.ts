import { merchantEditableStatuses } from "@suitrade/shared";
import type { BusinessRole } from "@suitrade/shared";
import type { CreateBusinessInput, UpdateBusinessInput } from "@suitrade/validation";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { toBusinessProfile } from "./business.presenter";

export async function createBusiness(userId: string, input: CreateBusinessInput, meta: RequestMeta) {
  try {
    const business = await prisma.$transaction(async (tx) => {
      const created = await tx.business.create({
        data: {
          ownerId: userId,
          businessName: input.businessName,
          legalName: input.businessName,
          registrationNumber: input.registrationNumber ?? null,
          businessType: input.businessType,
          country: input.country,
          addressLine: input.businessAddress,
          email: input.contactEmail,
          phone: input.contactPhone,
          website: input.website,
          description: input.description,
          members: { create: { userId, role: "OWNER" } },
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: "business.create",
          entityType: "business",
          entityId: created.id,
          ipAddress: meta.ipAddress,
        },
      });
      return created;
    });
    return toBusinessProfile(business, "OWNER");
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "REGISTRATION_IN_USE", "A business with this registration number already exists");
    }
    throw error;
  }
}

export async function listMyBusinesses(userId: string) {
  const memberships = await prisma.businessMember.findMany({
    where: { userId },
    include: { business: true },
    orderBy: { createdAt: "desc" },
  });
  return memberships.map((membership) => toBusinessProfile(membership.business, membership.role));
}

export async function getBusiness(businessId: string, viewerRole: BusinessRole) {
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
  return toBusinessProfile(business, viewerRole);
}

/**
 * Legal identity cannot change while a reviewer is looking at it, or after approval: an approved
 * decision applies to the details that were reviewed.
 */
export async function assertIdentityEditable(businessId: string): Promise<void> {
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { verificationStatus: true } });
  if (business && !merchantEditableStatuses.includes(business.verificationStatus)) {
    throw new AppError(
      409,
      "VERIFICATION_LOCKED",
      business.verificationStatus === "APPROVED"
        ? "The verified business details cannot be changed. Contact support to update an approved business."
        : "These details cannot change while the verification is being reviewed",
    );
  }
}

export async function updateBusiness(
  businessId: string,
  actorUserId: string,
  input: UpdateBusinessInput,
  meta: RequestMeta,
  viewerRole: BusinessRole,
) {
  const identityChange = (["businessName", "registrationNumber", "businessType", "country"] as const).filter(
    (field) => input[field] !== undefined,
  );
  if (identityChange.length > 0) await assertIdentityEditable(businessId);
  try {
    const business = await prisma.$transaction(async (tx) => {
      const updated = await tx.business.update({
        where: { id: businessId },
        data: {
          ...(input.businessName !== undefined ? { businessName: input.businessName, legalName: input.businessName } : {}),
          ...(input.registrationNumber !== undefined ? { registrationNumber: input.registrationNumber } : {}),
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(input.country !== undefined ? { country: input.country } : {}),
          ...(input.businessAddress !== undefined ? { addressLine: input.businessAddress } : {}),
          ...(input.contactEmail !== undefined ? { email: input.contactEmail } : {}),
          ...(input.contactPhone !== undefined ? { phone: input.contactPhone } : {}),
          ...(input.website !== undefined ? { website: input.website } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: "business.update",
          entityType: "business",
          entityId: businessId,
          metadata: { fields: Object.keys(input) },
          ipAddress: meta.ipAddress,
        },
      });
      return updated;
    });
    return toBusinessProfile(business, viewerRole);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "REGISTRATION_IN_USE", "A business with this registration number already exists");
    }
    throw error;
  }
}
