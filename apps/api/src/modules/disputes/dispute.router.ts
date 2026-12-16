import {
  adminDisputeQuerySchema,
  adminRefundQuerySchema,
  approveRefundSchema,
  assignDisputeSchema,
  cancelRefundSchema,
  closeDisputeSchema,
  createDisputeSchema,
  createRefundSchema,
  disputeNoteSchema,
  disputeQuerySchema,
  disputeReportQuerySchema,
  disputeResponseSchema,
  escalateDisputeSchema,
  refundQuerySchema,
  rejectRefundSchema,
  requestDisputeInformationSchema,
  resolveDisputeSchema,
  submitRefundTransactionSchema,
} from "@suitrade/validation";
import express, { Router, type Request, type Response } from "express";
import type { ZodType } from "zod";
import { AppError } from "../../lib/errors";
import { asyncHandler, firstQuery, parseBody, requestMeta } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { requirePlatformRole } from "../../middleware/authorize";
import { csrfMiddleware } from "../../middleware/csrf";
import { idempotencyMiddleware } from "../../middleware/idempotency";
import { MAX_DOCUMENT_BYTES } from "../businesses/verification.service";
import {
  addEvidence,
  addInternalNote,
  adminGetDispute,
  adminListDisputes,
  assignDispute,
  closeDispute,
  disputeReport,
  EVIDENCE_TYPES,
  escalateDispute,
  getDispute,
  listDisputes,
  openDispute,
  readEvidence,
  requestInformation,
  resolveDispute,
  respondToDispute,
} from "./dispute.service";
import { listRefundablePayments, type Viewer } from "./payments";
import {
  adminGetRefund,
  adminListRefunds,
  approveRefund,
  cancelRefund,
  createRefund,
  executeRefund,
  getRefund,
  listRefunds,
  platformApproveRefund,
  rejectRefund,
  submitRefundTransaction,
  verifyRefund,
} from "./refund.service";

/**
 * Disputes and refunds.
 * - /api/disputes, /api/refunds: business members, by business permission. Someone outside the
 *   business gets 404.
 * - /api/admin/disputes, /api/admin/refunds: risk reviewers and platform administrators who are not
 *   members of the business concerned.
 * Evidence is streamed through the API only; there is no public URL to any file.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idParam(req: Request, name: string, label: string): string {
  const raw = req.params[name];
  const value = (Array.isArray(raw) ? raw[0] : raw) ?? "";
  if (!UUID.test(value)) throw new AppError(404, "NOT_FOUND", `${label} not found`);
  return value;
}

function viewer(req: Request): Viewer {
  if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  return { id: req.user.id, platformRole: req.user.platformRole };
}

function query<T>(schema: ZodType<T>, req: Request): T {
  const flat = Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, firstQuery(value)]));
  return parseBody(schema, flat);
}

const writeLimiter = sensitiveActionLimiter({ limit: 60 });
const uploadLimiter = sensitiveActionLimiter({ limit: 20 });

function readUpload(req: Request) {
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!Buffer.isBuffer(req.body) || !EVIDENCE_TYPES.includes(contentType)) {
    throw new AppError(415, "DOCUMENT_TYPE", "Upload a PDF, JPEG or PNG file");
  }
  const fileName = firstQuery(req.query.fileName);
  if (typeof fileName !== "string" || fileName.trim().length === 0 || fileName.length > 180) {
    throw new AppError(422, "VALIDATION_ERROR", "Give the file a name");
  }
  return { fileName, contentType, bytes: new Uint8Array(req.body) };
}

function sendFile(res: Response, file: { bytes: Uint8Array; contentType: string; fileName: string }) {
  const safeName = file.fileName.replace(/[^A-Za-z0-9._ -]/g, "_");
  res.setHeader("Content-Type", file.contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(Buffer.from(file.bytes));
}

const rawEvidence = express.raw({ type: EVIDENCE_TYPES, limit: MAX_DOCUMENT_BYTES });

// ---------------------------------------------------------------- merchant disputes

export const disputeRouter = Router();
disputeRouter.use(authenticate);

disputeRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { disputes: await listDisputes(viewer(req), query(disputeQuerySchema, req)) } });
  }),
);

disputeRouter.post(
  "/",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const dispute = await openDispute(parseBody(createDisputeSchema, req.body), viewer(req), requestMeta(req));
    res.status(201).json({ success: true, data: { dispute } });
  }),
);

disputeRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { dispute: await getDispute(idParam(req, "id", "Dispute"), viewer(req)) } });
  }),
);

disputeRouter.post(
  "/:id/respond",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { message } = parseBody(disputeResponseSchema, req.body);
    res.json({ success: true, data: { dispute: await respondToDispute(idParam(req, "id", "Dispute"), message, viewer(req), requestMeta(req)) } });
  }),
);

/** The body is the raw file; ?fileName=… names it. */
disputeRouter.post(
  "/:id/evidence",
  uploadLimiter,
  csrfMiddleware,
  rawEvidence,
  asyncHandler(async (req, res) => {
    const dispute = await addEvidence(idParam(req, "id", "Dispute"), readUpload(req), viewer(req), false, requestMeta(req));
    res.status(201).json({ success: true, data: { dispute } });
  }),
);

disputeRouter.get(
  "/:id/evidence/:evidenceId",
  asyncHandler(async (req, res) => {
    sendFile(res, await readEvidence(idParam(req, "id", "Dispute"), idParam(req, "evidenceId", "Evidence"), viewer(req), false, requestMeta(req)));
  }),
);

// ---------------------------------------------------------------- reviewer disputes

export const disputeAdminRouter = Router();
disputeAdminRouter.use(authenticate, requirePlatformRole("RISK_REVIEWER", "PLATFORM_ADMIN"));

disputeAdminRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { disputes: await adminListDisputes(viewer(req), query(adminDisputeQuerySchema, req)) } });
  }),
);

disputeAdminRouter.get(
  "/report",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { report: await disputeReport(query(disputeReportQuerySchema, req)) } });
  }),
);

disputeAdminRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { dispute: await adminGetDispute(idParam(req, "id", "Dispute"), viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/assign",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(assignDisputeSchema, req.body);
    res.json({ success: true, data: { dispute: await assignDispute(idParam(req, "id", "Dispute"), input.reviewerId, input.reason, viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/request-information",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { message } = parseBody(requestDisputeInformationSchema, req.body);
    res.json({ success: true, data: { dispute: await requestInformation(idParam(req, "id", "Dispute"), message, viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/notes",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { note } = parseBody(disputeNoteSchema, req.body);
    res.json({ success: true, data: { dispute: await addInternalNote(idParam(req, "id", "Dispute"), note, viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/escalate",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { reason } = parseBody(escalateDisputeSchema, req.body);
    res.json({ success: true, data: { dispute: await escalateDispute(idParam(req, "id", "Dispute"), reason, viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/resolve",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(resolveDisputeSchema, req.body);
    res.json({ success: true, data: { dispute: await resolveDispute(idParam(req, "id", "Dispute"), input, viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/close",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { reason } = parseBody(closeDisputeSchema, req.body ?? {});
    res.json({ success: true, data: { dispute: await closeDispute(idParam(req, "id", "Dispute"), reason, viewer(req), requestMeta(req)) } });
  }),
);

disputeAdminRouter.post(
  "/:id/evidence",
  uploadLimiter,
  csrfMiddleware,
  rawEvidence,
  asyncHandler(async (req, res) => {
    const dispute = await addEvidence(idParam(req, "id", "Dispute"), readUpload(req), viewer(req), true, requestMeta(req));
    res.status(201).json({ success: true, data: { dispute } });
  }),
);

disputeAdminRouter.get(
  "/:id/evidence/:evidenceId",
  asyncHandler(async (req, res) => {
    sendFile(res, await readEvidence(idParam(req, "id", "Dispute"), idParam(req, "evidenceId", "Evidence"), viewer(req), true, requestMeta(req)));
  }),
);

// ---------------------------------------------------------------- merchant refunds

export const refundRouter = Router();
refundRouter.use(authenticate);

/** Verified payments with their refund balances. Declared before /:id. */
refundRouter.get(
  "/payments",
  asyncHandler(async (req, res) => {
    const businessId = firstQuery(req.query.businessId);
    const payments = await listRefundablePayments(viewer(req), typeof businessId === "string" && UUID.test(businessId) ? businessId : undefined);
    res.json({ success: true, data: { payments } });
  }),
);

refundRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { refunds: await listRefunds(viewer(req), query(refundQuerySchema, req)) } });
  }),
);

refundRouter.post(
  "/",
  writeLimiter,
  csrfMiddleware,
  idempotencyMiddleware,
  asyncHandler(async (req, res) => {
    const refund = await createRefund(parseBody(createRefundSchema, req.body), viewer(req), requestMeta(req));
    res.status(201).json({ success: true, data: { refund } });
  }),
);

refundRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { refund: await getRefund(idParam(req, "id", "Refund"), viewer(req)) } });
  }),
);

refundRouter.post(
  "/:id/approve",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    parseBody(approveRefundSchema, req.body ?? {});
    res.json({ success: true, data: { refund: await approveRefund(idParam(req, "id", "Refund"), viewer(req), requestMeta(req)) } });
  }),
);

refundRouter.post(
  "/:id/reject",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { reason } = parseBody(rejectRefundSchema, req.body);
    res.json({ success: true, data: { refund: await rejectRefund(idParam(req, "id", "Refund"), viewer(req), reason, "business", requestMeta(req)) } });
  }),
);

refundRouter.post(
  "/:id/cancel",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { reason } = parseBody(cancelRefundSchema, req.body);
    res.json({ success: true, data: { refund: await cancelRefund(idParam(req, "id", "Refund"), viewer(req), reason, requestMeta(req)) } });
  }),
);

/** Starts an approved refund and returns what the business wallet must sign. Signs nothing. */
refundRouter.post(
  "/:id/execute",
  writeLimiter,
  csrfMiddleware,
  idempotencyMiddleware,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { instruction: await executeRefund(idParam(req, "id", "Refund"), viewer(req), requestMeta(req)) } });
  }),
);

/** The digest the wallet returned. The API checks the transaction itself before completing anything. */
refundRouter.post(
  "/:id/transaction",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { transactionDigest } = parseBody(submitRefundTransactionSchema, req.body);
    res.json({ success: true, data: { refund: await submitRefundTransaction(idParam(req, "id", "Refund"), transactionDigest, viewer(req), requestMeta(req)) } });
  }),
);

refundRouter.post(
  "/:id/verify",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { refund: await verifyRefund(idParam(req, "id", "Refund"), viewer(req), requestMeta(req)) } });
  }),
);

// ---------------------------------------------------------------- reviewer refunds

export const refundAdminRouter = Router();
refundAdminRouter.use(authenticate, requirePlatformRole("RISK_REVIEWER", "PLATFORM_ADMIN"));

refundAdminRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { refunds: await adminListRefunds(viewer(req), query(adminRefundQuerySchema, req)) } });
  }),
);

refundAdminRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { refund: await adminGetRefund(idParam(req, "id", "Refund"), viewer(req)) } });
  }),
);

refundAdminRouter.post(
  "/:id/approve",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    parseBody(approveRefundSchema, req.body ?? {});
    res.json({ success: true, data: { refund: await platformApproveRefund(idParam(req, "id", "Refund"), viewer(req), requestMeta(req)) } });
  }),
);

refundAdminRouter.post(
  "/:id/reject",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const { reason } = parseBody(rejectRefundSchema, req.body);
    res.json({ success: true, data: { refund: await rejectRefund(idParam(req, "id", "Refund"), viewer(req), reason, "platform", requestMeta(req)) } });
  }),
);
