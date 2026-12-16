import { API_VERSION, type ApiKeyPermission } from "@suitrade/shared";
import {
  createPaymentLinkSchema,
  v1CreateInvoiceSchema,
  v1InvoiceListQuerySchema,
  v1PaymentLinkListQuerySchema,
  v1PaymentListQuerySchema,
  v1SettlementListQuerySchema,
} from "@suitrade/validation";
import { Router, type Request, type RequestHandler } from "express";
import type { ZodType } from "zod";
import { z } from "zod";
import { AppError } from "../../lib/errors";
import { asyncHandler, firstQuery, parseBody, requestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { idempotencyMiddleware } from "../../middleware/idempotency";
import { createInvoiceForBusiness, expireIfDue, invoiceInclude, issueInvoiceForBusiness, type InvoiceActor } from "../invoices/invoice.service";
import { apiBusinessLimiter, apiIpLimiter, apiKeyLimiter, authenticateApiKey, recordApiUsage, requireApiPermission } from "./api-auth";
import { openApiDocument } from "./openapi";
import { createPaymentLink } from "./payment-link.service";
import { paymentInclude, presentBusiness, presentInvoice, presentPayment, presentPaymentLink, presentSettlement, settlementInclude } from "./presenters";

/**
 * Public merchant API, version 1. Every route is scoped to the business of the API key: TEST keys
 * to the sandbox business, LIVE keys (refused in this release) to the real one. Nothing here reaches
 * administrative routes, other businesses, or payment execution.
 */

export const v1Router = Router();

v1Router.use((_req, res, next) => {
  res.setHeader("SuiTrade-Version", API_VERSION);
  res.setHeader("Cache-Control", "no-store");
  next();
});

v1Router.get("/openapi.json", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json(openApiDocument());
});

v1Router.use(recordApiUsage, apiIpLimiter);

/** Authentication, rate limits and the permission, in that order, on each route. */
function guard(permission: ApiKeyPermission): RequestHandler[] {
  return [authenticateApiKey, apiKeyLimiter, apiBusinessLimiter, requireApiPermission(permission)];
}

function businessOf(req: Request): string {
  if (!req.apiKey) throw new AppError(401, "API_KEY_MISSING", "Authentication required");
  return req.apiKey.businessId;
}

function actorOf(req: Request): InvoiceActor {
  return { userId: null, apiKeyId: req.apiKey!.id, keyPrefix: req.apiKey!.prefix };
}

const uuid = z.uuid();
function idParam(req: Request, what: string): string {
  const raw = req.params.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !uuid.safeParse(value).success) throw new AppError(404, "NOT_FOUND", `${what} not found`);
  return value;
}

function query<T>(schema: ZodType<T>, req: Request): T {
  const flat: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(req.query)) {
    const first = firstQuery(value);
    if (first !== undefined && first !== "") flat[key] = first;
  }
  return parseBody(schema, flat);
}

type ListQuery = { page: number; limit: number; sort: "createdAt" | "-createdAt"; createdFrom?: string; createdTo?: string };

function listWindow(q: ListQuery) {
  const direction = q.sort === "createdAt" ? ("asc" as const) : ("desc" as const);
  return {
    createdAt:
      q.createdFrom || q.createdTo
        ? { ...(q.createdFrom ? { gte: new Date(q.createdFrom) } : {}), ...(q.createdTo ? { lte: new Date(q.createdTo) } : {}) }
        : undefined,
    orderBy: [{ createdAt: direction }, { id: direction }],
    skip: (q.page - 1) * q.limit,
    take: q.limit,
  };
}

function list<T>(items: T[], q: ListQuery, total: number) {
  return { object: "list" as const, items, page: q.page, limit: q.limit, total, hasMore: q.page * q.limit < total };
}

// ---------------------------------------------------------------- business

v1Router.get(
  "/business/profile",
  ...guard("business:read"),
  asyncHandler(async (req, res) => {
    const business = await prisma.business.findUniqueOrThrow({ where: { id: businessOf(req) } });
    res.json({ success: true, data: presentBusiness(business) });
  }),
);

// ---------------------------------------------------------------- invoices

v1Router.post(
  "/invoices",
  ...guard("invoices:write"),
  idempotencyMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(v1CreateInvoiceSchema, req.body);
    const created = await createInvoiceForBusiness(businessOf(req), input, actorOf(req), requestMeta(req));
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: created.id }, include: invoiceInclude });
    res.status(201).json({ success: true, data: presentInvoice(invoice) });
  }),
);

v1Router.get(
  "/invoices",
  ...guard("invoices:read"),
  asyncHandler(async (req, res) => {
    const q = query(v1InvoiceListQuerySchema, req);
    const window = listWindow(q);
    const where = { businessId: businessOf(req), ...(q.status ? { status: q.status } : {}), ...(window.createdAt ? { createdAt: window.createdAt } : {}) };
    const [total, rows] = await prisma.$transaction([
      prisma.invoice.count({ where }),
      prisma.invoice.findMany({ where, include: invoiceInclude, orderBy: window.orderBy, skip: window.skip, take: window.take }),
    ]);
    const items = [];
    for (const row of rows) items.push(presentInvoice(await expireIfDue(row)));
    res.json({ success: true, data: list(items, q, total) });
  }),
);

v1Router.get(
  "/invoices/:id",
  ...guard("invoices:read"),
  asyncHandler(async (req, res) => {
    const invoice = await prisma.invoice.findFirst({ where: { id: idParam(req, "Invoice"), businessId: businessOf(req) }, include: invoiceInclude });
    if (!invoice) throw new AppError(404, "NOT_FOUND", "Invoice not found");
    res.json({ success: true, data: presentInvoice(await expireIfDue(invoice)) });
  }),
);

v1Router.post(
  "/invoices/:id/issue",
  ...guard("invoices:write"),
  idempotencyMiddleware,
  asyncHandler(async (req, res) => {
    const record = await issueInvoiceForBusiness(businessOf(req), idParam(req, "Invoice"), actorOf(req), requestMeta(req));
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: record.id }, include: invoiceInclude });
    res.json({ success: true, data: presentInvoice(invoice, record.publicUrl) });
  }),
);

// ---------------------------------------------------------------- payment links

v1Router.post(
  "/payment-links",
  ...guard("payment_links:write"),
  idempotencyMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(createPaymentLinkSchema, req.body);
    const link = await createPaymentLink(businessOf(req), input, actorOf(req), requestMeta(req));
    res.status(201).json({ success: true, data: link });
  }),
);

v1Router.get(
  "/payment-links",
  ...guard("payment_links:read"),
  asyncHandler(async (req, res) => {
    const q = query(v1PaymentLinkListQuerySchema, req);
    const window = listWindow(q);
    const where = { businessId: businessOf(req), ...(q.status ? { status: q.status } : {}), ...(window.createdAt ? { createdAt: window.createdAt } : {}) };
    const [total, rows] = await prisma.$transaction([
      prisma.paymentLink.count({ where }),
      prisma.paymentLink.findMany({ where, orderBy: window.orderBy, skip: window.skip, take: window.take }),
    ]);
    res.json({ success: true, data: list(rows.map((row) => presentPaymentLink(row)), q, total) });
  }),
);

v1Router.get(
  "/payment-links/:id",
  ...guard("payment_links:read"),
  asyncHandler(async (req, res) => {
    const link = await prisma.paymentLink.findFirst({ where: { id: idParam(req, "Payment link"), businessId: businessOf(req) } });
    if (!link) throw new AppError(404, "NOT_FOUND", "Payment link not found");
    res.json({ success: true, data: presentPaymentLink(link) });
  }),
);

// ---------------------------------------------------------------- payments (read only)

v1Router.get(
  "/payments",
  ...guard("payments:read"),
  asyncHandler(async (req, res) => {
    const q = query(v1PaymentListQuerySchema, req);
    const window = listWindow(q);
    const where = {
      businessId: businessOf(req),
      ...(q.status ? { status: q.status } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
      ...(window.createdAt ? { createdAt: window.createdAt } : {}),
    };
    const [total, rows] = await prisma.$transaction([
      prisma.payment.count({ where }),
      prisma.payment.findMany({ where, include: paymentInclude, orderBy: window.orderBy, skip: window.skip, take: window.take }),
    ]);
    res.json({ success: true, data: list(rows.map(presentPayment), q, total) });
  }),
);

v1Router.get(
  "/payments/:id",
  ...guard("payments:read"),
  asyncHandler(async (req, res) => {
    const payment = await prisma.payment.findFirst({ where: { id: idParam(req, "Payment"), businessId: businessOf(req) }, include: paymentInclude });
    if (!payment) throw new AppError(404, "NOT_FOUND", "Payment not found");
    res.json({ success: true, data: presentPayment(payment) });
  }),
);

// ---------------------------------------------------------------- settlements (read only)

v1Router.get(
  "/settlements",
  ...guard("settlements:read"),
  asyncHandler(async (req, res) => {
    const q = query(v1SettlementListQuerySchema, req);
    const window = listWindow(q);
    const where = {
      businessId: businessOf(req),
      ...(q.status ? { status: q.status } : {}),
      ...(q.paymentId ? { paymentId: q.paymentId } : {}),
      ...(window.createdAt ? { createdAt: window.createdAt } : {}),
    };
    const [total, rows] = await prisma.$transaction([
      prisma.settlement.count({ where }),
      prisma.settlement.findMany({ where, include: settlementInclude, orderBy: window.orderBy, skip: window.skip, take: window.take }),
    ]);
    res.json({ success: true, data: list(rows.map(presentSettlement), q, total) });
  }),
);

v1Router.get(
  "/settlements/:id",
  ...guard("settlements:read"),
  asyncHandler(async (req, res) => {
    const settlement = await prisma.settlement.findFirst({ where: { id: idParam(req, "Settlement"), businessId: businessOf(req) }, include: settlementInclude });
    if (!settlement) throw new AppError(404, "NOT_FOUND", "Settlement not found");
    res.json({ success: true, data: presentSettlement(settlement) });
  }),
);

/** Unknown v1 paths answer in the API's own error format. */
v1Router.use((req, res) => {
  res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "No such API endpoint", requestId: req.requestId } });
});

/** Route templates, for the OpenAPI consistency test. */
export function v1RouteTemplates(): string[] {
  const stack = (v1Router as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack;
  return stack
    .filter((layer) => layer.route)
    .flatMap((layer) => Object.keys(layer.route!.methods).map((method) => `${method.toUpperCase()} ${layer.route!.path}`));
}
