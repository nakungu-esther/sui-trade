import { randomBytes } from "node:crypto";
import type { ChangePasswordInput, PasswordResetConfirmInput } from "@suitrade/validation";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { logger } from "../../lib/logger";
import { hashPassword, verifyPassword } from "../../lib/password";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";
import { getEmailProvider, maskEmail } from "../notifications/email/provider";
import { renderPasswordResetEmail } from "../notifications/email/templates";
import { notificationEvents } from "../notifications/events";
import { clearLoginFailures } from "./login-throttle";

const pending = new Set<Promise<void>>();

/**
 * Starts a reset and returns at once, whatever the email. The lookup, token and email happen after
 * the response so the timing does not reveal whether the account exists.
 */
export function requestPasswordReset(email: string, meta: RequestMeta): void {
  const work = issueResetToken(email, meta).catch((error: unknown) => {
    logger.error({ err: error }, "password reset request failed");
  });
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

/** Tests wait for background reset work. */
export async function settlePasswordResets(): Promise<void> {
  await Promise.all([...pending]);
}

async function issueResetToken(email: string, meta: RequestMeta): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, fullName: true, status: true } });
  // Unknown or disabled accounts get nothing, and the audit row does not name the email.
  if (!user || user.status !== "ACTIVE") return;
  const recent = await prisma.passwordResetToken.count({
    where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 60_000) } },
  });
  if (recent > 0) return;

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + env.passwordResetTtlMinutes * 60_000);
  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.passwordResetToken.create({
      data: { userId: user.id, tokenHash: sha256(token), expiresAt, ipAddress: meta.ipAddress },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: user.id,
        action: "auth.password_reset_requested",
        entityType: "user",
        entityId: user.id,
        ipAddress: meta.ipAddress,
      },
    });
  });

  // The token travels in the URL fragment, which browsers do not send to servers or in Referer headers.
  const resetUrl = `${env.appUrl}/reset-password#token=${token}`;
  const message = renderPasswordResetEmail({ recipientName: user.fullName, resetUrl, ttlMinutes: env.passwordResetTtlMinutes });
  const result = await getEmailProvider().send({ to: user.email, ...message, idempotencyKey: `password-reset:${sha256(token)}` });
  if (result.outcome !== "sent") {
    logger.warn({ to: maskEmail(user.email), reason: result.reason }, "password reset email not sent");
  }
}

export async function confirmPasswordReset(input: PasswordResetConfirmInput, meta: RequestMeta): Promise<void> {
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: sha256(input.token) },
    include: { user: { select: { id: true, email: true, status: true } } },
  });
  if (!record || record.usedAt || record.expiresAt <= new Date() || record.user.status !== "ACTIVE") {
    throw new AppError(400, "RESET_TOKEN_INVALID", "This reset link is invalid or has expired. Ask for a new one.");
  }
  const passwordHash = await hashPassword(input.password);
  const claimed = await prisma.$transaction(async (tx) => {
    // Claim the token first so two concurrent requests cannot both use it.
    const claim = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (claim.count === 0) return false;
    await tx.user.update({ where: { id: record.userId }, data: { passwordHash, passwordChangedAt: new Date() } });
    await tx.session.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditLog.create({
      data: {
        actorUserId: record.userId,
        action: "auth.password_reset",
        entityType: "user",
        entityId: record.userId,
        ipAddress: meta.ipAddress,
      },
    });
    return true;
  });
  if (!claimed) throw new AppError(400, "RESET_TOKEN_INVALID", "This reset link is invalid or has expired. Ask for a new one.");
  await clearLoginFailures(record.user.email);
  notificationEvents.passwordChanged(record.userId, record.id);
}

/** Changes the password and signs out every other session. The current session stays. */
export async function changePassword(userId: string, sessionId: string, input: ChangePasswordInput, meta: RequestMeta): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user || !(await verifyPassword(input.currentPassword, user.passwordHash))) {
    await prisma.auditLog.create({
      data: { actorUserId: userId, action: "auth.password_change_failed", entityType: "user", entityId: userId, ipAddress: meta.ipAddress },
    });
    throw new AppError(400, "INVALID_CREDENTIALS", "The current password is incorrect");
  }
  const passwordHash = await hashPassword(input.newPassword);
  const audit = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: new Date() } });
    await tx.session.updateMany({
      where: { userId, revokedAt: null, id: { not: sessionId } },
      data: { revokedAt: new Date() },
    });
    await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
    return tx.auditLog.create({
      data: { actorUserId: userId, action: "auth.password_changed", entityType: "user", entityId: userId, ipAddress: meta.ipAddress },
      select: { id: true },
    });
  });
  notificationEvents.passwordChanged(userId, audit.id);
}

export async function revokeOtherSessions(userId: string, sessionId: string, meta: RequestMeta): Promise<number> {
  const result = await prisma.session.updateMany({
    where: { userId, revokedAt: null, id: { not: sessionId } },
    data: { revokedAt: new Date() },
  });
  await prisma.auditLog.create({
    data: {
      actorUserId: userId,
      action: "auth.sessions_revoked",
      entityType: "user",
      entityId: userId,
      metadata: { count: result.count },
      ipAddress: meta.ipAddress,
    },
  });
  return result.count;
}
