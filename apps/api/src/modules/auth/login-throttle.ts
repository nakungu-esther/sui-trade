import { env } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";

/**
 * Per-account sign-in throttling, on top of the per-IP limiter. Keyed by a hash of the normalized
 * email so that unknown addresses lock exactly like real ones: the response never reveals whether
 * an account exists.
 */
function keyFor(email: string): string {
  return sha256(`login:${email.trim().toLowerCase()}`);
}

export async function lockedUntil(email: string): Promise<Date | null> {
  const row = await prisma.loginThrottle.findUnique({ where: { keyHash: keyFor(email) }, select: { lockedUntil: true } });
  return row?.lockedUntil && row.lockedUntil > new Date() ? row.lockedUntil : null;
}

/** Counts a failure atomically. Returns the lock expiry when this failure triggered a lock. */
export async function recordLoginFailure(email: string): Promise<Date | null> {
  const key = keyFor(email);
  const windowMinutes = env.loginFailureWindowMinutes;
  const rows = await prisma.$queryRaw<Array<{ failures: number }>>`
    INSERT INTO "login_throttles" ("key_hash", "failures", "window_started_at", "updated_at")
    VALUES (${key}, 1, now(), now())
    ON CONFLICT ("key_hash") DO UPDATE SET
      "failures" = CASE
        WHEN "login_throttles"."window_started_at" < now() - make_interval(mins => ${windowMinutes}::int) THEN 1
        ELSE "login_throttles"."failures" + 1 END,
      "window_started_at" = CASE
        WHEN "login_throttles"."window_started_at" < now() - make_interval(mins => ${windowMinutes}::int) THEN now()
        ELSE "login_throttles"."window_started_at" END,
      "updated_at" = now()
    RETURNING "failures"`;
  const failures = rows[0]?.failures ?? 0;
  if (failures < env.loginMaxFailures) return null;
  const until = new Date(Date.now() + env.loginLockMinutes * 60_000);
  await prisma.loginThrottle.update({
    where: { keyHash: key },
    data: { lockedUntil: until, failures: 0, windowStartedAt: new Date(), updatedAt: new Date() },
  });
  return until;
}

export async function clearLoginFailures(email: string): Promise<void> {
  await prisma.loginThrottle.deleteMany({ where: { keyHash: keyFor(email) } });
}
