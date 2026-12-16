import type { BusinessRole } from "@suitrade/shared";
import {
  createBusinessSchema,
  createWalletSchema,
  invitationTokenSchema,
  inviteMemberSchema,
  rejectVerificationSchema,
  transferOwnershipSchema,
  updateBusinessSchema,
  requestMoreInformationSchema,
  updateMemberSchema,
  verifyWalletSchema,
} from "@suitrade/validation";
import { Router } from "express";
import type { Request } from "express";
import { AppError } from "../../lib/errors";
import { asyncHandler, parseBody, requestMeta } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { requireBusinessPermission, requireBusinessRole, requirePlatformRole } from "../../middleware/authorize";
import { csrfMiddleware } from "../../middleware/csrf";
import { createBusiness, getBusiness, listMyBusinesses, updateBusiness } from "./business.service";
import {
  acceptInvitation,
  declineInvitation,
  inviteMember,
  listInvitations,
  listMembers,
  removeMember,
  transferOwnership,
  updateMemberRole,
} from "./team.service";
import {
  approveVerification,
  getVerification,
  listPendingVerifications,
  readVerificationDocument,
  rejectVerification,
  requestMoreInformation,
  startReview,
} from "./verification.service";
import { createWallet, createWalletChallenge, deleteWallet, listWallets, verifyWalletOwnership } from "./wallet.service";

function actor(req: Request): { id: string; role: BusinessRole } {
  if (!req.user || !req.businessRole) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  }
  return { id: req.user.id, role: req.businessRole };
}

function businessIdOf(req: Request): string {
  if (!req.businessId) throw new AppError(400, "INVALID_BUSINESS", "A valid business id is required");
  return req.businessId;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Shared per-user budget for actions that notify other people or send email. */
const sensitiveLimiter = sensitiveActionLimiter();

export const businessRouter = Router();

businessRouter.use(authenticate);

businessRouter.get(
  "/me",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businesses = await listMyBusinesses(req.user.id);
    res.json({ success: true, data: { businesses } });
  }),
);

businessRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businesses = await listMyBusinesses(req.user.id);
    res.json({ success: true, data: { businesses } });
  }),
);

businessRouter.post(
  "/",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(createBusinessSchema, req.body);
    const business = await createBusiness(req.user.id, input, requestMeta(req));
    res.status(201).json({ success: true, data: { business } });
  }),
);

businessRouter.get(
  "/:businessId",
  requireBusinessPermission("business:view"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const business = await getBusiness(businessIdOf(req), current.role);
    res.json({ success: true, data: { business } });
  }),
);

businessRouter.patch(
  "/:businessId",
  csrfMiddleware,
  requireBusinessPermission("settings:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const input = parseBody(updateBusinessSchema, req.body);
    const business = await updateBusiness(businessIdOf(req), current.id, input, requestMeta(req), current.role);
    res.json({ success: true, data: { business } });
  }),
);

businessRouter.get(
  "/:businessId/members",
  requireBusinessPermission("business:view"),
  asyncHandler(async (req, res) => {
    const members = await listMembers(businessIdOf(req));
    res.json({ success: true, data: { members } });
  }),
);

businessRouter.patch(
  "/:businessId/members/:memberId",
  csrfMiddleware,
  sensitiveLimiter,
  requireBusinessPermission("staff:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const memberId = Array.isArray(req.params.memberId) ? req.params.memberId[0] : req.params.memberId;
    if (!memberId) throw new AppError(400, "INVALID_MEMBER", "A valid member id is required");
    const input = parseBody(updateMemberSchema, req.body);
    const member = await updateMemberRole(businessIdOf(req), memberId, current, input, requestMeta(req));
    res.json({ success: true, data: { member } });
  }),
);

businessRouter.delete(
  "/:businessId/members/:memberId",
  csrfMiddleware,
  sensitiveLimiter,
  requireBusinessPermission("staff:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const memberId = Array.isArray(req.params.memberId) ? req.params.memberId[0] : req.params.memberId;
    if (!memberId) throw new AppError(400, "INVALID_MEMBER", "A valid member id is required");
    await removeMember(businessIdOf(req), memberId, current, requestMeta(req));
    res.json({ success: true, data: { removed: true } });
  }),
);

businessRouter.post(
  "/:businessId/transfer-ownership",
  csrfMiddleware,
  sensitiveLimiter,
  requireBusinessRole("OWNER"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const input = parseBody(transferOwnershipSchema, req.body);
    await transferOwnership(businessIdOf(req), current.id, input.memberId, requestMeta(req));
    const business = await getBusiness(businessIdOf(req), "ADMINISTRATOR");
    res.json({ success: true, data: { business } });
  }),
);

businessRouter.get(
  "/:businessId/invitations",
  requireBusinessPermission("staff:manage"),
  asyncHandler(async (req, res) => {
    const invitations = await listInvitations(businessIdOf(req));
    res.json({ success: true, data: { invitations } });
  }),
);

businessRouter.post(
  "/:businessId/invitations",
  csrfMiddleware,
  requireBusinessPermission("staff:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const input = parseBody(inviteMemberSchema, req.body);
    const result = await inviteMember(businessIdOf(req), current, input, requestMeta(req));
    res.status(201).json({ success: true, data: result });
  }),
);

businessRouter.get(
  "/:businessId/verification",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businessId = Array.isArray(req.params.businessId) ? req.params.businessId[0] : req.params.businessId;
    if (!businessId) throw new AppError(400, "INVALID_BUSINESS", "A valid business id is required");
    const verification = await getVerification(businessId, req.user);
    res.json({ success: true, data: { verification } });
  }),
);

function reviewBusinessId(req: Request): string {
  const businessId = Array.isArray(req.params.businessId) ? req.params.businessId[0] : req.params.businessId;
  if (!businessId || !UUID.test(businessId)) throw new AppError(404, "NOT_FOUND", "Business not found");
  return businessId;
}

businessRouter.post(
  "/:businessId/verification/start-review",
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const verification = await startReview(reviewBusinessId(req), req.user.id, requestMeta(req));
    res.json({ success: true, data: { verification } });
  }),
);

businessRouter.post(
  "/:businessId/verification/request-information",
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(requestMoreInformationSchema, req.body);
    const verification = await requestMoreInformation(reviewBusinessId(req), req.user.id, input.message, requestMeta(req));
    res.json({ success: true, data: { verification } });
  }),
);

businessRouter.post(
  "/:businessId/verification/approve",
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businessId = Array.isArray(req.params.businessId) ? req.params.businessId[0] : req.params.businessId;
    if (!businessId) throw new AppError(400, "INVALID_BUSINESS", "A valid business id is required");
    const verification = await approveVerification(businessId, req.user.id, requestMeta(req));
    res.json({ success: true, data: { verification } });
  }),
);

businessRouter.post(
  "/:businessId/verification/reject",
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businessId = Array.isArray(req.params.businessId) ? req.params.businessId[0] : req.params.businessId;
    if (!businessId) throw new AppError(400, "INVALID_BUSINESS", "A valid business id is required");
    const input = parseBody(rejectVerificationSchema, req.body);
    const verification = await rejectVerification(businessId, req.user.id, input.reason, requestMeta(req));
    res.json({ success: true, data: { verification } });
  }),
);


function documentIdOf(req: Request): string {
  const value = req.params.documentId;
  const id = Array.isArray(value) ? value[0] : value;
  if (!id || !UUID.test(id)) throw new AppError(404, "NOT_FOUND", "Document not found");
  return id;
}

/** Downloads a document. Owners, administrators and platform administrators can read it. */
businessRouter.get(
  "/:businessId/verification/documents/:documentId/content",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const businessId = Array.isArray(req.params.businessId) ? req.params.businessId[0] : req.params.businessId;
    if (!businessId || !UUID.test(businessId)) throw new AppError(404, "NOT_FOUND", "Document not found");
    const file = await readVerificationDocument(businessId, documentIdOf(req), req.user, requestMeta(req));
    const asciiName = file.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${asciiName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.send(Buffer.from(file.bytes));
  }),
);

businessRouter.get(
  "/:businessId/wallets",
  requireBusinessPermission("business:view"),
  asyncHandler(async (req, res) => {
    const wallets = await listWallets(businessIdOf(req));
    res.json({ success: true, data: { wallets } });
  }),
);

businessRouter.post(
  "/:businessId/wallets",
  csrfMiddleware,
  sensitiveLimiter,
  requireBusinessPermission("settings:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const input = parseBody(createWalletSchema, req.body);
    const wallet = await createWallet(businessIdOf(req), current.id, input, requestMeta(req));
    res.status(201).json({ success: true, data: { wallet } });
  }),
);

businessRouter.delete(
  "/:businessId/wallets/:walletId",
  csrfMiddleware,
  requireBusinessPermission("settings:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const walletId = Array.isArray(req.params.walletId) ? req.params.walletId[0] : req.params.walletId;
    if (!walletId) throw new AppError(400, "INVALID_WALLET", "A valid wallet id is required");
    await deleteWallet(businessIdOf(req), walletId, current.id, requestMeta(req));
    res.json({ success: true, data: { removed: true } });
  }),
);

businessRouter.post(
  "/:businessId/wallets/:walletId/challenge",
  csrfMiddleware,
  sensitiveLimiter,
  requireBusinessPermission("settings:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const walletId = Array.isArray(req.params.walletId) ? req.params.walletId[0] : req.params.walletId;
    if (!walletId) throw new AppError(400, "INVALID_WALLET", "A valid wallet id is required");
    const challenge = await createWalletChallenge(businessIdOf(req), walletId, current.id, requestMeta(req));
    res.status(201).json({ success: true, data: { challenge } });
  }),
);

businessRouter.post(
  "/:businessId/wallets/:walletId/verify",
  csrfMiddleware,
  sensitiveLimiter,
  requireBusinessPermission("settings:manage"),
  asyncHandler(async (req, res) => {
    const current = actor(req);
    const walletId = Array.isArray(req.params.walletId) ? req.params.walletId[0] : req.params.walletId;
    if (!walletId) throw new AppError(400, "INVALID_WALLET", "A valid wallet id is required");
    const input = parseBody(verifyWalletSchema, req.body);
    const wallet = await verifyWalletOwnership(businessIdOf(req), walletId, current.id, input, requestMeta(req));
    res.json({ success: true, data: { wallet } });
  }),
);

export const verificationReviewRouter = Router();

verificationReviewRouter.use(authenticate, requirePlatformRole("PLATFORM_ADMIN"));

verificationReviewRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const reviews = await listPendingVerifications();
    res.json({ success: true, data: { reviews } });
  }),
);

export const invitationRouter = Router();

invitationRouter.use(authenticate, csrfMiddleware);

invitationRouter.post(
  "/accept",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const token = parseBody(invitationTokenSchema, req.body).token;
    const result = await acceptInvitation(req.user.id, token, requestMeta(req));
    res.json({ success: true, data: result });
  }),
);

invitationRouter.post(
  "/decline",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const token = parseBody(invitationTokenSchema, req.body).token;
    await declineInvitation(req.user.id, token, requestMeta(req));
    res.json({ success: true, data: { declined: true } });
  }),
);
