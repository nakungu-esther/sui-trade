import type { DeactivateAccountInput } from "@suitrade/validation";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { verifyPassword } from "../../lib/password";
import { prisma } from "../../lib/prisma";

const EXPORT_LIMIT = 5000;

/**
 * Everything the platform holds about the signed-in person, as JSON. Secrets (password hash,
 * session and token hashes) are left out. Business records are summarized by membership: the
 * business's own data belongs to the business, not to one member.
 */
export async function exportAccountData(userId: string, meta: RequestMeta) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, fullName: true, email: true, status: true, platformRole: true, createdAt: true, updatedAt: true, passwordChangedAt: true },
  });
  if (!user) throw new AppError(404, "NOT_FOUND", "Account not found");
  const [memberships, sessions, notifications, preferences, auditEntries, invitationsSent] = await Promise.all([
    prisma.businessMember.findMany({
      where: { userId },
      select: { role: true, createdAt: true, business: { select: { id: true, businessName: true } } },
    }),
    prisma.session.findMany({
      where: { userId },
      select: { id: true, createdAt: true, expiresAt: true, revokedAt: true, ipAddress: true, userAgent: true },
      orderBy: { createdAt: "desc" },
      take: EXPORT_LIMIT,
    }),
    prisma.notification.findMany({
      where: { userId },
      select: { id: true, type: true, title: true, message: true, readAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: EXPORT_LIMIT,
    }),
    prisma.notificationPreference.findUnique({ where: { userId } }),
    prisma.auditLog.findMany({
      where: { actorUserId: userId },
      select: { action: true, entityType: true, entityId: true, ipAddress: true, userAgent: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: EXPORT_LIMIT,
    }),
    prisma.businessInvitation.findMany({
      where: { invitedByUserId: userId },
      select: { email: true, role: true, createdAt: true, acceptedAt: true, declinedAt: true, businessId: true },
      take: EXPORT_LIMIT,
    }),
  ]);
  await prisma.auditLog.create({
    data: { actorUserId: userId, action: "account.exported", entityType: "user", entityId: userId, ipAddress: meta.ipAddress },
  });
  return {
    exportedAt: new Date().toISOString(),
    format: "suitrade-account-export/1",
    note: `Lists are limited to the latest ${EXPORT_LIMIT} entries each.`,
    account: user,
    memberships: memberships.map((row) => ({
      businessId: row.business.id,
      businessName: row.business.businessName,
      role: row.role,
      joinedAt: row.createdAt,
    })),
    sessions,
    notifications,
    notificationPreferences: preferences
      ? {
          invoiceAlerts: preferences.invoiceAlerts,
          paymentAlerts: preferences.paymentAlerts,
          settlementAlerts: preferences.settlementAlerts,
          reconciliationAlerts: preferences.reconciliationAlerts,
          securityAlerts: preferences.securityAlerts,
          emailEnabled: preferences.emailEnabled,
          inAppEnabled: preferences.inAppEnabled,
          timezone: preferences.timezone,
        }
      : null,
    activity: auditEntries,
    invitationsSent,
  };
}

/**
 * Deactivates the account: no sign-in, every session revoked. It does not erase anything. Audit
 * logs, invoices and other business records stay, because the business and the law may require
 * them. Erasure requests need a reviewed, case-by-case process.
 */
export async function deactivateAccount(userId: string, input: DeactivateAccountInput, meta: RequestMeta): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true, status: true } });
  if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
    throw new AppError(400, "INVALID_CREDENTIALS", "The password is incorrect");
  }
  const owned = await prisma.businessMember.count({ where: { userId, role: "OWNER" } });
  if (owned > 0) {
    throw new AppError(409, "TRANSFER_OWNERSHIP_FIRST", "Transfer ownership of your businesses before deactivating this account");
  }
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { status: "DEACTIVATED", deactivatedAt: new Date() } });
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
    await tx.auditLog.create({
      data: { actorUserId: userId, action: "account.deactivated", entityType: "user", entityId: userId, ipAddress: meta.ipAddress },
    });
  });
}
