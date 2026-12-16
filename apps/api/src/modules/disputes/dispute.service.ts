import { createHash, randomBytes } from "node:crypto";
import { activeDisputeStatuses, canTransitionDispute, roleHasPermission, type DisputeStatus } from "@suitrade/shared";
import type { AdminDisputeQuery, CreateDisputeInput, DisputeQuery, ResolveDisputeInput } from "@suitrade/validation";
import type { DisputeDetail, DisputeEventRecord, DisputeRecord, DisputeReport } from "@suitrade/types";
import { getDocumentStorage, reservePrivateDocument } from "../../lib/document-storage";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { scanDocument } from "../../lib/malware-scanner";
import { prisma, type Db } from "../../lib/prisma";
import { contentMatchesType, MAX_DOCUMENT_BYTES } from "../businesses/verification.service";
import { merchantEvents } from "../developer/merchant-events";
import { notificationEvents } from "../notifications/events";
import { assertNoConflict, isEligibleReviewer, memberBusinessIds } from "../risk/reviewers";
import { businessesWithPermission, loadPayment, memberRole, requireMember, toRefundablePayment, verifiedPaymentProblem, type Viewer } from "./payments";
import { toRefundRecord } from "./refund.service";

/**
 * Merchant disputes about verified payments. A dispute records a problem and a reviewer's decision.
 * No decision moves funds: a refund is always a separate request with its own approvals.
 *
 * Merchants see their dispute, its merchant-visible history and its evidence. Internal notes and
 * reviewer identities stay with reviewers.
 */

export const MAX_EVIDENCE_FILES = 10;
export const EVIDENCE_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const REVIEW_TEAM = "SuiTrade review team";

const disputeInclude = {
  business: { select: { businessName: true } },
  payment: { select: { reference: true } },
  invoice: { select: { invoiceNumber: true } },
  openedBy: { select: { fullName: true } },
  assignedReviewer: { select: { id: true, fullName: true } },
} as const;
type DisputeRow = NonNullable<Awaited<ReturnType<typeof loadDispute>>>;

async function loadDispute(id: string, db: Db = prisma) {
  return db.dispute.findUnique({ where: { id }, include: disputeInclude });
}

async function requireDispute(id: string): Promise<DisputeRow> {
  const dispute = await loadDispute(id);
  if (!dispute) throw new AppError(404, "NOT_FOUND", "Dispute not found");
  return dispute;
}

function referenceFor(now = new Date()): string {
  return `DSP-${now.toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

function toRecord(dispute: DisputeRow, forReviewer: boolean): DisputeRecord {
  return {
    id: dispute.id,
    disputeReference: dispute.disputeReference,
    businessId: dispute.businessId,
    businessName: dispute.business.businessName,
    paymentId: dispute.paymentId,
    paymentReference: dispute.payment.reference,
    invoiceId: dispute.invoiceId,
    invoiceNumber: dispute.invoice?.invoiceNumber ?? null,
    disputeType: dispute.disputeType,
    description: dispute.description,
    status: dispute.status,
    priority: dispute.priority,
    openedByName: dispute.openedBy?.fullName ?? null,
    assignedReviewer: forReviewer ? dispute.assignedReviewer : null,
    resolution: dispute.resolution,
    resolutionNotes: dispute.resolutionNotes,
    openedAt: dispute.openedAt.toISOString(),
    resolvedAt: dispute.resolvedAt?.toISOString() ?? null,
    closedAt: dispute.closedAt?.toISOString() ?? null,
    updatedAt: dispute.updatedAt.toISOString(),
  };
}

async function audit(db: Db, actorUserId: string | null, action: string, dispute: { id: string; businessId: string }, meta: RequestMeta | null, extra: Record<string, unknown> = {}) {
  await db.auditLog.create({
    data: {
      actorUserId,
      action,
      entityType: "dispute",
      entityId: dispute.id,
      metadata: { businessId: dispute.businessId, ...extra },
      ipAddress: meta?.ipAddress ?? null,
    },
  });
}

type EventInput = {
  kind: string;
  visibility: "MERCHANT" | "INTERNAL";
  actorUserId: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  message?: string | null;
};

async function addEvent(db: Db, disputeId: string, event: EventInput) {
  return db.disputeEvent.create({
    data: {
      disputeId,
      kind: event.kind,
      visibility: event.visibility,
      actorUserId: event.actorUserId,
      fromStatus: event.fromStatus ?? null,
      toStatus: event.toStatus ?? null,
      message: event.message ?? null,
    },
  });
}

/** Moves the dispute only from the status the caller saw. */
async function moveDispute(db: Db, dispute: { id: string; status: string }, to: DisputeStatus, data: Record<string, unknown> = {}) {
  if (!canTransitionDispute(dispute.status as DisputeStatus, to)) {
    throw new AppError(409, "INVALID_DISPUTE_TRANSITION", `A dispute that is ${dispute.status.toLowerCase().replaceAll("_", " ")} cannot move to ${to.toLowerCase().replaceAll("_", " ")}`);
  }
  const moved = await db.dispute.updateMany({ where: { id: dispute.id, status: dispute.status }, data: { status: to, ...data } });
  if (moved.count === 0) throw new AppError(409, "DISPUTE_CHANGED", "The dispute changed. Reload and try again.");
}

// ---------------------------------------------------------------- merchants

export async function openDispute(input: CreateDisputeInput, viewer: Viewer, meta: RequestMeta) {
  const payment = await loadPayment(input.paymentId);
  if (!payment) throw new AppError(404, "NOT_FOUND", "Payment not found");
  await requireMember(viewer, payment.businessId, "dispute:manage");
  const problem = verifiedPaymentProblem(payment);
  if (problem) throw new AppError(409, "PAYMENT_NOT_VERIFIED", "A dispute can be opened only for a payment verified on chain");
  let disputeId: string;
  try {
    disputeId = await prisma.$transaction(async (tx) => {
      const created = await tx.dispute.create({
        data: {
          businessId: payment.businessId,
          paymentId: payment.id,
          invoiceId: payment.invoiceId,
          disputeReference: referenceFor(),
          disputeType: input.disputeType,
          description: input.description,
          priority: input.disputeType === "UNAUTHORIZED_PAYMENT" ? "HIGH" : "NORMAL",
          openedByUserId: viewer.id,
        },
      });
      await addEvent(tx, created.id, { kind: "OPENED", visibility: "MERCHANT", actorUserId: viewer.id, toStatus: "OPEN" });
      await audit(tx, viewer.id, "dispute.opened", created, meta, { paymentId: payment.id, disputeType: input.disputeType });
      return created.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "DUPLICATE_DISPUTE", "An open dispute about this issue already exists for this payment");
    }
    throw error;
  }
  notificationEvents.disputeOpened(disputeId);
  merchantEvents.disputeOpened(disputeId);
  return getDispute(disputeId, viewer);
}

function merchantEvent(event: { id: string; kind: string; visibility: string; fromStatus: string | null; toStatus: string | null; message: string | null; createdAt: Date; actorUserId: string | null; actor: { fullName: string } | null }, reviewerIds: Set<string>, forReviewer: boolean): DisputeEventRecord {
  const byReviewer = event.actorUserId !== null && reviewerIds.has(event.actorUserId);
  return {
    id: event.id,
    kind: event.kind,
    visibility: event.visibility as "MERCHANT" | "INTERNAL",
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    message: event.message,
    actorName: forReviewer || !byReviewer ? (event.actor?.fullName ?? null) : REVIEW_TEAM,
    createdAt: event.createdAt.toISOString(),
  };
}

async function buildDetail(dispute: DisputeRow, forReviewer: boolean): Promise<DisputeDetail> {
  const [events, evidence, payment, refunds, members] = await Promise.all([
    prisma.disputeEvent.findMany({
      where: { disputeId: dispute.id, ...(forReviewer ? {} : { visibility: "MERCHANT" }) },
      include: { actor: { select: { fullName: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.disputeEvidence.findMany({ where: { disputeId: dispute.id }, include: { uploadedBy: { select: { fullName: true } } }, orderBy: { uploadedAt: "asc" } }),
    loadPayment(dispute.paymentId),
    prisma.refund.findMany({
      where: { disputeId: dispute.id },
      include: { business: { select: { businessName: true } }, payment: { select: { reference: true } }, initiatedBy: { select: { id: true, fullName: true } }, approvedBy: { select: { id: true, fullName: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.businessMember.findMany({ where: { businessId: dispute.businessId }, select: { userId: true } }),
  ]);
  const memberIds = new Set(members.map((member) => member.userId));
  // Anyone acting on the dispute who is not a member of the business acted as a reviewer.
  const reviewerIds = new Set(events.map((event) => event.actorUserId).filter((id): id is string => id !== null && !memberIds.has(id)));
  return {
    ...toRecord(dispute, forReviewer),
    events: events.map((event) => merchantEvent(event, reviewerIds, forReviewer)),
    evidence: evidence.map((item) => ({
      id: item.id,
      fileName: item.fileName,
      fileType: item.fileType,
      sizeBytes: item.sizeBytes,
      uploadedByName: forReviewer || !item.uploadedByReviewer ? (item.uploadedBy?.fullName ?? null) : REVIEW_TEAM,
      uploadedByReviewer: item.uploadedByReviewer,
      uploadedAt: item.uploadedAt.toISOString(),
    })),
    payment: toRefundablePayment(payment!),
    refunds: refunds.map(toRefundRecord),
  };
}

export async function getDispute(disputeId: string, viewer: Viewer): Promise<DisputeDetail> {
  const dispute = await requireDispute(disputeId);
  await requireMember(viewer, dispute.businessId, "dispute:view");
  return buildDetail(dispute, false);
}

export async function listDisputes(viewer: Viewer, query: DisputeQuery): Promise<DisputeRecord[]> {
  const allowed = await businessesWithPermission(viewer.id, "dispute:view");
  const ids = query.businessId ? allowed.filter((id) => id === query.businessId) : allowed;
  if (ids.length === 0) return [];
  const rows = await prisma.dispute.findMany({
    where: { businessId: { in: ids }, ...(query.status ? { status: query.status } : {}), ...(query.paymentId ? { paymentId: query.paymentId } : {}) },
    include: disputeInclude,
    orderBy: { openedAt: "desc" },
    take: query.limit,
  });
  return rows.map((row) => toRecord(row, false));
}

/** Merchant reply. Answering a request for information returns the dispute to review. */
export async function respondToDispute(disputeId: string, message: string, viewer: Viewer, meta: RequestMeta) {
  const dispute = await requireDispute(disputeId);
  await requireMember(viewer, dispute.businessId, "dispute:manage");
  if (!activeDisputeStatuses.includes(dispute.status as DisputeStatus)) {
    throw new AppError(409, "DISPUTE_NOT_ACTIVE", "This dispute is decided and no longer accepts replies");
  }
  await prisma.$transaction(async (tx) => {
    if (dispute.status === "AWAITING_INFORMATION") {
      await moveDispute(tx, dispute, "UNDER_REVIEW");
      await addEvent(tx, dispute.id, { kind: "MERCHANT_RESPONSE", visibility: "MERCHANT", actorUserId: viewer.id, fromStatus: dispute.status, toStatus: "UNDER_REVIEW", message });
    } else {
      await addEvent(tx, dispute.id, { kind: "MERCHANT_RESPONSE", visibility: "MERCHANT", actorUserId: viewer.id, message });
    }
    await audit(tx, viewer.id, "dispute.merchant_responded", dispute, meta);
  });
  return getDispute(dispute.id, viewer);
}

/** Evidence: private storage, malware scan when configured, content checked against its type. */
export async function addEvidence(
  disputeId: string,
  file: { fileName: string; contentType: string; bytes: Uint8Array },
  viewer: Viewer,
  asReviewer: boolean,
  meta: RequestMeta,
) {
  const dispute = await requireDispute(disputeId);
  if (asReviewer) await assertNoConflict(viewer.id, dispute.businessId);
  else await requireMember(viewer, dispute.businessId, "dispute:manage");
  if (!activeDisputeStatuses.includes(dispute.status as DisputeStatus)) {
    throw new AppError(409, "DISPUTE_NOT_ACTIVE", "Evidence cannot be added to a decided dispute");
  }
  if (!EVIDENCE_TYPES.includes(file.contentType)) throw new AppError(415, "DOCUMENT_TYPE", "Upload a PDF, JPEG or PNG file");
  if (file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw new AppError(413, "DOCUMENT_SIZE", "Evidence files must be between 1 byte and 5 MB");
  }
  if (!contentMatchesType(file.bytes, file.contentType)) {
    throw new AppError(415, "DOCUMENT_TYPE", "The file does not match the declared document type");
  }
  if ((await prisma.disputeEvidence.count({ where: { disputeId } })) >= MAX_EVIDENCE_FILES) {
    throw new AppError(409, "TOO_MANY_DOCUMENTS", `A dispute can hold at most ${MAX_EVIDENCE_FILES} evidence files`);
  }
  const scanStatus = await scanDocument(file.bytes, file.contentType);
  if (scanStatus === "INFECTED" || scanStatus === "FAILED") {
    await audit(prisma, viewer.id, "dispute.evidence_refused", dispute, meta, { scanStatus });
    throw new AppError(422, "DOCUMENT_REFUSED", scanStatus === "INFECTED" ? "The file was refused by the malware scanner" : "The file could not be scanned. Try again.");
  }
  const { storageKey } = reservePrivateDocument("dispute");
  await getDocumentStorage().put(storageKey, file.bytes, file.contentType);
  const fileName = (file.fileName.split(/[/\\]/).pop() ?? "evidence").replaceAll("\u0000", "").slice(0, 180) || "evidence";
  try {
    await prisma.$transaction(async (tx) => {
      const created = await tx.disputeEvidence.create({
        data: {
          disputeId,
          uploadedByUserId: viewer.id,
          uploadedByReviewer: asReviewer,
          fileReference: storageKey,
          fileName,
          fileType: file.contentType,
          sizeBytes: file.bytes.byteLength,
          sha256: createHash("sha256").update(file.bytes).digest("hex"),
          scanStatus,
        },
      });
      await addEvent(tx, disputeId, { kind: "EVIDENCE_ADDED", visibility: "MERCHANT", actorUserId: viewer.id, message: fileName });
      await audit(tx, viewer.id, "dispute.evidence_added", dispute, meta, { evidenceId: created.id, sizeBytes: file.bytes.byteLength, scanStatus, byReviewer: asReviewer });
    });
  } catch (error) {
    await getDocumentStorage()
      .delete(storageKey)
      .catch(() => undefined);
    throw error;
  }
  return asReviewer ? adminGetDispute(disputeId, viewer, meta) : getDispute(disputeId, viewer);
}

/** Streams evidence to a business member with dispute:view or to a reviewer outside the business. */
export async function readEvidence(disputeId: string, evidenceId: string, viewer: Viewer, asReviewer: boolean, meta: RequestMeta) {
  const evidence = await prisma.disputeEvidence.findFirst({ where: { id: evidenceId, disputeId }, include: { dispute: { select: { id: true, businessId: true } } } });
  if (!evidence) throw new AppError(404, "NOT_FOUND", "Evidence not found");
  if (asReviewer) await assertNoConflict(viewer.id, evidence.dispute.businessId);
  else await requireMember(viewer, evidence.dispute.businessId, "dispute:view");
  const stored = await getDocumentStorage().get(evidence.fileReference);
  if (!stored) throw new AppError(404, "NOT_FOUND", "Evidence file not found");
  await audit(prisma, viewer.id, "dispute.evidence_downloaded", evidence.dispute, meta, { evidenceId, byReviewer: asReviewer });
  return { bytes: stored.bytes, contentType: evidence.fileType, fileName: evidence.fileName };
}

// ---------------------------------------------------------------- reviewers

export async function adminListDisputes(reviewer: Viewer, query: AdminDisputeQuery): Promise<DisputeRecord[]> {
  const own = await memberBusinessIds(reviewer.id);
  const openedAt = query.from || query.to ? { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(query.to) } : {}) } : undefined;
  const rows = await prisma.dispute.findMany({
    where: {
      businessId: query.businessId ? { equals: query.businessId, notIn: own } : { notIn: own },
      ...(query.status ? { status: query.status } : {}),
      ...(query.disputeType ? { disputeType: query.disputeType } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.assignedToMe === "true" ? { assignedReviewerId: reviewer.id } : {}),
      ...(query.reference
        ? { OR: [{ disputeReference: { contains: query.reference, mode: "insensitive" as const } }, { payment: { reference: { contains: query.reference, mode: "insensitive" as const } } }] }
        : {}),
      ...(openedAt ? { openedAt } : {}),
    },
    include: disputeInclude,
    orderBy: [{ openedAt: "desc" }],
    take: query.limit,
  });
  return rows.map((row) => toRecord(row, true));
}

export async function adminGetDispute(disputeId: string, reviewer: Viewer, meta: RequestMeta): Promise<DisputeDetail> {
  const dispute = await requireDispute(disputeId);
  await assertNoConflict(reviewer.id, dispute.businessId);
  await audit(prisma, reviewer.id, "dispute.viewed", dispute, meta);
  return buildDetail(dispute, true);
}

async function requireReviewable(disputeId: string, reviewer: Viewer) {
  const dispute = await requireDispute(disputeId);
  await assertNoConflict(reviewer.id, dispute.businessId);
  return dispute;
}

/** Reviewers assign themselves; only platform administrators assign someone else. */
export async function assignDispute(disputeId: string, reviewerId: string, reason: string | undefined, actor: Viewer, meta: RequestMeta) {
  const dispute = await requireReviewable(disputeId, actor);
  if (reviewerId !== actor.id && actor.platformRole !== "PLATFORM_ADMIN") {
    throw new AppError(403, "FORBIDDEN", "Only a platform administrator can assign a dispute to someone else");
  }
  if (!(await isEligibleReviewer(reviewerId, dispute.businessId))) {
    throw new AppError(422, "INELIGIBLE_REVIEWER", "That person cannot review this dispute");
  }
  if (!activeDisputeStatuses.includes(dispute.status as DisputeStatus)) throw new AppError(409, "DISPUTE_NOT_ACTIVE", "This dispute is already decided");
  await prisma.$transaction(async (tx) => {
    if (dispute.status === "OPEN") {
      await moveDispute(tx, dispute, "UNDER_REVIEW", { assignedReviewerId: reviewerId });
      await addEvent(tx, dispute.id, { kind: "STATUS_CHANGED", visibility: "MERCHANT", actorUserId: actor.id, fromStatus: "OPEN", toStatus: "UNDER_REVIEW", message: "A reviewer is looking at this dispute." });
    } else {
      const updated = await tx.dispute.updateMany({ where: { id: dispute.id, status: dispute.status }, data: { assignedReviewerId: reviewerId } });
      if (updated.count === 0) throw new AppError(409, "DISPUTE_CHANGED", "The dispute changed. Reload and try again.");
    }
    await addEvent(tx, dispute.id, { kind: "ASSIGNED", visibility: "INTERNAL", actorUserId: actor.id, message: reason ?? null });
    await audit(tx, actor.id, "dispute.assigned", dispute, meta, { reviewerId, previousReviewerId: dispute.assignedReviewerId });
  });
  return adminGetDispute(dispute.id, actor, meta);
}

/** Decisions on a dispute belong to its assigned reviewer or a platform administrator. */
function assertDecider(dispute: DisputeRow, reviewer: Viewer) {
  if (reviewer.platformRole === "PLATFORM_ADMIN") return;
  if (dispute.assignedReviewerId !== reviewer.id) {
    throw new AppError(403, "NOT_ASSIGNED", "Assign this dispute to yourself before acting on it");
  }
  if (dispute.status === "ESCALATED") throw new AppError(403, "ESCALATED_TO_ADMIN", "An escalated dispute is decided by a platform administrator");
}

export async function requestInformation(disputeId: string, message: string, reviewer: Viewer, meta: RequestMeta) {
  const dispute = await requireReviewable(disputeId, reviewer);
  assertDecider(dispute, reviewer);
  let eventId = "";
  await prisma.$transaction(async (tx) => {
    await moveDispute(tx, dispute, "AWAITING_INFORMATION", dispute.assignedReviewerId ? {} : { assignedReviewerId: reviewer.id });
    const event = await addEvent(tx, dispute.id, { kind: "INFORMATION_REQUESTED", visibility: "MERCHANT", actorUserId: reviewer.id, fromStatus: dispute.status, toStatus: "AWAITING_INFORMATION", message });
    eventId = event.id;
    await audit(tx, reviewer.id, "dispute.information_requested", dispute, meta);
  });
  notificationEvents.disputeInformationRequested(dispute.id, eventId);
  return adminGetDispute(dispute.id, reviewer, meta);
}

export async function addInternalNote(disputeId: string, note: string, reviewer: Viewer, meta: RequestMeta) {
  const dispute = await requireReviewable(disputeId, reviewer);
  if (dispute.status === "CLOSED") throw new AppError(409, "DISPUTE_CLOSED", "A closed dispute cannot be changed");
  await prisma.$transaction(async (tx) => {
    await addEvent(tx, dispute.id, { kind: "INTERNAL_NOTE", visibility: "INTERNAL", actorUserId: reviewer.id, message: note });
    await audit(tx, reviewer.id, "dispute.note_added", dispute, meta);
  });
  return adminGetDispute(dispute.id, reviewer, meta);
}

export async function escalateDispute(disputeId: string, reason: string, reviewer: Viewer, meta: RequestMeta) {
  const dispute = await requireReviewable(disputeId, reviewer);
  assertDecider(dispute, reviewer);
  await prisma.$transaction(async (tx) => {
    await moveDispute(tx, dispute, "ESCALATED", { priority: dispute.priority === "URGENT" ? "URGENT" : "HIGH" });
    await addEvent(tx, dispute.id, { kind: "STATUS_CHANGED", visibility: "MERCHANT", actorUserId: reviewer.id, fromStatus: dispute.status, toStatus: "ESCALATED", message: "Passed to a senior reviewer." });
    await addEvent(tx, dispute.id, { kind: "INTERNAL_NOTE", visibility: "INTERNAL", actorUserId: reviewer.id, message: `Escalation reason: ${reason}` });
    await audit(tx, reviewer.id, "dispute.escalated", dispute, meta);
  });
  return adminGetDispute(dispute.id, reviewer, meta);
}

/** Records the decision. It never creates, approves or executes a refund. */
export async function resolveDispute(disputeId: string, input: ResolveDisputeInput, reviewer: Viewer, meta: RequestMeta) {
  const dispute = await requireReviewable(disputeId, reviewer);
  assertDecider(dispute, reviewer);
  await prisma.$transaction(async (tx) => {
    await moveDispute(tx, dispute, input.outcome, {
      resolution: input.resolution,
      resolutionNotes: input.notes,
      resolvedByUserId: reviewer.id,
      resolvedAt: new Date(),
      ...(dispute.assignedReviewerId ? {} : { assignedReviewerId: reviewer.id }),
    });
    await addEvent(tx, dispute.id, { kind: "RESOLVED", visibility: "MERCHANT", actorUserId: reviewer.id, fromStatus: dispute.status, toStatus: input.outcome, message: input.notes });
    await audit(tx, reviewer.id, input.outcome === "RESOLVED" ? "dispute.resolved" : "dispute.rejected", dispute, meta, { resolution: input.resolution });
  });
  notificationEvents.disputeResolved(dispute.id);
  return adminGetDispute(dispute.id, reviewer, meta);
}

export async function closeDispute(disputeId: string, reason: string | undefined, reviewer: Viewer, meta: RequestMeta) {
  const dispute = await requireReviewable(disputeId, reviewer);
  await prisma.$transaction(async (tx) => {
    await moveDispute(tx, dispute, "CLOSED", { closedAt: new Date() });
    await addEvent(tx, dispute.id, { kind: "STATUS_CHANGED", visibility: "MERCHANT", actorUserId: reviewer.id, fromStatus: dispute.status, toStatus: "CLOSED", message: null });
    if (reason) await addEvent(tx, dispute.id, { kind: "INTERNAL_NOTE", visibility: "INTERNAL", actorUserId: reviewer.id, message: reason });
    await audit(tx, reviewer.id, "dispute.closed", dispute, meta);
  });
  return adminGetDispute(dispute.id, reviewer, meta);
}

/** Aggregate counts only: no merchant details. */
export async function disputeReport(range: { from?: string; to?: string }): Promise<DisputeReport> {
  const openedAt = range.from || range.to ? { ...(range.from ? { gte: new Date(range.from) } : {}), ...(range.to ? { lte: new Date(range.to) } : {}) } : undefined;
  const where = openedAt ? { openedAt } : {};
  const disputes = await prisma.dispute.findMany({
    where,
    select: { id: true, status: true, disputeType: true, resolution: true, openedAt: true, resolvedAt: true },
  });
  const ids = disputes.map((dispute) => dispute.id);
  const [escalated, refunds] = await Promise.all([
    ids.length ? prisma.disputeEvent.findMany({ where: { disputeId: { in: ids }, toStatus: "ESCALATED" }, select: { disputeId: true }, distinct: ["disputeId"] }) : Promise.resolve([]),
    ids.length ? prisma.refund.findMany({ where: { disputeId: { in: ids } }, select: { status: true } }) : Promise.resolve([]),
  ]);
  const count = (values: (string | null)[]) => values.reduce<Record<string, number>>((acc, value) => {
    if (value) acc[value] = (acc[value] ?? 0) + 1;
    return acc;
  }, {});
  const decided = disputes.filter((dispute) => dispute.resolvedAt !== null);
  const hours = decided.map((dispute) => (dispute.resolvedAt!.getTime() - dispute.openedAt.getTime()) / 3_600_000);
  return {
    from: range.from ?? null,
    to: range.to ?? null,
    total: disputes.length,
    byStatus: count(disputes.map((dispute) => dispute.status)),
    byType: count(disputes.map((dispute) => dispute.disputeType)),
    byResolution: count(disputes.map((dispute) => dispute.resolution)),
    decided: decided.length,
    averageHoursToDecision: hours.length ? Math.round((hours.reduce((sum, value) => sum + value, 0) / hours.length) * 10) / 10 : null,
    escalated: escalated.length,
    refundsLinked: refunds.length,
    refundsCompleted: refunds.filter((refund) => refund.status === "COMPLETED").length,
  };
}

/** Whether a member may act on disputes: used by the web app to show or hide controls. */
export async function disputePermissions(viewer: Viewer, businessId: string) {
  const role = await memberRole(viewer, businessId);
  return { manage: role ? roleHasPermission(role, "dispute:manage") : false };
}
