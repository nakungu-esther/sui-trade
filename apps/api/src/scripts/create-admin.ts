import { emailSchema, passwordSchema } from "@suitrade/validation";
import { prisma } from "../lib/prisma";
import { hashPassword } from "../lib/password";

const email = emailSchema.safeParse(process.env.PLATFORM_ADMIN_EMAIL ?? "");
const password = passwordSchema.safeParse(process.env.PLATFORM_ADMIN_PASSWORD ?? "");
const fullName = process.env.PLATFORM_ADMIN_NAME?.trim() || "Platform administrator";

if (!email.success || !password.success) {
  console.error("Set PLATFORM_ADMIN_EMAIL and a PLATFORM_ADMIN_PASSWORD of at least 12 characters, including a letter and a number.");
  process.exit(1);
}

const passwordHash = await hashPassword(password.data);
const user = await prisma.user.upsert({
  where: { email: email.data },
  update: { passwordHash, fullName, platformRole: "PLATFORM_ADMIN" },
  create: { email: email.data, passwordHash, fullName, platformRole: "PLATFORM_ADMIN" },
});

console.log(`Platform administrator ready: ${user.email} (${user.id})`);
await prisma.$disconnect();
