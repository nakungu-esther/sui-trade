import {
  createExchangeQuoteSchema,
  currencyCodeSchema,
  exchangeQuoteListQuerySchema,
  exchangeRateQuerySchema,
  manualExchangeRateSchema,
  revokeExchangeRateSchema,
  updateCurrencySchema,
} from "@suitrade/validation";
import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { roleHasPermission } from "@suitrade/shared";
import { listCurrencies, setCurrencyEnabled } from "../../lib/currencies";
import { AppError } from "../../lib/errors";
import { asyncHandler, parseBody, requestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { requireBusinessPermission, requirePlatformRole } from "../../middleware/authorize";
import { csrfMiddleware } from "../../middleware/csrf";
import { idempotencyMiddleware } from "../../middleware/idempotency";
import { createQuote, getQuote, listBusinessQuotes } from "./quote.service";
import { providerInfo, rateHistory, recordManualRate, revokeRate } from "./rate.service";
import { currencySummary } from "./summary.service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function param(req: Request, name: string): string {
  const value = req.params[name];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function uuidParam(req: Request, name: string, label: string): string {
  const id = param(req, name);
  if (!UUID.test(id)) throw new AppError(404, "NOT_FOUND", `${label} not found`);
  return id;
}

/** Quote creation must be retry-safe: a repeated request with the same key returns the same quote. */
function requireIdempotencyKey(req: Request, _res: Response, next: NextFunction): void {
  if (!req.header("idempotency-key")) {
    next(new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header with this request"));
    return;
  }
  next();
}

// Currencies ---------------------------------------------------------------------------------
export const currencyRouter = Router();

/** Public: the enabled registry. Codes, names, symbols and decimal places only. */
currencyRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: { currencies: await listCurrencies() } });
  }),
);

currencyRouter.get(
  "/all",
  authenticate,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: { currencies: await listCurrencies({ includeDisabled: true }) } });
  }),
);

currencyRouter.patch(
  "/:code",
  authenticate,
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const code = parseBody(currencyCodeSchema, param(req, "code"));
    const input = parseBody(updateCurrencySchema, req.body);
    const currency = await setCurrencyEnabled(code, input.enabled, input.reason, req.user.id, requestMeta(req));
    res.json({ success: true, data: { currency } });
  }),
);

// Exchange rates -----------------------------------------------------------------------------
export const exchangeRateRouter = Router();

exchangeRateRouter.use(authenticate);

exchangeRateRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = parseBody(exchangeRateQuerySchema, req.query);
    const [provider, rates] = await Promise.all([providerInfo(), rateHistory(query)]);
    res.json({ success: true, data: { provider, rates } });
  }),
);

exchangeRateRouter.post(
  "/",
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(manualExchangeRateSchema, req.body);
    const rate = await recordManualRate(input, req.user.id, requestMeta(req));
    res.status(201).json({ success: true, data: { rate } });
  }),
);

exchangeRateRouter.post(
  "/:rateId/revoke",
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(revokeExchangeRateSchema, req.body);
    const rate = await revokeRate(uuidParam(req, "rateId", "Rate"), input.reason, req.user.id, requestMeta(req));
    res.json({ success: true, data: { rate } });
  }),
);

// Exchange quotes ----------------------------------------------------------------------------
export const exchangeQuoteRouter = Router();

exchangeQuoteRouter.use(authenticate);

const quoteLimiter = sensitiveActionLimiter({ limit: 60 });

/** Creates a PREVIEW quote. Payment and payout quotes are created by those flows, not by this endpoint. */
exchangeQuoteRouter.post(
  "/",
  quoteLimiter,
  csrfMiddleware,
  requireIdempotencyKey,
  idempotencyMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(createExchangeQuoteSchema, req.body);
    const member = await prisma.businessMember.findUnique({
      where: { businessId_userId: { businessId: input.businessId, userId: req.user.id } },
      select: { role: true },
    });
    if (!member || !roleHasPermission(member.role, "business:view")) throw new AppError(404, "NOT_FOUND", "Business not found");
    const quote = await createQuote(
      {
        businessId: input.businessId,
        sourceCurrency: input.sourceCurrency,
        targetCurrency: input.targetCurrency,
        sourceAmount: input.sourceAmount,
        purpose: "PREVIEW",
        createdByUserId: req.user.id,
      },
      requestMeta(req),
    );
    res.status(201).json({ success: true, data: { quote } });
  }),
);

exchangeQuoteRouter.get(
  "/:quoteId",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const quote = await getQuote(uuidParam(req, "quoteId", "Quote"), req.user.id);
    res.json({ success: true, data: { quote } });
  }),
);

// Business-scoped ----------------------------------------------------------------------------
export const businessCurrencyRouter = Router();

businessCurrencyRouter.use(authenticate);

businessCurrencyRouter.get(
  "/:businessId/exchange-quotes",
  requireBusinessPermission("business:view"),
  asyncHandler(async (req, res) => {
    const query = parseBody(exchangeQuoteListQuerySchema, req.query);
    const quotes = await listBusinessQuotes(req.businessId as string, query.limit);
    res.json({ success: true, data: { quotes } });
  }),
);

businessCurrencyRouter.get(
  "/:businessId/currency-summary",
  requireBusinessPermission("report:view"),
  asyncHandler(async (req, res) => {
    const summary = await currencySummary(req.businessId as string);
    res.json({ success: true, data: { summary } });
  }),
);
