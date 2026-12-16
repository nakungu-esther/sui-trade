import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { env } from "../config/env";

function signingKey(): Uint8Array {
  return new TextEncoder().encode(env.jwtSecret);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

export function csrfTokenForSession(sessionId: string): string {
  return createHmac("sha256", env.sessionSecret).update(sessionId).digest("base64url");
}

export function csrfTokensMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const actual = Buffer.from(provided);
  const wanted = Buffer.from(expected);
  if (actual.length !== wanted.length) return false;
  return timingSafeEqual(actual, wanted);
}

export async function signSessionToken(input: {
  userId: string;
  sessionId: string;
  jti: string;
  expiresAt: Date;
}): Promise<string> {
  return new SignJWT({ sid: input.sessionId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(input.userId)
    .setJti(input.jti)
    .setIssuedAt()
    .setExpirationTime(Math.floor(input.expiresAt.getTime() / 1000))
    .sign(signingKey());
}

export async function verifySessionToken(token: string): Promise<{ userId: string; sessionId: string; jti: string }> {
  const { payload } = await jwtVerify(token, signingKey(), { algorithms: ["HS256"] });
  if (typeof payload.sub !== "string" || typeof payload.sid !== "string" || typeof payload.jti !== "string") {
    throw new Error("Invalid session token");
  }
  return { userId: payload.sub, sessionId: payload.sid, jti: payload.jti };
}
