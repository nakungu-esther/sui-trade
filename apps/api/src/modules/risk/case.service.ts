import {
  canTransitionAssessment,
  canTransitionCase,
  openCaseStatuses,
  type AlertStatus,
  type AssessmentStatus,
  type CaseDecision,
  type CaseStatus,
  type RiskLevel,
} from "@suitrade/shared";
import type { RiskAlertRecord, RiskCaseRecord } from "@suitrade/types";
import type { CreateRiskCaseInput, RiskAlertQuery, RiskCaseQuery, UpdateRiskCaseInput } from "@suitrade/validation";
import type { Prisma } from "../../../generated/prisma/client";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma, type TransactionClient } from "../../lib/prisma";
import { notificationEvents, notificationHandlers } from "../notifications/events";
import { assertNoConflict, isEligibleReviewer, memberBusinessIds, type Reviewer } from "./reviewers";

/**
 * Alerts and review cases. Only risk reviewers and platform administrators reach this module, and
 * never for a business they belong to. Every action writes an append-only history row and an audit
 * row. No decision moves, freezes or returns funds; a decision only affects whether a fiat payout
 * may be authorized.
 */

const person = { select: { id: true, fullName: true } } as const;

const alertInclude = {
  business: { select: { businessName: true } },
  payment: { select: { reference: true } },
  assignedTo: person,
  riskCase: { select: { id: true } },
} as const;

type AlertRow = Prisma.RiskAlertGetPayload<{ include: typeof alertInclude }>;

export function toAlertRecord(row: AlertRow): RiskAlertRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.business.businessName,
    assessmentId: row.assessmentId,
    paymentId: row.paymentId,
    paymentReference: row.payment?.reference ?? null,
    settlementId: row.settlementId,
    screeningResultId: row.screeningResultId,
    ruleId: row.ruleId,
    alertType: row.alertType,
    severity: row.severity as RiskLevel,
    description: row.description,
    status: row.status as AlertStatus,
    assignedTo: row.assignedTo,
    caseId: row.riskCase?.id ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolutionReason: row.resolutionReason,
    createdAt: row.createdAt.toISOString(),
  };
}

const caseInclude = {
  business: { select: { businessName: true } },
  alert: { select: { id: true, alertType: true, severity: true, description: true, status: true } },
  assignedReviewer: person,
} as const;

type CaseRow = Prisma.RiskCaseGetPayload<{ include: typeof caseInclude }>;

export function toCaseRecord(row: CaseRow, now = new Date()): RiskCaseRecord {
  const status = row.caseStatus as CaseStatus;
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.business.businessName,
    alertId: row.alertId,
    alert: { ...row.alert, severity: row.alert.severity as RiskLevel, status: row.alert.status as AlertStatus },
    caseStatus: status,
    assignedReviewer: row.assignedReviewer,
    reviewNotes: row.reviewNotes,
    decision: row.decision as CaseDecision | null,
    decisionReason: row.decisionReason,
    dueAt: row.dueAt.toISOString(),
    overdue: openCaseStatuses.includes(status) && row.dueAt < now,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function dateRange(from?: string, to?: string) {
  if (!from && !to) return undefined;
  return { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
}

// Alerts --------------------------------------------------------------------------------------------

export async function listAlerts(query: RiskAlertQuery, viewer: Reviewer) {
  const excluded = await memberBusinessIds(viewer.id);
  const rows = await prisma.riskAlert.findMany({
    where: {
      ...(query.businessId ? { businessId: query.businessId } : {}),
      ...(excluded.length > 0 ? { NOT: { businessId: { in: excluded } } } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.reference ? { payment: { reference: query.reference } } : {}),
      ...(dateRange(query.from, query.to) ? { createdAt: dateRange(query.from, query.to) } : {}),
    },
    include: alertInclude,
    orderBy: [{ createdAt: "desc" }],
    take: query.limit,
  });
  return rows.map(toAlertRecord);
}

/** Alert detail, with its assessment. Viewing is audited. */
export async function getAlert(alertId: string, viewer: Reviewer, meta: RequestMeta) {
  const row = await prisma.riskAlert.findUnique({ where: { id: alertId }, include: alertInclude });
  if (!row) throw new AppError(404, "NOT_FOUND", "Alert not found");
  await assertNoConflict(viewer.id, row.businessId);
  await prisma.auditLog.create({
    data: { actorUserId: viewer.id, action: "risk.alert_viewed", entityType: "risk_alert", entityId: row.id, metadata: { businessId: row.businessId }, ipAddress: meta.ipAddress },
  });
  return toAlertRecord(row);
}

// Cases ---------------------------------------------------------------------------------------------

async function addHistory(
  tx: TransactionClient,
  caseId: string,
  actorId: string | null,
  action: string,
  previousStatus: string | null,
  newStatus: string | null,
  notes: string | null,
) {
  await tx.riskCaseHistory.create({ data: { caseId, actorId, action, previousStatus, newStatus, notes } });
}

/** Moves an assessment along the shared transition table; silently keeps it when the move is not allowed. */
async function moveAssessment(tx: TransactionClient, assessmentId: string | null, to: AssessmentStatus) {
  if (!assessmentId) return;
  const assessment = await tx.riskAssessment.findUnique({ where: { id: assessmentId }, select: { assessmentStatus: true } });
  if (!assessment) return;
  const from = assessment.assessmentStatus as AssessmentStatus;
  if (from !== to && canTransitionAssessment(from, to)) {
    await tx.riskAssessment.update({ where: { id: assessmentId }, data: { assessmentStatus: to } });
  }
}

export async function openCase(input: CreateRiskCaseInput, actor: Reviewer, meta: RequestMeta) {
  const alert = await prisma.riskAlert.findUnique({ where: { id: input.alertId }, select: { id: true, businessId: true, status: true, assessmentId: true } });
  if (!alert) throw new AppError(404, "NOT_FOUND", "Alert not found");
  await assertNoConflict(actor.id, alert.businessId);
  if (alert.status !== "OPEN") throw new AppError(409, "ALERT_NOT_OPEN", "This alert already has a case or a resolution");
  const assignee = input.assignToUserId ?? actor.id;
  if (assignee !== actor.id && actor.platformRole !== "PLATFORM_ADMIN") {
    throw new AppError(403, "FORBIDDEN", "Only a platform administrator can assign a case to someone else");
  }
  if (!(await isEligibleReviewer(assignee, alert.businessId))) {
    throw new AppError(422, "INELIGIBLE_REVIEWER", "That person cannot review this business");
  }
  const created = await prisma.$transaction(async (tx) => {
    const moved = await tx.riskAlert.updateMany({ where: { id: alert.id, status: "OPEN" }, data: { status: "UNDER_REVIEW", assignedToUserId: assignee } });
    if (moved.count === 0) throw new AppError(409, "ALERT_NOT_OPEN", "This alert changed. Reload and try again.");
    const riskCase = await tx.riskCase.create({
      data: {
        businessId: alert.businessId,
        alertId: alert.id,
        assignedReviewerId: assignee,
        reviewNotes: input.notes ?? null,
        dueAt: new Date(Date.now() + env.risk.caseReviewHours * 60 * 60 * 1000),
        openedByUserId: actor.id,
      },
    });
    await addHistory(tx, riskCase.id, actor.id, "opened", null, "UNDER_REVIEW", input.notes ?? null);
    if (assignee !== actor.id) await addHistory(tx, riskCase.id, actor.id, "assigned", "UNDER_REVIEW", "UNDER_REVIEW", `Assigned to reviewer ${assignee}`);
    await moveAssessment(tx, alert.assessmentId, "UNDER_REVIEW");
    await tx.auditLog.create({
      data: { actorUserId: actor.id, action: "risk.case_opened", entityType: "risk_case", entityId: riskCase.id, metadata: { businessId: alert.businessId, alertId: alert.id, assignedTo: assignee }, ipAddress: meta.ipAddress },
    });
    return riskCase;
  });
  return getCase(created.id, actor);
}

export async function getCase(caseId: string, viewer: Reviewer) {
  const row = await prisma.riskCase.findUnique({ where: { id: caseId }, include: { ...caseInclude, history: { include: { actor: person }, orderBy: { createdAt: "asc" } } } });
  if (!row) throw new AppError(404, "NOT_FOUND", "Case not found");
  await assertNoConflict(viewer.id, row.businessId);
  return {
    ...toCaseRecord(row),
    history: row.history.map((entry) => ({
      id: entry.id,
      actor: entry.actor,
      action: entry.action,
      previousStatus: entry.previousStatus,
      newStatus: entry.newStatus,
      notes: entry.notes,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
}

export async function listCases(query: RiskCaseQuery, viewer: Reviewer) {
  const excluded = await memberBusinessIds(viewer.id);
  const rows = await prisma.riskCase.findMany({
    where: {
      ...(query.businessId ? { businessId: query.businessId } : {}),
      ...(excluded.length > 0 ? { NOT: { businessId: { in: excluded } } } : {}),
      ...(query.status ? { caseStatus: query.status } : {}),
      ...(query.assignedToMe === "true" ? { assignedReviewerId: viewer.id } : {}),
      ...(dateRange(query.from, query.to) ? { createdAt: dateRange(query.from, query.to) } : {}),
    },
    include: caseInclude,
    orderBy: [{ createdAt: "desc" }],
    take: query.limit,
  });
  return rows.map((row) => toCaseRecord(row));
}

async function loadOpenable(caseId: string, actor: Reviewer) {
  const riskCase = await prisma.riskCase.findUnique({ where: { id: caseId }, include: { alert: { select: { assessmentId: true } } } });
  if (!riskCase) throw new AppError(404, "NOT_FOUND", "Case not found");
  await assertNoConflict(actor.id, riskCase.businessId);
  return riskCase;
}

/** Notes, escalation, de-escalation and closing. Status changes need a reason. */
export async function updateCase(caseId: string, input: UpdateRiskCaseInput, actor: Reviewer, meta: RequestMeta) {
  const riskCase = await loadOpenable(caseId, actor);
  const from = riskCase.caseStatus as CaseStatus;
  const to = (input.status ?? from) as CaseStatus;
  if (to !== from) {
    if (!canTransitionCase(from, to)) throw new AppError(409, "INVALID_CASE_TRANSITION", `A ${from} case cannot move to ${to}`);
    if (from === "ESCALATED" && actor.platformRole !== "PLATFORM_ADMIN") {
      throw new AppError(403, "FORBIDDEN", "Only a platform administrator can act on an escalated case");
    }
  } else if (from === "CLOSED") {
    throw new AppError(409, "CASE_CLOSED", "A closed case cannot be changed");
  }
  const eventId = await prisma.$transaction(async (tx) => {
    const moved = await tx.riskCase.updateMany({
      where: { id: caseId, caseStatus: from },
      data: { caseStatus: to, ...(input.notes !== undefined ? { reviewNotes: input.notes } : {}) },
    });
    if (moved.count === 0) throw new AppError(409, "CASE_CHANGED", "The case changed. Reload and try again.");
    const action = to === from ? "notes_updated" : to === "ESCALATED" ? "escalated" : to === "CLOSED" ? "closed" : "returned_to_review";
    const notes = [input.reason, input.notes].filter(Boolean).join("\n\n") || null;
    await addHistory(tx, caseId, actor.id, action, from, to, notes);
    if (to === "ESCALATED") await moveAssessment(tx, riskCase.alert.assessmentId, "ESCALATED");
    if (to === "UNDER_REVIEW" && from === "ESCALATED") await moveAssessment(tx, riskCase.alert.assessmentId, "UNDER_REVIEW");
    const audit = await tx.auditLog.create({
      data: { actorUserId: actor.id, action: `risk.case_${action}`, entityType: "risk_case", entityId: caseId, metadata: { businessId: riskCase.businessId, from, to }, ipAddress: meta.ipAddress },
    });
    return audit.id;
  });
  if (to === "ESCALATED" && from !== "ESCALATED") notificationEvents.riskCaseEscalated(caseId, eventId);
  return getCase(caseId, actor);
}

/** Administrators assign anyone eligible; a reviewer may only take an unassigned case. */
export async function assignCase(caseId: string, input: { reviewerId: string; reason: string }, actor: Reviewer, meta: RequestMeta) {
  const riskCase = await loadOpenable(caseId, actor);
  if (!openCaseStatuses.includes(riskCase.caseStatus as CaseStatus)) throw new AppError(409, "CASE_NOT_OPEN", "Only an open case can be assigned");
  if (actor.platformRole !== "PLATFORM_ADMIN" && !(riskCase.assignedReviewerId === null && input.reviewerId === actor.id)) {
    throw new AppError(403, "FORBIDDEN", "Only a platform administrator can reassign a case");
  }
  if (!(await isEligibleReviewer(input.reviewerId, riskCase.businessId))) {
    throw new AppError(422, "INELIGIBLE_REVIEWER", "That person cannot review this business");
  }
  await prisma.$transaction(async (tx) => {
    const moved = await tx.riskCase.updateMany({
      where: { id: caseId, caseStatus: riskCase.caseStatus, assignedReviewerId: riskCase.assignedReviewerId },
      data: { assignedReviewerId: input.reviewerId },
    });
    if (moved.count === 0) throw new AppError(409, "CASE_CHANGED", "The case changed. Reload and try again.");
    await tx.riskAlert.update({ where: { id: riskCase.alertId }, data: { assignedToUserId: input.reviewerId } });
    await addHistory(tx, caseId, actor.id, "assigned", riskCase.caseStatus, riskCase.caseStatus, `${input.reason}\n\nAssigned to reviewer ${input.reviewerId}`);
    await tx.auditLog.create({
      data: { actorUserId: actor.id, action: "risk.case_assigned", entityType: "risk_case", entityId: caseId, metadata: { businessId: riskCase.businessId, from: riskCase.assignedReviewerId, to: input.reviewerId }, ipAddress: meta.ipAddress },
    });
  });
  return getCase(caseId, actor);
}

/**
 * Records the reviewer's decision. Reviewers resolve their own assigned cases; escalated cases need a
 * platform administrator. The alert is closed with the same reason, and the assessment moves to
 * RESOLVED or FALSE_POSITIVE once all of its alerts are closed.
 */
export async function resolveCase(caseId: string, input: { decision: CaseDecision; reason: string }, actor: Reviewer, meta: RequestMeta) {
  const riskCase = await loadOpenable(caseId, actor);
  const from = riskCase.caseStatus as CaseStatus;
  if (!openCaseStatuses.includes(from)) throw new AppError(409, "CASE_NOT_OPEN", "This case already has a decision");
  if (from === "ESCALATED" && actor.platformRole !== "PLATFORM_ADMIN") {
    throw new AppError(403, "FORBIDDEN", "Only a platform administrator can resolve an escalated case");
  }
  if (actor.platformRole !== "PLATFORM_ADMIN" && riskCase.assignedReviewerId !== actor.id) {
    throw new AppError(403, "FORBIDDEN", "Only the assigned reviewer or a platform administrator can resolve this case");
  }
  const falsePositive = input.decision === "FALSE_POSITIVE";
  const to: CaseStatus = falsePositive ? "FALSE_POSITIVE" : "RESOLVED";
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const moved = await tx.riskCase.updateMany({
      where: { id: caseId, caseStatus: from },
      data: { caseStatus: to, decision: input.decision, decisionReason: input.reason, decidedByUserId: actor.id, decidedAt: now },
    });
    if (moved.count === 0) throw new AppError(409, "CASE_CHANGED", "The case changed. Reload and try again.");
    await tx.riskAlert.update({
      where: { id: riskCase.alertId },
      data: { status: falsePositive ? "FALSE_POSITIVE" : "RESOLVED", resolvedAt: now, resolvedByUserId: actor.id, resolutionReason: input.reason },
    });
    await addHistory(tx, caseId, actor.id, "resolved", from, to, `Decision: ${input.decision}\n\n${input.reason}`);
    const assessmentId = riskCase.alert.assessmentId;
    if (assessmentId) {
      const alerts = await tx.riskAlert.findMany({ where: { assessmentId }, select: { status: true } });
      if (alerts.every((alert) => alert.status === "RESOLVED" || alert.status === "FALSE_POSITIVE")) {
        await moveAssessment(tx, assessmentId, alerts.every((alert) => alert.status === "FALSE_POSITIVE") ? "FALSE_POSITIVE" : "RESOLVED");
      }
    }
    await tx.auditLog.create({
      data: { actorUserId: actor.id, action: "risk.case_resolved", entityType: "risk_case", entityId: caseId, metadata: { businessId: riskCase.businessId, decision: input.decision }, ipAddress: meta.ipAddress },
    });
  });
  notificationEvents.riskCaseResolved(caseId);
  return getCase(caseId, actor);
}

/**
 * Scheduler: notifies once per due date for overdue open cases, and asks administrators to reassign
 * cases whose reviewer lost access (role change, suspension, or joining the business).
 */
export async function runRiskReviewSweep(now = new Date()) {
  const open = await prisma.riskCase.findMany({
    where: { caseStatus: { in: [...openCaseStatuses] } },
    select: { id: true, businessId: true, dueAt: true, overdueNotifiedAt: true, assignedReviewerId: true },
    take: 1000,
  });
  let overdue = 0;
  let reassignment = 0;
  for (const riskCase of open) {
    if (riskCase.dueAt <= now && !riskCase.overdueNotifiedAt) {
      const claimed = await prisma.riskCase.updateMany({ where: { id: riskCase.id, overdueNotifiedAt: null }, data: { overdueNotifiedAt: now } });
      if (claimed.count === 1) {
        await notificationHandlers.riskReviewOverdue(riskCase.id, now);
        overdue += 1;
      }
    }
    if (riskCase.assignedReviewerId && !(await isEligibleReviewer(riskCase.assignedReviewerId, riskCase.businessId))) {
      await notificationHandlers.riskCaseReassignmentRequired(riskCase.id, `${riskCase.id}:${riskCase.assignedReviewerId}`);
      reassignment += 1;
    }
  }
  return { overdue, reassignment };
}
