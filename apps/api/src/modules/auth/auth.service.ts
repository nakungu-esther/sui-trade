import { randomUUID } from "node:crypto";
import type { PublicUser } from "@suitrade/types";
import type { LoginInput, RegisterInput } from "@suitrade/validation";
import { env } from "../../config/env";
import { assertAccountActive } from "../../lib/account-status";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { dummyPasswordHash, hashPassword, verifyPassword } from "../../lib/password";
import { csrfTokenForSession, sha256, signSessionToken } from "../../lib/tokens";
import { recordAudit } from "../audit-logs/audit.service";
import { notificationEvents } from "../notifications/events";
import { createNotification } from "../notifications/notification.service";
import { sendEmailVerification } from "./email-verification.service";
import { clearLoginFailures, lockedUntil, recordLoginFailure } from "./login-throttle";

type AuthResult = {
  user: PublicUser;
  token: string;
  csrfToken: string;
};

function toPublicUser(user: {
  id: string;
  email: string;
  fullName: string;
  status: PublicUser["status"];
  platformRole: PublicUser["platformRole"];
  emailVerifiedAt: Date | null;
  createdAt: Date;
}): PublicUser {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    status: user.status,
    platformRole: user.platformRole,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}

async function issueSession(
  userId: string,
  meta: RequestMeta,
): Promise<{ token: string; csrfToken: string; sessionId: string }> {
  const sessionId = randomUUID();
  const jti = randomUUID();
  const expiresAt = new Date(Date.now() + env.sessionTtlSeconds * 1000);
  const token = await signSessionToken({ userId, sessionId, jti, expiresAt });
  await prisma.session.create({
    data: {
      id: sessionId,
      userId,
      tokenHash: sha256(jti),
      expiresAt,
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress,
    },
  });
  return { token, csrfToken: csrfTokenForSession(sessionId), sessionId };
}

export async function registerUser(input: RegisterInput, meta: RequestMeta): Promise<AuthResult> {
  const existing = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } });
  if (existing) {
    throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
  }
  const passwordHash = await hashPassword(input.password);
  try {
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email: input.email,
          fullName: input.fullName,
          passwordHash,
        },
      });
      // In-app only, inside the registration transaction. Account notices ignore category preferences.
      await createNotification(
        {
          userId: created.id,
          type: "account.created",
          eventKey: `account.created:${created.id}`,
          businessId: null,
          referenceType: null,
          referenceId: null,
          title: "Account created",
          message: "Your SuiTrade Africa account is ready. Business registration is the next step.",
          inApp: true,
          email: false,
        },
        tx,
      );
      await tx.auditLog.create({
        data: {
          actorUserId: created.id,
          action: "auth.register",
          entityType: "user",
          entityId: created.id,
          metadata: { email: created.email },
          ipAddress: meta.ipAddress,
        },
      });
      return created;
    });
    const session = await issueSession(user.id, meta);
    sendEmailVerification(user.id);
    return { user: toPublicUser(user), token: session.token, csrfToken: session.csrfToken };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
    }
    throw error;
  }
}

function lockedError(): AppError {
  return new AppError(
    429,
    "ACCOUNT_LOCKED",
    `Too many failed sign-in attempts. Try again in ${env.loginLockMinutes} minutes, or reset your password.`,
  );
}

export async function loginUser(input: LoginInput, meta: RequestMeta): Promise<AuthResult> {
  if (await lockedUntil(input.email)) {
    await recordAudit({
      action: "auth.login_locked",
      entityType: "user",
      metadata: { email: input.email },
      ipAddress: meta.ipAddress,
    });
    throw lockedError();
  }
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const passwordMatches = user
    ? await verifyPassword(input.password, user.passwordHash)
    : await verifyPassword(input.password, await dummyPasswordHash());

  if (!user || !passwordMatches) {
    await recordAudit({
      action: "auth.login_failed",
      entityType: "user",
      metadata: { email: input.email },
      ipAddress: meta.ipAddress,
    });
    const lock = await recordLoginFailure(input.email);
    if (lock) {
      await recordAudit({
        actorUserId: user?.id ?? null,
        action: "auth.account_locked",
        entityType: "user",
        entityId: user?.id ?? null,
        metadata: { email: input.email, lockedUntil: lock.toISOString() },
        ipAddress: meta.ipAddress,
      });
      throw lockedError();
    }
    throw new AppError(401, "INVALID_CREDENTIALS", "The email or password is incorrect");
  }

  try {
    assertAccountActive(user.status);
  } catch (error) {
    await recordAudit({
      actorUserId: user.id,
      action: "auth.login_blocked",
      entityType: "user",
      entityId: user.id,
      metadata: { status: user.status },
      ipAddress: meta.ipAddress,
    });
    throw error;
  }

  await clearLoginFailures(input.email);
  await recordAudit({
    actorUserId: user.id,
    action: "auth.login",
    entityType: "user",
    entityId: user.id,
    ipAddress: meta.ipAddress,
  });
  const session = await issueSession(user.id, meta);
  notificationEvents.newSignIn(user.id, session.sessionId);
  return { user: toPublicUser(user), token: session.token, csrfToken: session.csrfToken };
}

export async function logoutSession(sessionId: string, userId: string, meta: RequestMeta): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await recordAudit({
    actorUserId: userId,
    action: "auth.logout",
    entityType: "session",
    entityId: sessionId,
    ipAddress: meta.ipAddress,
  });
}
