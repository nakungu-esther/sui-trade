import {
  assignRiskCaseSchema,
  createRiskCaseSchema,
  createRiskRuleSchema,
  disableRiskRuleSchema,
  reassessSchema,
  resolveRiskCaseSchema,
  reviewScreeningSchema,
  riskAlertQuerySchema,
  riskAssessmentQuerySchema,
  riskCaseQuerySchema,
  screeningResultQuerySchema,
  screenWalletSchema,
  updateRiskCaseSchema,
  updateRiskRuleSchema,
} from "@suitrade/validation";
import { Router, type Request } from "express";
import { AppError } from "../../lib/errors";
import { asyncHandler, parseBody, requestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { requirePlatformRole } from "../../middleware/authorize";
import { csrfMiddleware } from "../../middleware/csrf";
import { assessBusiness, listAssessments, reassess, runAssessment, toAssessmentRecord } from "./assessment.service";
import { assignCase, getAlert, getCase, listAlerts, listCases, openCase, resolveCase, updateCase } from "./case.service";
import { assertNoConflict, eligibleReviewers, type Reviewer } from "./reviewers";
import { createRule, listRules, updateRule } from "./rule.service";
import { listScreeningResults, reviewScreeningResult, screenBusinessAndOwners, screenWalletAddress, toScreeningRecord } from "./screening.service";
import { riskSummary } from "./summary.service";

/**
 * Risk administration. Risk reviewers and platform administrators only; merchants have no route to
 * any of this. Reviewers never see or act on businesses they belong to. Rule changes need a platform
 * administrator.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidParam(req: Request, name: string, label: string): string {
  const raw = req.params[name];
  const value = (Array.isArray(raw) ? raw[0] : raw) ?? "";
  if (!UUID.test(value)) throw new AppError(404, "NOT_FOUND", `${label} not found`);
  return value;
}

function reviewer(req: Request): Reviewer {
  if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  return { id: req.user.id, platformRole: req.user.platformRole };
}

const writeLimiter = sensitiveActionLimiter({ limit: 120 });
const adminOnly = requirePlatformRole("PLATFORM_ADMIN");

export const riskAdminRouter = Router();
riskAdminRouter.use(authenticate, requirePlatformRole("RISK_REVIEWER", "PLATFORM_ADMIN"));

riskAdminRouter.get(
  "/summary",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { summary: await riskSummary(reviewer(req)) } });
  }),
);

riskAdminRouter.get(
  "/reviewers",
  asyncHandler(async (req, res) => {
    const businessId = typeof req.query.businessId === "string" && UUID.test(req.query.businessId) ? req.query.businessId : null;
    res.json({ success: true, data: { reviewers: await eligibleReviewers(businessId) } });
  }),
);

// Alerts
riskAdminRouter.get(
  "/alerts",
  asyncHandler(async (req, res) => {
    const query = parseBody(riskAlertQuerySchema, req.query);
    res.json({ success: true, data: { alerts: await listAlerts(query, reviewer(req)) } });
  }),
);

riskAdminRouter.get(
  "/alerts/:id",
  asyncHandler(async (req, res) => {
    const viewer = reviewer(req);
    const alert = await getAlert(uuidParam(req, "id", "Alert"), viewer, requestMeta(req));
    const assessment = alert.assessmentId
      ? await prisma.riskAssessment.findUnique({ where: { id: alert.assessmentId }, include: { business: { select: { businessName: true } }, payment: { select: { reference: true } } } })
      : null;
    const screening = alert.screeningResultId
      ? await prisma.screeningResult.findUnique({ where: { id: alert.screeningResultId }, include: { business: { select: { businessName: true } }, reviewedBy: { select: { id: true, fullName: true } } } })
      : null;
    res.json({
      success: true,
      data: { alert, assessment: assessment ? toAssessmentRecord(assessment) : null, screening: screening ? toScreeningRecord(screening) : null },
    });
  }),
);

// Assessments
riskAdminRouter.get(
  "/assessments",
  asyncHandler(async (req, res) => {
    const query = parseBody(riskAssessmentQuerySchema, req.query);
    res.json({ success: true, data: { assessments: await listAssessments(query, reviewer(req)) } });
  }),
);

riskAdminRouter.post(
  "/assessments/:id/reassess",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(reassessSchema, req.body);
    const assessment = await reassess(uuidParam(req, "id", "Assessment"), input.reason, reviewer(req));
    res.status(201).json({ success: true, data: { assessment } });
  }),
);

/** On-demand business assessment, for example after screening or a profile change. */
riskAdminRouter.post(
  "/businesses/:businessId/assess",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const businessId = uuidParam(req, "businessId", "Business");
    const viewer = reviewer(req);
    await assertNoConflict(viewer.id, businessId);
    const input = parseBody(reassessSchema, req.body);
    const created = await runAssessment({ type: "BUSINESS", businessId }, { by: "REVIEWER", userId: viewer.id, reason: input.reason, supersedesId: null });
    const row = await prisma.riskAssessment.findUniqueOrThrow({ where: { id: created.id }, include: { business: { select: { businessName: true } }, payment: { select: { reference: true } } } });
    res.status(201).json({ success: true, data: { assessment: toAssessmentRecord(row) } });
  }),
);

// Cases
riskAdminRouter.get(
  "/cases",
  asyncHandler(async (req, res) => {
    const query = parseBody(riskCaseQuerySchema, req.query);
    res.json({ success: true, data: { cases: await listCases(query, reviewer(req)) } });
  }),
);

riskAdminRouter.get(
  "/cases/:id",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { case: await getCase(uuidParam(req, "id", "Case"), reviewer(req)) } });
  }),
);

riskAdminRouter.post(
  "/cases",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(createRiskCaseSchema, req.body);
    res.status(201).json({ success: true, data: { case: await openCase(input, reviewer(req), requestMeta(req)) } });
  }),
);

riskAdminRouter.patch(
  "/cases/:id",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(updateRiskCaseSchema, req.body);
    res.json({ success: true, data: { case: await updateCase(uuidParam(req, "id", "Case"), input, reviewer(req), requestMeta(req)) } });
  }),
);

riskAdminRouter.post(
  "/cases/:id/assign",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(assignRiskCaseSchema, req.body);
    res.json({ success: true, data: { case: await assignCase(uuidParam(req, "id", "Case"), input, reviewer(req), requestMeta(req)) } });
  }),
);

riskAdminRouter.post(
  "/cases/:id/resolve",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(resolveRiskCaseSchema, req.body);
    res.json({ success: true, data: { case: await resolveCase(uuidParam(req, "id", "Case"), input, reviewer(req), requestMeta(req)) } });
  }),
);

// Rules: reviewers read, administrators change.
riskAdminRouter.get(
  "/rules",
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: { rules: await listRules() } });
  }),
);

riskAdminRouter.post(
  "/rules",
  adminOnly,
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(createRiskRuleSchema, req.body);
    res.status(201).json({ success: true, data: { rule: await createRule(input, reviewer(req).id, requestMeta(req)) } });
  }),
);

riskAdminRouter.patch(
  "/rules/:id",
  adminOnly,
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(updateRiskRuleSchema, req.body);
    res.json({ success: true, data: { rule: await updateRule(uuidParam(req, "id", "Rule"), input, reviewer(req).id, requestMeta(req)) } });
  }),
);

riskAdminRouter.post(
  "/rules/:id/disable",
  adminOnly,
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(disableRiskRuleSchema, req.body);
    res.json({ success: true, data: { rule: await updateRule(uuidParam(req, "id", "Rule"), { enabled: false, reason: input.reason }, reviewer(req).id, requestMeta(req)) } });
  }),
);

// Screening -----------------------------------------------------------------------------------------
export const screeningAdminRouter = Router();
screeningAdminRouter.use(authenticate, requirePlatformRole("RISK_REVIEWER", "PLATFORM_ADMIN"));

screeningAdminRouter.get(
  "/results",
  asyncHandler(async (req, res) => {
    const query = parseBody(screeningResultQuerySchema, req.query);
    res.json({ success: true, data: { results: await listScreeningResults(query, reviewer(req), requestMeta(req)) } });
  }),
);

screeningAdminRouter.post(
  "/results/:id/review",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(reviewScreeningSchema, req.body);
    const result = await reviewScreeningResult(uuidParam(req, "id", "Screening result"), input, reviewer(req), requestMeta(req));
    res.json({ success: true, data: { result } });
  }),
);

/** Screens the business and its current beneficial owners, then reassesses the business. */
screeningAdminRouter.post(
  "/businesses/:businessId",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const businessId = uuidParam(req, "businessId", "Business");
    const viewer = reviewer(req);
    await assertNoConflict(viewer.id, businessId);
    const results = await screenBusinessAndOwners(businessId, viewer.id);
    await prisma.auditLog.create({
      data: {
        actorUserId: viewer.id,
        action: "screening.business_screened",
        entityType: "business",
        entityId: businessId,
        // Outcomes only. Names stay in screening_results.
        metadata: { businessId, subjects: results.length, outcomes: results.map((row) => row.outcome) },
        ipAddress: requestMeta(req).ipAddress,
      },
    });
    const assessment = await assessBusiness(businessId);
    const rows = await prisma.screeningResult.findMany({
      where: { id: { in: results.map((row) => row.id) } },
      include: { business: { select: { businessName: true } }, reviewedBy: { select: { id: true, fullName: true } } },
      orderBy: { createdAt: "asc" },
    });
    res.status(201).json({ success: true, data: { results: rows.map(toScreeningRecord), assessmentId: assessment.id } });
  }),
);

screeningAdminRouter.post(
  "/wallets",
  writeLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(screenWalletSchema, req.body);
    const viewer = reviewer(req);
    if (input.businessId) await assertNoConflict(viewer.id, input.businessId);
    const { businessId, results } = await screenWalletAddress(input, viewer.id);
    if (businessId && !input.businessId) await assertNoConflict(viewer.id, businessId);
    await prisma.auditLog.create({
      data: {
        actorUserId: viewer.id,
        action: "screening.wallet_screened",
        entityType: "screening_result",
        entityId: results[0]?.id ?? null,
        metadata: { businessId, network: input.network, outcomes: results.map((row) => row.outcome) },
        ipAddress: requestMeta(req).ipAddress,
      },
    });
    const assessment = businessId
      ? await runAssessment({ type: "WALLET", walletAddress: input.walletAddress, network: input.network, businessId })
      : null;
    const rows = await prisma.screeningResult.findMany({
      where: { id: { in: results.map((row) => row.id) } },
      include: { business: { select: { businessName: true } }, reviewedBy: { select: { id: true, fullName: true } } },
    });
    res.status(201).json({ success: true, data: { results: rows.map(toScreeningRecord), assessmentId: assessment?.id ?? null } });
  }),
);
