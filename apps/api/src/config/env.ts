import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
import { z } from "zod";

loadEnv({ path: resolve(process.cwd(), ".env"), override: false, quiet: true });
loadEnv({ path: resolve(process.cwd(), "../../.env"), override: false, quiet: true });

const blankToUndefined = (value: unknown) => (value === "" ? undefined : value);

function decodeKey(value: string): Buffer | null {
  const trimmed = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    return decoded.length === 32 ? decoded : null;
  }
  return null;
}

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Which deployment this is. NODE_ENV only says how the code is built. */
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  /** Master switch for payment processing. Off unless set to "true". */
  PAYMENTS_ENABLED: z.enum(["true", "false"]).default("false"),
  /** Mainnet payments need this, APP_ENV=production, SUI_NETWORK=mainnet and an approval reference. */
  MAINNET_PAYMENTS_ENABLED: z.enum(["true", "false"]).default("false"),
  MAINNET_APPROVAL_REFERENCE: z.preprocess(blankToUndefined, z.string().trim().min(3).max(200).optional()),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  JWT_SECRET: z.string().min(32),
  SESSION_SECRET: z.string().min(32),
  APP_URL: z.url().default("http://localhost:3000"),
  API_URL: z.url().default("http://localhost:4000"),
  SUI_NETWORK: z.enum(["localnet", "devnet", "testnet", "mainnet"]).default("testnet"),
  SUI_RPC_URL: z.preprocess(blankToUndefined, z.url().optional()),
  SUI_PACKAGE_ID: z.preprocess(blankToUndefined, z.string().regex(/^0x[0-9a-fA-F]{64}$/, "SUI_PACKAGE_ID must be a full 0x object id").optional()),
  SUI_REGISTRY_ID: z.preprocess(blankToUndefined, z.string().regex(/^0x[0-9a-fA-F]{64}$/, "SUI_REGISTRY_ID must be a full 0x object id").optional()),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  COOKIE_SECURE: z.preprocess(blankToUndefined, z.enum(["true", "false"]).optional()),
  TRUST_PROXY: z.enum(["true", "false"]).default("false"),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(20),
  LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(50).default(5),
  LOGIN_FAILURE_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(336).default(12),
  DOCUMENT_STORAGE_DIR: z.string().min(1).max(500).default("./.private-documents"),
  /** "none": manual review only. "mock": simulated results, development and tests only. */
  VERIFICATION_PROVIDER: z.enum(["none", "mock"]).default("none"),
  /** HMAC key for verification-provider webhooks. Webhooks are refused while it is unset. */
  VERIFICATION_WEBHOOK_SECRET: z.preprocess(blankToUndefined, z.string().min(32).optional()),
  /** "none": no conversion. "manual": rates recorded by platform administrators. "mock": simulated, development and tests only. */
  EXCHANGE_RATE_PROVIDER: z.enum(["none", "manual", "mock"]).default("none"),
  EXCHANGE_QUOTE_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),
  /** Conversion fee in basis points (100 = 1 %). Applied to every quote. */
  EXCHANGE_QUOTE_FEE_BPS: z.coerce.number().int().min(0).max(1000).default(0),
  /** "none": no fiat payouts. "mock": simulated payouts, development and tests only. */
  PAYOUT_PROVIDER: z.enum(["none", "mock"]).default("none"),
  /** Sanctions/watchlist screening. "none": screening is reported as not performed. "mock": simulated, development and tests only. */
  SCREENING_PROVIDER: z.enum(["none", "mock"]).default("none"),
  /** Blockchain analytics for wallets. "none": wallet risk is reported as unavailable. "mock": simulated, development and tests only. */
  WALLET_RISK_PROVIDER: z.enum(["none", "mock"]).default("none"),
  /** Score bands for MEDIUM, HIGH and CRITICAL, ascending. Platform settings, not AML standards. */
  RISK_LEVEL_THRESHOLDS: z
    .string()
    .default("25,50,75")
    .transform((value, ctx) => {
      const parts = value.split(",").map((part) => Number(part.trim()));
      const [medium, high, critical] = parts;
      if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part) || part < 1 || part > 100) || !(medium! < high! && high! < critical!)) {
        ctx.addIssue({ code: "custom", message: "RISK_LEVEL_THRESHOLDS must be three ascending integers between 1 and 100" });
        return z.NEVER;
      }
      return { medium: medium!, high: high!, critical: critical! };
    }),
  /** Risk levels that hold a payout for manual review. */
  RISK_PAYOUT_HOLD_LEVELS: z
    .string()
    .default("HIGH,CRITICAL")
    .transform((value, ctx) => {
      const levels = value.split(",").map((part) => part.trim().toUpperCase()).filter(Boolean);
      const allowed = ["MEDIUM", "HIGH", "CRITICAL"];
      if (levels.length === 0 || levels.some((level) => !allowed.includes(level)) || !levels.includes("CRITICAL")) {
        ctx.addIssue({ code: "custom", message: "RISK_PAYOUT_HOLD_LEVELS must list MEDIUM, HIGH or CRITICAL and always include CRITICAL" });
        return z.NEVER;
      }
      return levels as Array<"MEDIUM" | "HIGH" | "CRITICAL">;
    }),
  /** Triggered rules at or above this severity raise an alert. */
  RISK_ALERT_MIN_SEVERITY: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
  /** When true, a payout needs a clear (or reviewer-cleared) sanctions screening of the business. */
  RISK_REQUIRE_SCREENING_FOR_PAYOUT: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  RISK_CASE_REVIEW_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(72),
  /**
   * How refunds are executed. "none": refunds can be requested and approved but not executed.
   * "mock": simulated transactions, development and tests only. "sui-wallet": the merchant signs the
   * refund in their own wallet and the API verifies the transaction on chain. Never on Mainnet here.
   */
  REFUND_PROVIDER: z.enum(["none", "mock", "sui-wallet"]).default("none"),
  /**
   * Refunds at or above these amounts also need a platform reviewer's approval, keyed by the paid
   * asset's registry currency: "USDC:500,SUI:100". An asset with no entry always needs it.
   */
  REFUND_PLATFORM_APPROVAL_THRESHOLDS: z
    .string()
    .default("")
    .transform((value, ctx) => {
      const out: Record<string, string> = {};
      for (const part of value.split(",").map((item) => item.trim()).filter(Boolean)) {
        const match = /^([A-Z][A-Z0-9]{1,9}):(\d{1,18}(?:\.\d{1,18})?)$/.exec(part);
        if (!match) {
          ctx.addIssue({ code: "custom", message: "REFUND_PLATFORM_APPROVAL_THRESHOLDS must look like USDC:500,SUI:100" });
          return z.NEVER;
        }
        out[match[1]!] = match[2]!;
      }
      return out;
    }),
  /**
   * LIVE merchant API keys can be created but every request with one is refused.
   * This release refuses "true": live financial operations are not enabled.
   */
  LIVE_API_KEYS_ENABLED: z.enum(["true", "false"]).default("false"),
  /** Requests per minute for one API key, and for all keys of one business together. */
  API_KEY_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(120),
  API_BUSINESS_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(600),
  /** 32-byte key (64 hex characters or base64) that encrypts webhook signing secrets at rest. */
  WEBHOOK_SECRET_ENCRYPTION_KEY: z.preprocess(
    blankToUndefined,
    z
      .string()
      .refine((value) => decodeKey(value) !== null, "WEBHOOK_SECRET_ENCRYPTION_KEY must be 32 bytes as 64 hex characters or base64")
      .optional(),
  ),
  /** Development only: lets webhooks reach localhost and private networks. */
  WEBHOOK_ALLOW_PRIVATE_TARGETS: z.enum(["true", "false"]).default("false"),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
  WEBHOOK_RETRY_BASE_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
  SENSITIVE_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(30),
  EMAIL_PROVIDER: z.enum(["log", "resend"]).default("log"),
  EMAIL_FROM: z.preprocess(blankToUndefined, z.string().min(3).max(200).optional()),
  RESEND_API_KEY: z.preprocess(blankToUndefined, z.string().min(8).optional()),
  RESEND_API_URL: z.url().default("https://api.resend.com/emails"),
  EMAIL_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  EMAIL_RETRY_BASE_MS: z.coerce.number().int().min(10).max(3_600_000).default(30_000),
  NOTIFICATION_WORKERS: z.enum(["inline", "off"]).default("inline"),
  NOTIFICATION_QUEUE_PREFIX: z.string().regex(/^[a-z0-9:_-]{1,40}$/).default("suitrade"),
  INVOICE_DUE_SOON_DAYS: z.coerce.number().int().min(1).max(30).default(3),
  INVOICE_OVERDUE_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  PAYMENT_INTENT_WARNING_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  REMINDER_INVOICE_CRON: z.string().min(9).max(100).default("0 * * * *"),
  REMINDER_PAYMENT_INTENT_CRON: z.string().min(9).max(100).default("*/15 * * * *"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "environment").join(", ");
  throw new Error(`Invalid environment configuration: ${fields}`);
}

if (parsed.data.EMAIL_PROVIDER === "resend" && (!parsed.data.RESEND_API_KEY || !parsed.data.EMAIL_FROM)) {
  throw new Error("EMAIL_PROVIDER=resend requires RESEND_API_KEY and EMAIL_FROM");
}

if (
  parsed.data.NODE_ENV === "production" &&
  (parsed.data.JWT_SECRET.includes("replace-with") || parsed.data.SESSION_SECRET.includes("replace-with"))
) {
  throw new Error("Replace JWT_SECRET and SESSION_SECRET before running in production");
}

const deployment = parsed.data;
if (deployment.MAINNET_PAYMENTS_ENABLED === "true") {
  const missing = [
    deployment.APP_ENV !== "production" && "APP_ENV=production",
    deployment.SUI_NETWORK !== "mainnet" && "SUI_NETWORK=mainnet",
    deployment.PAYMENTS_ENABLED !== "true" && "PAYMENTS_ENABLED=true",
    !deployment.MAINNET_APPROVAL_REFERENCE && "MAINNET_APPROVAL_REFERENCE",
    (!deployment.SUI_PACKAGE_ID || !deployment.SUI_REGISTRY_ID) && "SUI_PACKAGE_ID and SUI_REGISTRY_ID",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`MAINNET_PAYMENTS_ENABLED=true also needs: ${missing.join(", ")}`);
  }
}
if (deployment.APP_ENV === "production") {
  if (deployment.NODE_ENV !== "production") throw new Error("APP_ENV=production requires NODE_ENV=production");
  if (!deployment.APP_URL.startsWith("https://")) throw new Error("APP_ENV=production requires an https APP_URL");
  if (deployment.COOKIE_SECURE === "false") throw new Error("APP_ENV=production requires secure cookies");
  if (deployment.EMAIL_PROVIDER !== "resend") throw new Error("APP_ENV=production requires a real email provider");
}
const developmentOnly = deployment.APP_ENV === "development" && deployment.NODE_ENV !== "production";
if (deployment.VERIFICATION_PROVIDER === "mock" && !developmentOnly) {
  throw new Error("VERIFICATION_PROVIDER=mock is only allowed in development and tests");
}
if (deployment.EXCHANGE_RATE_PROVIDER === "mock" && !developmentOnly) {
  throw new Error("EXCHANGE_RATE_PROVIDER=mock is only allowed in development and tests");
}
if (deployment.SCREENING_PROVIDER === "mock" && !developmentOnly) {
  throw new Error("SCREENING_PROVIDER=mock is only allowed in development and tests");
}
if (deployment.WALLET_RISK_PROVIDER === "mock" && !developmentOnly) {
  throw new Error("WALLET_RISK_PROVIDER=mock is only allowed in development and tests");
}
if (deployment.REFUND_PROVIDER === "mock" && !developmentOnly) {
  throw new Error("REFUND_PROVIDER=mock is only allowed in development and tests");
}
if (deployment.REFUND_PROVIDER !== "none" && deployment.SUI_NETWORK === "mainnet") {
  throw new Error("Refund execution is not enabled on Mainnet");
}
if (deployment.LIVE_API_KEYS_ENABLED === "true") {
  throw new Error("LIVE_API_KEYS_ENABLED=true is refused: live merchant API keys are not enabled in this release");
}
if (deployment.WEBHOOK_ALLOW_PRIVATE_TARGETS === "true" && !developmentOnly) {
  throw new Error("WEBHOOK_ALLOW_PRIVATE_TARGETS=true is only allowed in development and tests");
}
if (deployment.APP_ENV !== "development" && !deployment.WEBHOOK_SECRET_ENCRYPTION_KEY) {
  throw new Error(`APP_ENV=${deployment.APP_ENV} requires WEBHOOK_SECRET_ENCRYPTION_KEY`);
}
if (deployment.PAYOUT_PROVIDER === "mock" && !developmentOnly) {
  throw new Error("PAYOUT_PROVIDER=mock is only allowed in development and tests");
}

export const env = {
  nodeEnv: parsed.data.NODE_ENV,
  port: parsed.data.PORT,
  databaseUrl: parsed.data.DATABASE_URL,
  redisUrl: parsed.data.REDIS_URL,
  jwtSecret: parsed.data.JWT_SECRET,
  sessionSecret: parsed.data.SESSION_SECRET,
  appUrl: new URL(parsed.data.APP_URL).origin,
  apiUrl: new URL(parsed.data.API_URL).origin,
  suiNetwork: parsed.data.SUI_NETWORK,
  suiRpcUrl: parsed.data.SUI_RPC_URL,
  suiPackageId: parsed.data.SUI_PACKAGE_ID?.toLowerCase(),
  suiRegistryId: parsed.data.SUI_REGISTRY_ID?.toLowerCase(),
  logLevel: parsed.data.LOG_LEVEL,
  cookieSecure: parsed.data.COOKIE_SECURE
    ? parsed.data.COOKIE_SECURE === "true"
    : parsed.data.NODE_ENV === "production",
  trustProxy: parsed.data.TRUST_PROXY === "true",
  authRateLimitMax: parsed.data.AUTH_RATE_LIMIT_MAX,
  sessionTtlSeconds: parsed.data.SESSION_TTL_HOURS * 60 * 60,
  isProduction: parsed.data.NODE_ENV === "production",
  appEnv: parsed.data.APP_ENV,
  paymentsEnabled: parsed.data.PAYMENTS_ENABLED === "true",
  mainnetPaymentsEnabled: parsed.data.MAINNET_PAYMENTS_ENABLED === "true",
  mainnetApprovalReference: parsed.data.MAINNET_APPROVAL_REFERENCE,
  sensitiveRateLimitMax: parsed.data.SENSITIVE_RATE_LIMIT_MAX,
  loginMaxFailures: parsed.data.LOGIN_MAX_FAILURES,
  loginFailureWindowMinutes: parsed.data.LOGIN_FAILURE_WINDOW_MINUTES,
  loginLockMinutes: parsed.data.LOGIN_LOCK_MINUTES,
  passwordResetTtlMinutes: parsed.data.PASSWORD_RESET_TTL_MINUTES,
  documentStorageDir: parsed.data.DOCUMENT_STORAGE_DIR,
  verificationProvider: parsed.data.VERIFICATION_PROVIDER,
  verificationWebhookSecret: parsed.data.VERIFICATION_WEBHOOK_SECRET,
  exchangeRateProvider: parsed.data.EXCHANGE_RATE_PROVIDER,
  exchangeQuoteTtlSeconds: parsed.data.EXCHANGE_QUOTE_TTL_SECONDS,
  exchangeQuoteFeeBps: parsed.data.EXCHANGE_QUOTE_FEE_BPS,
  payoutProvider: parsed.data.PAYOUT_PROVIDER,
  screeningProvider: parsed.data.SCREENING_PROVIDER,
  walletRiskProvider: parsed.data.WALLET_RISK_PROVIDER,
  /** Mutable only so tests can exercise policies. */
  refunds: {
    provider: parsed.data.REFUND_PROVIDER as "none" | "mock" | "sui-wallet",
    platformApprovalThresholds: parsed.data.REFUND_PLATFORM_APPROVAL_THRESHOLDS as Record<string, string>,
  },
  /** Mutable only so tests can exercise limits; production reads the environment once at start-up. */
  merchantApi: {
    liveKeysEnabled: false as boolean,
    keyRateLimitPerMinute: parsed.data.API_KEY_RATE_LIMIT_PER_MINUTE,
    businessRateLimitPerMinute: parsed.data.API_BUSINESS_RATE_LIMIT_PER_MINUTE,
  },
  /** Mutable only so tests can exercise policies. */
  webhooks: {
    /**
     * Unset in development: a key is derived from SESSION_SECRET so the portal works locally.
     * Every other APP_ENV must set WEBHOOK_SECRET_ENCRYPTION_KEY (checked above).
     */
    encryptionKey: parsed.data.WEBHOOK_SECRET_ENCRYPTION_KEY
      ? decodeKey(parsed.data.WEBHOOK_SECRET_ENCRYPTION_KEY)!
      : null,
    allowPrivateTargets: parsed.data.WEBHOOK_ALLOW_PRIVATE_TARGETS === "true",
    requireHttps: parsed.data.APP_ENV !== "development",
    maxAttempts: parsed.data.WEBHOOK_MAX_ATTEMPTS,
    retryBaseSeconds: parsed.data.WEBHOOK_RETRY_BASE_SECONDS,
    timeoutMs: parsed.data.WEBHOOK_TIMEOUT_MS,
  },
  /** Mutable only so tests can exercise policies; production reads the environment once at start-up. */
  risk: {
    thresholds: parsed.data.RISK_LEVEL_THRESHOLDS,
    payoutHoldLevels: parsed.data.RISK_PAYOUT_HOLD_LEVELS as Array<"MEDIUM" | "HIGH" | "CRITICAL">,
    alertMinimumSeverity: parsed.data.RISK_ALERT_MIN_SEVERITY as "LOW" | "MEDIUM" | "HIGH" | "CRITICAL",
    requireScreeningForPayout: parsed.data.RISK_REQUIRE_SCREENING_FOR_PAYOUT,
    caseReviewHours: parsed.data.RISK_CASE_REVIEW_HOURS,
  },
  email: {
    provider: parsed.data.EMAIL_PROVIDER,
    from: parsed.data.EMAIL_FROM ?? "SuiTrade Africa <no-reply@localhost>",
    resendApiKey: parsed.data.RESEND_API_KEY,
    resendApiUrl: parsed.data.RESEND_API_URL,
    maxAttempts: parsed.data.EMAIL_MAX_ATTEMPTS,
    retryBaseMs: parsed.data.EMAIL_RETRY_BASE_MS,
  },
  notifications: {
    workers: parsed.data.NOTIFICATION_WORKERS,
    queuePrefix: parsed.data.NOTIFICATION_QUEUE_PREFIX,
    invoiceDueSoonDays: parsed.data.INVOICE_DUE_SOON_DAYS,
    invoiceOverdueLookbackDays: parsed.data.INVOICE_OVERDUE_LOOKBACK_DAYS,
    paymentIntentWarningMinutes: parsed.data.PAYMENT_INTENT_WARNING_MINUTES,
    invoiceReminderCron: parsed.data.REMINDER_INVOICE_CRON,
    paymentIntentReminderCron: parsed.data.REMINDER_PAYMENT_INTENT_CRON,
  },
};
