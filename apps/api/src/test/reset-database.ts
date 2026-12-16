import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { prisma } from "../lib/prisma";

/**
 * TRUNCATE ... CASCADE also empties tables seeded by migrations (they reference users). Restore them
 * from each migration's own seed statement, so every list exists in one place only.
 */
function seedFrom(migration: string, table: string): string {
  const sql = readFileSync(resolve(__dirname, `../../prisma/migrations/${migration}/migration.sql`), "utf8");
  const match = new RegExp(`INSERT INTO "${table}"[\\s\\S]*?\\);\\s*$`, "m").exec(sql) ?? new RegExp(`INSERT INTO "${table}"[\\s\\S]*?;`).exec(sql);
  if (!match) throw new Error(`Seed for ${table} not found in ${migration}`);
  return match[0];
}

const currencySeed = seedFrom("20261218090000_multi_currency", "currencies");
const riskRuleSeed = seedFrom("20261219090000_risk_monitoring", "risk_rules");

export async function resetDatabase(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url.includes("/suitrade_test")) {
    throw new Error("Refusing to reset a database that is not suitrade_test");
  }
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "api_request_logs",
      "webhook_deliveries",
      "merchant_events",
      "webhook_endpoints",
      "payment_links",
      "api_keys",
      "refund_status_history",
      "refunds",
      "dispute_events",
      "dispute_evidence",
      "disputes",
      "risk_case_history",
      "risk_cases",
      "risk_alerts",
      "risk_assessments",
      "screening_results",
      "risk_rules",
      "payment_status_history",
      "settlement_status_history",
      "blockchain_transactions",
      "settlements",
      "exchange_quotes",
      "exchange_rates",
      "payments",
      "payment_intents",
      "invoice_items",
      "invoices",
      "idempotency_keys",
      "notification_deliveries",
      "notification_preferences",
      "notifications",
      "audit_logs",
      "wallet_verification_challenges",
      "wallets",
      "verification_documents",
      "business_verification_events",
      "business_owner_history",
      "business_owners",
      "verification_provider_sessions",
      "webhook_events",
      "email_verification_tokens",
      "business_verifications",
      "business_invitations",
      "business_members",
      "businesses",
      "sessions",
      "password_reset_tokens",
      "login_throttles",
      "users",
      "supported_assets",
      "platform_flags"
    RESTART IDENTITY CASCADE
  `);
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "currencies" CASCADE`);
  await prisma.$executeRawUnsafe(currencySeed);
  await prisma.$executeRawUnsafe(riskRuleSeed);
}
