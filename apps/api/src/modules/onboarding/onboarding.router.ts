import { documentCategories } from "@suitrade/shared";
import type { DocumentCategory } from "@suitrade/shared";
import {
  businessOwnerSchema,
  onboardingBusinessQuerySchema,
  onboardingProfileSchema,
  onboardingSubmitSchema,
  updateBusinessOwnerSchema,
} from "@suitrade/validation";
import express, { Router } from "express";
import type { Request } from "express";
import { AppError } from "../../lib/errors";
import { asyncHandler, firstQuery, parseBody, requestMeta } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { csrfMiddleware } from "../../middleware/csrf";
import { MAX_DOCUMENT_BYTES } from "../businesses/verification.service";
import {
  addOwner,
  deleteOnboardingDocument,
  getOnboardingStatus,
  listOnboardingDocuments,
  listOwners,
  removeOwner,
  submitOnboarding,
  updateOnboardingProfile,
  updateOwner,
  uploadOnboardingDocument,
  verificationHistory,
} from "./onboarding.service";
import { handleVerificationWebhook } from "./webhook.service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOCUMENT_TYPES = ["application/pdf", "image/jpeg", "image/png"];

function viewer(req: Request) {
  if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  return req.user;
}

function queryBusinessId(req: Request): string {
  return parseBody(onboardingBusinessQuerySchema, { businessId: firstQuery(req.query.businessId) }).businessId;
}

function pathId(req: Request, name: string, label: string): string {
  const value = req.params[name];
  const id = Array.isArray(value) ? value[0] : value;
  if (!id || !UUID.test(id)) throw new AppError(404, "NOT_FOUND", `${label} not found`);
  return id;
}

const uploadLimiter = sensitiveActionLimiter({ limit: 20 });
const submitLimiter = sensitiveActionLimiter({ limit: 10 });

export const onboardingRouter = Router();

onboardingRouter.use(authenticate);

onboardingRouter.get(
  "/status",
  asyncHandler(async (req, res) => {
    const status = await getOnboardingStatus(queryBusinessId(req), viewer(req));
    res.json({ success: true, data: { onboarding: status } });
  }),
);

onboardingRouter.patch(
  "/profile",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(onboardingProfileSchema, req.body);
    const status = await updateOnboardingProfile(input, viewer(req), requestMeta(req));
    res.json({ success: true, data: { onboarding: status } });
  }),
);

/**
 * Upload: the body is the raw file. Metadata travels in the query string because the body is not
 * JSON: ?businessId=…&category=…&fileName=…
 */
onboardingRouter.post(
  "/documents",
  uploadLimiter,
  csrfMiddleware,
  express.raw({ type: DOCUMENT_TYPES, limit: MAX_DOCUMENT_BYTES }),
  asyncHandler(async (req, res) => {
    const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!Buffer.isBuffer(req.body) || !DOCUMENT_TYPES.includes(contentType)) {
      throw new AppError(415, "DOCUMENT_TYPE", "Upload a PDF, JPEG or PNG file");
    }
    const category = firstQuery(req.query.category);
    if (typeof category !== "string" || !documentCategories.includes(category as DocumentCategory)) {
      throw new AppError(422, "VALIDATION_ERROR", "Choose a document category");
    }
    const fileName = firstQuery(req.query.fileName);
    if (typeof fileName !== "string" || fileName.trim().length === 0 || fileName.length > 180) {
      throw new AppError(422, "VALIDATION_ERROR", "Give the file a name");
    }
    const document = await uploadOnboardingDocument(
      {
        businessId: queryBusinessId(req),
        category: category as DocumentCategory,
        fileName,
        contentType,
        bytes: new Uint8Array(req.body),
      },
      viewer(req),
      requestMeta(req),
    );
    res.status(201).json({ success: true, data: { document } });
  }),
);

onboardingRouter.get(
  "/documents",
  asyncHandler(async (req, res) => {
    const documents = await listOnboardingDocuments(queryBusinessId(req), viewer(req));
    res.json({ success: true, data: { documents } });
  }),
);

onboardingRouter.delete(
  "/documents/:documentId",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    await deleteOnboardingDocument(queryBusinessId(req), pathId(req, "documentId", "Document"), viewer(req), requestMeta(req));
    res.json({ success: true, data: { deleted: true } });
  }),
);

onboardingRouter.get(
  "/owners",
  asyncHandler(async (req, res) => {
    const owners = await listOwners(queryBusinessId(req), viewer(req));
    res.json({ success: true, data: { owners } });
  }),
);

onboardingRouter.post(
  "/owners",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(businessOwnerSchema, req.body);
    const owner = await addOwner(input, viewer(req), requestMeta(req));
    res.status(201).json({ success: true, data: { owner } });
  }),
);

onboardingRouter.patch(
  "/owners/:ownerId",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(updateBusinessOwnerSchema, req.body);
    const owner = await updateOwner(pathId(req, "ownerId", "Owner"), input, viewer(req), requestMeta(req));
    res.json({ success: true, data: { owner } });
  }),
);

onboardingRouter.delete(
  "/owners/:ownerId",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    await removeOwner(queryBusinessId(req), pathId(req, "ownerId", "Owner"), viewer(req), requestMeta(req));
    res.json({ success: true, data: { removed: true } });
  }),
);

onboardingRouter.post(
  "/submit",
  submitLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(onboardingSubmitSchema, req.body);
    const result = await submitOnboarding(input.businessId, viewer(req), requestMeta(req));
    res.status(201).json({
      success: true,
      data: { ...result, message: "Submitted for manual review. Submission does not verify the business." },
    });
  }),
);

onboardingRouter.get(
  "/history",
  asyncHandler(async (req, res) => {
    const events = await verificationHistory(queryBusinessId(req), viewer(req));
    res.json({ success: true, data: { events } });
  }),
);

/**
 * Provider webhooks. Mounted before express.json so the HMAC is checked over the exact bytes
 * received. No session or CSRF: the signature is the authentication.
 */
export const verificationWebhookRouter = Router();

verificationWebhookRouter.post(
  "/",
  express.raw({ type: "application/json", limit: "64kb" }),
  asyncHandler(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Send application/json");
    const headers: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(req.headers)) headers[key] = Array.isArray(value) ? value[0] : value;
    const result = await handleVerificationWebhook(req.body, headers);
    res.json({ success: true, data: result });
  }),
);
