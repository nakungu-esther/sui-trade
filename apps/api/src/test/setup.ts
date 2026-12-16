process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef-suitrade";
process.env.SESSION_SECRET = "test-session-secret-0123456789-suitrade";
process.env.DATABASE_URL = "postgresql://suitrade:suitrade@localhost:5432/suitrade_test?schema=public";
process.env.APP_URL = "http://localhost:3000";
process.env.API_URL = "http://localhost:4000";
process.env.COOKIE_SECURE = "false";
process.env.AUTH_RATE_LIMIT_MAX = "1000";
process.env.SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.EMAIL_PROVIDER = "log";
process.env.NOTIFICATION_WORKERS = "off";
process.env.SUI_NETWORK = "testnet";
process.env.TRUST_PROXY = "false";
delete process.env.REDIS_URL;
delete process.env.SUI_PACKAGE_ID;
delete process.env.SUI_REGISTRY_ID;
process.env.DOCUMENT_STORAGE_DIR = "./.private-documents-test";
process.env.VERIFICATION_PROVIDER = "mock";
process.env.EXCHANGE_RATE_PROVIDER = "mock";
process.env.PAYOUT_PROVIDER = "mock";
process.env.SCREENING_PROVIDER = "mock";
process.env.REFUND_PROVIDER = "mock";
process.env.WALLET_RISK_PROVIDER = "mock";
process.env.EXCHANGE_QUOTE_FEE_BPS = "0";
process.env.WEBHOOK_SECRET_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = "true";
process.env.LIVE_API_KEYS_ENABLED = "false";
process.env.VERIFICATION_WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdef";

// Background notification work must finish before the next test truncates the tables.
// Imported lazily so the environment above is in place before config loads.
const { afterEach } = await import("vitest");
afterEach(async () => {
  const { drainNotificationEvents } = await import("../modules/notifications/events");
  const { setEmailProvider } = await import("../modules/notifications/email/provider");
  const { settlePasswordResets } = await import("../modules/auth/password.service");
  const { settleEmailVerifications } = await import("../modules/auth/email-verification.service");
  await settlePasswordResets();
  await settleEmailVerifications();
  await drainNotificationEvents();
  const { drainMerchantEvents } = await import("../modules/developer/merchant-events");
  const { drainApiUsageWrites } = await import("../modules/developer/api-auth");
  await drainMerchantEvents();
  await drainApiUsageWrites();
  setEmailProvider(null);
});

export {};
