import { randomBytes } from "node:crypto";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";
import { getEmailProvider, maskEmail } from "../notifications/email/provider";
import { renderEmailVerificationEmail } from "../notifications/email/templates";

export const EMAIL_VERIFICATION_TTL_HOURS = 48;
const RESEND_INTERVAL_MS = 60_000;

const pending = new Set<Promise<unknown>>();

/** Sends a verification link after the response. Failures are logged, never shown to the caller. */
export function sendEmailVerification(userId: string): void {
  const work = issueVerificationToken(userId).catch((error: unknown) => {
    logger.error({ err: error }, "email verification send failed");
  });
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

/** Tests wait for background email work. */
export async function settleEmailVerifications(): Promise<void> {
  await Promise.all([...pending]);
}

async function issueVerificationToken(userId: string): Promise<"sent" | "skipped"> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, fullName: true, status: true, emailVerifiedAt: true },
  });
  if (!user || user.status !== "ACTIVE" || user.emailVerifiedAt) return "skipped";
  const token = randomBytes(32).toString("base64url");
  await prisma.$transaction(async (tx) => {
    await tx.emailVerificationToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
    await tx.emailVerificationToken.create({
      data: { userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TTL_HOURS * 3_600_000) },
    });
  });
  // The token travels in the URL fragment so it is not sent to servers or leaked in Referer headers.
  const verifyUrl = `${env.appUrl}/verify-email#token=${token}`;
  const message = renderEmailVerificationEmail({ recipientName: user.fullName, verifyUrl, ttlHours: EMAIL_VERIFICATION_TTL_HOURS });
  const result = await getEmailProvider().send({ to: user.email, ...message, idempotencyKey: `email-verify:${sha256(token)}` });
  if (result.outcome !== "sent") {
    logger.warn({ to: maskEmail(user.email), reason: result.reason }, "email verification not sent");
  }
  return "sent";
}

export async function resendEmailVerification(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { emailVerifiedAt: true } });
  if (!user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  if (user.emailVerifiedAt) throw new AppError(409, "EMAIL_ALREADY_VERIFIED", "This email address is already confirmed");
  const recent = await prisma.emailVerificationToken.count({
    where: { userId, createdAt: { gt: new Date(Date.now() - RESEND_INTERVAL_MS) } },
  });
  if (recent > 0) throw new AppError(429, "RESEND_TOO_SOON", "Wait a minute before asking for another link");
  sendEmailVerification(userId);
}

export async function confirmEmailVerification(token: string, meta: RequestMeta): Promise<void> {
  const invalid = new AppError(400, "VERIFICATION_TOKEN_INVALID", "This link is invalid or has expired. Ask for a new one.");
  const record = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash: sha256(token) },
    select: { id: true, userId: true, usedAt: true, expiresAt: true, user: { select: { status: true } } },
  });
  if (!record || record.usedAt || record.expiresAt <= new Date() || record.user.status !== "ACTIVE") throw invalid;
  const claimed = await prisma.$transaction(async (tx) => {
    const claim = await tx.emailVerificationToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claim.count === 0) return false;
    await tx.user.updateMany({ where: { id: record.userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
    await tx.auditLog.create({
      data: {
        actorUserId: record.userId,
        action: "auth.email_verified",
        entityType: "user",
        entityId: record.userId,
        ipAddress: meta.ipAddress,
      },
    });
    return true;
  });
  if (!claimed) throw invalid;
}
