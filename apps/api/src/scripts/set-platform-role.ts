import { emailSchema } from "@suitrade/validation";
import { platformRoles, type PlatformRole } from "@suitrade/shared";
import { prisma } from "../lib/prisma";

/**
 * Operator command: grants or removes a platform role, for example RISK_REVIEWER.
 *   PLATFORM_ROLE_EMAIL=reviewer@example.com PLATFORM_ROLE=RISK_REVIEWER PLATFORM_ROLE_REASON="..." pnpm --filter @suitrade/api role:set
 * There is no HTTP route for this on purpose. The change is written to the audit log.
 */
const email = emailSchema.safeParse(process.env.PLATFORM_ROLE_EMAIL ?? "");
const role = process.env.PLATFORM_ROLE ?? "";
const reason = (process.env.PLATFORM_ROLE_REASON ?? "").trim();

if (!email.success || !(platformRoles as readonly string[]).includes(role) || reason.length < 10) {
  console.error(`Set PLATFORM_ROLE_EMAIL, PLATFORM_ROLE (${platformRoles.join(", ")}) and PLATFORM_ROLE_REASON (at least 10 characters).`);
  process.exit(1);
}

const user = await prisma.user.findUnique({ where: { email: email.data }, select: { id: true, platformRole: true } });
if (!user) {
  console.error("No account with that email address.");
  process.exit(1);
}
await prisma.$transaction(async (tx) => {
  await tx.user.update({ where: { id: user.id }, data: { platformRole: role as PlatformRole } });
  await tx.auditLog.create({
    data: { action: "user.platform_role_changed", entityType: "user", entityId: user.id, metadata: { from: user.platformRole, to: role, reason, via: "operator-script" } },
  });
});
console.log(`Platform role for ${user.id} changed from ${user.platformRole} to ${role}.`);
await prisma.$disconnect();
