import { invoiceBodySchema, invoiceListQuerySchema, updateInvoiceSchema } from "@suitrade/validation";
import { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { AppError, validationDetails } from "../../lib/errors";
import { asyncHandler, firstQuery, parseBody, requestMeta } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { csrfMiddleware } from "../../middleware/csrf";
import {
  cancelInvoice,
  createInvoice,
  getInvoice,
  getPublicInvoice,
  issueInvoice,
  listInvoices,
  rotatePublicLink,
  updateInvoice,
} from "./invoice.service";

/** Shared per-user budget for actions that notify other people or send email. */
const sensitiveLimiter = sensitiveActionLimiter();

export const invoiceRouter = Router();

/** Tokens carry 256 bits, so guessing is not practical; this limit stops scraping and noisy probing. */
const publicInvoiceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `public-invoice:${ipKeyGenerator(req.ip ?? "unknown")}`,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: { code: "RATE_LIMITED", message: "Too many requests. Try again later.", requestId: req.requestId },
    });
  },
});

// A public token is 43 base64url characters. Anything else is rejected before a database lookup.
const PUBLIC_TOKEN = /^[A-Za-z0-9_-]{43}$/;

invoiceRouter.get(
  "/public/:token",
  publicInvoiceLimiter,
  asyncHandler(async (req, res) => {
    const token = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
    if (!token || !PUBLIC_TOKEN.test(token)) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    const invoice = await getPublicInvoice(token);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.json({ success: true, data: { invoice } });
  }),
);

invoiceRouter.use(authenticate);

invoiceRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businessId = firstQuery(req.query.businessId);
    const status = firstQuery(req.query.status);
    const q = firstQuery(req.query.q);
    const pageQuery = firstQuery(req.query.page);
    const limit = firstQuery(req.query.limit);
    const parsed = invoiceListQuerySchema.safeParse({
      ...(businessId ? { businessId } : {}),
      ...(status ? { status } : {}),
      ...(q ? { q } : {}),
      ...(pageQuery ? { page: pageQuery } : {}),
      ...(limit ? { limit } : {}),
    });
    if (!parsed.success) {
      throw new AppError(422, "VALIDATION_ERROR", "Request validation failed", validationDetails(parsed.error));
    }
    const result = await listInvoices(req.user.id, parsed.data);
    res.json({ success: true, data: result });
  }),
);

invoiceRouter.post(
  "/",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const invoice = await createInvoice(req.user.id, parseBody(invoiceBodySchema, req.body), requestMeta(req));
    res.status(201).json({ success: true, data: { invoice } });
  }),
);

invoiceRouter.get(
  "/:invoiceId",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const invoiceId = Array.isArray(req.params.invoiceId) ? req.params.invoiceId[0] : req.params.invoiceId;
    if (!invoiceId) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    const invoice = await getInvoice(req.user.id, invoiceId);
    res.json({ success: true, data: { invoice } });
  }),
);

invoiceRouter.patch(
  "/:invoiceId",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const invoiceId = Array.isArray(req.params.invoiceId) ? req.params.invoiceId[0] : req.params.invoiceId;
    if (!invoiceId) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    const invoice = await updateInvoice(req.user.id, invoiceId, parseBody(updateInvoiceSchema, req.body), requestMeta(req));
    res.json({ success: true, data: { invoice } });
  }),
);

invoiceRouter.post(
  "/:invoiceId/issue",
  csrfMiddleware,
  sensitiveLimiter,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const invoiceId = Array.isArray(req.params.invoiceId) ? req.params.invoiceId[0] : req.params.invoiceId;
    if (!invoiceId) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    const invoice = await issueInvoice(req.user.id, invoiceId, requestMeta(req));
    res.json({ success: true, data: { invoice } });
  }),
);

invoiceRouter.post(
  "/:invoiceId/cancel",
  csrfMiddleware,
  sensitiveLimiter,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const invoiceId = Array.isArray(req.params.invoiceId) ? req.params.invoiceId[0] : req.params.invoiceId;
    if (!invoiceId) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    const invoice = await cancelInvoice(req.user.id, invoiceId, requestMeta(req));
    res.json({ success: true, data: { invoice } });
  }),
);

invoiceRouter.post(
  "/:invoiceId/public-link",
  csrfMiddleware,
  sensitiveLimiter,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const invoiceId = Array.isArray(req.params.invoiceId) ? req.params.invoiceId[0] : req.params.invoiceId;
    if (!invoiceId) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    const invoice = await rotatePublicLink(req.user.id, invoiceId, requestMeta(req));
    res.json({ success: true, data: { invoice } });
  }),
);
