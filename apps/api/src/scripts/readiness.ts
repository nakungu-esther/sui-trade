/**
 * Deployment readiness check: `pnpm --filter @suitrade/api readiness [--offline] [--before-migrate]`.
 *
 * Prints one line per check as PASS, WARNING or BLOCKED and exits 1 if anything is BLOCKED.
 * It never prints secret values: secrets are reported only as present, long enough, or not.
 * A clean run means these checks passed. It does not mean the platform is ready for production.
 */
import { readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

type Level = "PASS" | "WARNING" | "BLOCKED";
type Result = { level: Level; check: string; detail: string };

const results: Result[] = [];
const add = (level: Level, check: string, detail: string) => results.push({ level, check, detail });
const offline = process.argv.includes("--offline");
/** Used by the deploy script before it runs the migrate job: pending migrations are expected then. */
const beforeMigrate = process.argv.includes("--before-migrate");

const CHAIN_IDS: Record<string, string> = { mainnet: "35834a8a", testnet: "4c78adac" };
// Run from apps/api (pnpm --filter and the container both do), or set MIGRATIONS_DIR.
const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? resolve(process.cwd(), "prisma/migrations");

async function main(): Promise<void> {
  let envModule: typeof import("../config/env");
  try {
    envModule = await import("../config/env");
  } catch (error) {
    // env.ts error messages name settings, never their values.
    add("BLOCKED", "configuration", error instanceof Error ? error.message : "Environment failed validation");
    return;
  }
  const { env } = envModule;
  const production = env.appEnv === "production";
  const strict = (ok: boolean, check: string, pass: string, fail: string, levelIfNot: Level = production ? "BLOCKED" : "WARNING") =>
    add(ok ? "PASS" : levelIfNot, check, ok ? pass : fail);

  add("PASS", "environment", `APP_ENV=${env.appEnv}, NODE_ENV=${env.nodeEnv}, SUI_NETWORK=${env.suiNetwork}`);

  // Secrets: presence and strength only.
  const weak = (value: string) => value.length < 32 || value.includes("replace-with") || /^(.)\1+$/.test(value);
  add(weak(env.jwtSecret) ? "BLOCKED" : "PASS", "JWT_SECRET", weak(env.jwtSecret) ? "missing, short or a placeholder" : "set, 32+ characters");
  add(weak(env.sessionSecret) ? "BLOCKED" : "PASS", "SESSION_SECRET", weak(env.sessionSecret) ? "missing, short or a placeholder" : "set, 32+ characters");
  if (env.jwtSecret === env.sessionSecret) add("BLOCKED", "secret reuse", "JWT_SECRET and SESSION_SECRET must differ");

  strict(env.appUrl.startsWith("https://"), "APP_URL", "https", "not https");
  strict(env.cookieSecure, "secure cookies", "on", "off");
  strict(env.trustProxy || !production, "TRUST_PROXY", env.trustProxy ? "on (behind a proxy)" : "off", "off: client IPs will be the proxy's", "WARNING");
  strict(env.email.provider === "resend", "email provider", env.email.provider, "log provider: no email is sent (password reset will not work)");

  // Database.
  const { prisma } = await import("../lib/prisma");
  try {
    await prisma.$queryRaw`SELECT 1`;
    add("PASS", "database", "reachable");
  } catch {
    add("BLOCKED", "database", "not reachable with DATABASE_URL");
    return;
  }

  try {
    const local = (await readdir(MIGRATIONS_DIR, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const applied = await prisma.$queryRaw<Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>>`
      SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`;
    const done = new Set(applied.filter((row) => row.finished_at && !row.rolled_back_at).map((row) => row.migration_name));
    const failed = applied.filter((row) => !row.finished_at && !row.rolled_back_at).map((row) => row.migration_name);
    const pending = local.filter((name) => !done.has(name));
    const unknown = [...done].filter((name) => !local.includes(name));
    if (failed.length) add("BLOCKED", "migrations", `failed: ${failed.join(", ")}`);
    else if (pending.length) add(beforeMigrate ? "WARNING" : "BLOCKED", "migrations", `pending: ${pending.join(", ")} (run the reviewed migrate job; never reset)`);
    else if (unknown.length) add("WARNING", "migrations", `database has migrations this build does not: ${unknown.join(", ")}`);
    else add("PASS", "migrations", `${local.length} applied, none pending`);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    add("BLOCKED", "migrations", `could not compare migrations (${error instanceof Error ? error.name : "error"}${typeof code === "string" ? ` ${code}` : ""})`);
  }

  const trigger = await prisma.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*)::bigint AS count FROM pg_trigger WHERE tgname = 'audit_logs_append_only' AND NOT tgisinternal`.catch(() => [{ count: 0n }]);
  add((trigger[0]?.count ?? 0n) > 0n ? "PASS" : "BLOCKED", "audit log protection", (trigger[0]?.count ?? 0n) > 0n ? "append-only trigger present" : "append-only trigger missing");

  // Redis and workers.
  if (env.redisUrl) {
    const { pingRedis } = await import("../lib/redis");
    const redis = await pingRedis();
    strict(redis === "up", "redis", "reachable", "configured but not reachable", "BLOCKED");
  } else {
    strict(false, "redis", "", "REDIS_URL not set: email delivery and reminders run inline in the API process");
  }

  // Document storage.
  try {
    const dir = resolve(env.documentStorageDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const probe = join(dir, `.readiness-${process.pid}`);
    await writeFile(probe, "ok", { mode: 0o600 });
    await rm(probe, { force: true });
    add(production ? "WARNING" : "PASS", "document storage", production ? "filesystem storage works; use encrypted private object storage in production" : "writable");
  } catch {
    add("BLOCKED", "document storage", "DOCUMENT_STORAGE_DIR is not writable");
  }

  // Sui network and contract.
  const { suitradeContract } = await import("../lib/sui/contract");
  const contract = suitradeContract();
  if (env.suiNetwork === "mainnet" && !production) add("WARNING", "network", "Mainnet configured outside production; payments stay off");
  if (!offline && (env.suiNetwork === "mainnet" || env.suiNetwork === "testnet")) {
    try {
      const { SuiGrpcClient } = await import("@mysten/sui/grpc");
      const baseUrl = env.suiRpcUrl ?? `https://fullnode.${env.suiNetwork}.sui.io:443`;
      const client = new SuiGrpcClient({ network: env.suiNetwork, baseUrl });
      const { chainIdentifier } = await client.getChainIdentifier();
      const expected = CHAIN_IDS[env.suiNetwork];
      add(chainIdentifier === expected ? "PASS" : "BLOCKED", "Sui RPC", chainIdentifier === expected ? `chain ${chainIdentifier} matches ${env.suiNetwork}` : `RPC chain ${chainIdentifier} is not ${env.suiNetwork} (${expected})`);
      if (contract) {
        try {
          await client.getObject({ objectId: contract.packageId });
          await client.getObject({ objectId: contract.registryId });
          add("PASS", "contract", `package and registry exist on ${env.suiNetwork}`);
        } catch {
          add("BLOCKED", "contract", `SUI_PACKAGE_ID or SUI_REGISTRY_ID not found on ${env.suiNetwork}`);
        }
      }
    } catch {
      add("WARNING", "Sui RPC", "not reachable; chain and contract not checked");
    }
  } else if (offline) {
    add("WARNING", "Sui RPC", "skipped (--offline)");
  }
  if (!contract) add(env.paymentsEnabled ? "BLOCKED" : "WARNING", "contract", "SUI_PACKAGE_ID / SUI_REGISTRY_ID not set: the package is not deployed for this environment");

  // Payments.
  const { paymentAvailability, PAYMENT_FLOW_IMPLEMENTED } = await import("../lib/payment-availability");
  const availability = await paymentAvailability();
  add("PASS", "payments", availability.enabled ? "enabled" : `disabled: ${availability.reason ?? ""}`);
  if (!PAYMENT_FLOW_IMPLEMENTED) add("WARNING", "payment processing", "not built (Steps 6 to 9); no customer payments are possible");
  if (env.paymentsEnabled && !PAYMENT_FLOW_IMPLEMENTED) add("WARNING", "PAYMENTS_ENABLED", "true, but there is nothing to enable yet");
  if (env.suiNetwork === "mainnet") {
    add(env.mainnetPaymentsEnabled ? "WARNING" : "PASS", "Mainnet payments", env.mainnetPaymentsEnabled ? `enabled under approval ${env.mainnetApprovalReference ?? ""}` : "disabled");
  }
  if (availability.killSwitchEngaged) add("WARNING", "kill switch", "engaged: payments paused");

  const assets = await prisma.supportedAsset.findMany({ where: { network: env.suiNetwork, isActive: true } });
  const unverified = assets.filter((asset) => !asset.verifiedAt).map((asset) => asset.symbol);
  if (assets.length === 0) add(env.paymentsEnabled ? "BLOCKED" : "WARNING", "asset registry", `no active assets for ${env.suiNetwork}`);
  else if (env.suiNetwork === "mainnet" && unverified.length) add("WARNING", "asset registry", `unverified Mainnet assets are unusable: ${unverified.join(", ")}`);
  else add("PASS", "asset registry", `${assets.length} active for ${env.suiNetwork}`);

  await prisma.$disconnect();
}

main()
  .catch((error: unknown) => {
    add("BLOCKED", "readiness", error instanceof Error ? error.message.split("\n")[0] ?? "failed" : "failed");
  })
  .finally(() => {
    const width = Math.max(...results.map((result) => result.check.length));
    for (const result of results) {
      console.log(`${result.level.padEnd(7)} ${result.check.padEnd(width)}  ${result.detail}`);
    }
    const blocked = results.filter((result) => result.level === "BLOCKED").length;
    const warnings = results.filter((result) => result.level === "WARNING").length;
    console.log(`\n${blocked} blocked, ${warnings} warnings, ${results.length - blocked - warnings} passed.`);
    console.log("Passing these checks does not by itself make the platform production ready. See docs/PRODUCTION_DEPLOYMENT.md.");
    process.exit(blocked > 0 ? 1 : 0);
  });
