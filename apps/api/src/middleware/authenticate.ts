import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { errors as joseErrors } from "jose";
import { assertAccountActive } from "../lib/account-status";
import { AppError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { sha256, verifySessionToken } from "../lib/tokens";
import { SESSION_COOKIE } from "../lib/cookies";
import { logger } from "../lib/logger";

function readToken(req: Request): string | undefined {
  const authorization = req.header("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    const bearer = authorization.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  return cookies?.[SESSION_COOKIE];
}

function hashesMatch(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = readToken(req);
    if (!token) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }

    let claims: { userId: string; sessionId: string; jti: string };
    try {
      claims = await verifySessionToken(token);
    } catch (error) {
      logger.debug({ reason: error instanceof Error ? error.name : "unknown" }, "Session token rejected");
      if (error instanceof joseErrors.JWTExpired) {
        throw new AppError(401, "TOKEN_EXPIRED", "Authentication required");
      }
      throw new AppError(401, "TOKEN_INVALID", "Authentication required");
    }

    const session = await prisma.session.findUnique({
      where: { id: claims.sessionId },
      include: { user: true },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= new Date() ||
      session.userId !== claims.userId ||
      !hashesMatch(session.tokenHash, sha256(claims.jti))
    ) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    }

    assertAccountActive(session.user.status);
    req.sessionId = session.id;
    req.user = {
      id: session.user.id,
      fullName: session.user.fullName,
      email: session.user.email,
      status: session.user.status,
      platformRole: session.user.platformRole,
      emailVerified: session.user.emailVerifiedAt !== null,
      createdAt: session.user.createdAt.toISOString(),
    };
    next();
  } catch (error) {
    next(error);
  }
}
