import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";
import { requestContext } from "./middleware/request-context";
import { accountRouter } from "./modules/account/account.router";
import { auditRouter } from "./modules/audit-logs/audit.router";
import { authRouter } from "./modules/auth/auth.router";
import { businessRouter, invitationRouter, verificationReviewRouter } from "./modules/businesses/business.router";
import { dashboardRouter } from "./modules/dashboard/dashboard.router";
import { businessCurrencyRouter, currencyRouter, exchangeQuoteRouter, exchangeRateRouter } from "./modules/exchange/exchange.router";
import { healthRouter } from "./modules/health/health.router";
import { invoiceRouter } from "./modules/invoices/invoice.router";
import { notificationPreferenceRouter, notificationRouter } from "./modules/notifications/notification.router";
import { onboardingRouter, verificationWebhookRouter } from "./modules/onboarding/onboarding.router";
import { platformRouter } from "./modules/platform/platform.router";
import { disputeAdminRouter, disputeRouter, refundAdminRouter, refundRouter } from "./modules/disputes/dispute.router";
import { riskAdminRouter, screeningAdminRouter } from "./modules/risk/risk.router";
import { developerAdminRouter, developerRouter } from "./modules/developer/developer.router";
import { v1Router } from "./modules/developer/v1.router";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (env.trustProxy) app.set("trust proxy", 1);
  app.set("query parser", "simple");
  // First, so every response (including body-parser errors) carries a request id.
  app.use(requestContext);
  app.use(helmet());
  app.use(cors({ origin: env.appUrl, credentials: true }));
  // Raw body, so the webhook signature is checked over the exact bytes received.
  app.use("/api/webhooks/verification", verificationWebhookRouter);
  app.use(express.json({ limit: "512kb" }));
  app.use(cookieParser());
  app.use("/api/health", healthRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/account", accountRouter);
  app.use("/api/businesses", businessRouter);
  app.use("/api/businesses", businessCurrencyRouter);
  app.use("/api/invitations", invitationRouter);
  app.use("/api/onboarding", onboardingRouter);
  app.use("/api/verifications", verificationReviewRouter);
  app.use("/api/invoices", invoiceRouter);
  app.use("/api/notifications", notificationRouter);
  app.use("/api/notification-preferences", notificationPreferenceRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/audit-logs", auditRouter);
  app.use("/api/platform", platformRouter);
  app.use("/api/currencies", currencyRouter);
  app.use("/api/exchange-rates", exchangeRateRouter);
  app.use("/api/exchange-quotes", exchangeQuoteRouter);
  app.use("/api/admin/risk", riskAdminRouter);
  app.use("/api/admin/screening", screeningAdminRouter);
  app.use("/api/disputes", disputeRouter);
  app.use("/api/admin/disputes", disputeAdminRouter);
  app.use("/api/refunds", refundRouter);
  app.use("/api/admin/refunds", refundAdminRouter);
  app.use("/api/developer", developerRouter);
  app.use("/api/admin/developer", developerAdminRouter);
  // Public merchant API: API keys only, never session cookies.
  app.use("/api/v1", v1Router);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
