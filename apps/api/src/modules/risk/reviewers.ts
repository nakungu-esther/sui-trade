import { riskReviewRoles, type PlatformRole } from "@suitrade/shared";
import { AppError } from "../../lib/errors";
import { prisma, type Db } from "../../lib/prisma";

export type Reviewer = { id: string; platformRole: PlatformRole };

/** Businesses the reviewer belongs to. Reviewers never see or act on risk data for their own businesses. */
export async function memberBusinessIds(userId: string, db: Db = prisma): Promise<string[]> {
  const rows = await db.businessMember.findMany({ where: { userId }, select: { businessId: true } });
  return rows.map((row) => row.businessId);
}

export async function assertNoConflict(userId: string, businessId: string | null, db: Db = prisma): Promise<void> {
  if (!businessId) return;
  const member = await db.businessMember.findUnique({ where: { businessId_userId: { businessId, userId } }, select: { id: true } });
  if (member) {
    throw new AppError(403, "REVIEWER_CONFLICT", "You are a member of this business and cannot review its risk records");
  }
}

/** Active risk reviewers and administrators who are not members of the business. */
export async function eligibleReviewers(businessId: string | null, options: { adminsOnly?: boolean } = {}, db: Db = prisma) {
  const users = await db.user.findMany({
    where: {
      status: "ACTIVE",
      platformRole: { in: options.adminsOnly ? ["PLATFORM_ADMIN"] : [...riskReviewRoles] },
      ...(businessId ? { memberships: { none: { businessId } } } : {}),
    },
    select: { id: true, fullName: true, platformRole: true },
    orderBy: { fullName: "asc" },
  });
  return users;
}

export async function isEligibleReviewer(userId: string, businessId: string, db: Db = prisma): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { status: true, platformRole: true } });
  if (!user || user.status !== "ACTIVE" || !riskReviewRoles.includes(user.platformRole)) return false;
  const member = await db.businessMember.findUnique({ where: { businessId_userId: { businessId, userId } }, select: { id: true } });
  return !member;
}
