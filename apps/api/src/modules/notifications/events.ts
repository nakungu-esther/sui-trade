import { formatMinorUnits, roleHasPermission } from "@suitrade/shared";
import { z } from "zod";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { describeUserAgent, formatCalendarDate, formatInstant, walletTail } from "./format";
import { eligibleReviewers } from "../risk/reviewers";
import { notifyBusinessMembers, notifyUsers, type NotifyResult } from "./notification.service";

/**
 * Domain events that produce notifications. Business code calls notificationEvents.* after its
 * transaction commits. Each handler reloads the record and checks its state, so a caller cannot make
 * the system announce something that did not happen. There is no HTTP route to any of these.
 */

const uuid = z.uuid();
const pending = new Set<Promise<void>>();

/** Runs a handler in the background. A notification failure never fails the business action. */
function dispatch(event: string, task: () => Promise<unknown>): void {
  const promise: Promise<void> = Promise.resolve()
    .then(task)
    .then(
      () => undefined,
      (error: unknown) => {
        logger.error({ err: error, event }, "Notification event failed");
      },
    )
    .finally(() => {
      pending.delete(promise);
    });
  pending.add(promise);
}

/** Waits for background notification work. Used by tests and graceful shutdown. */
export async function drainNotificationEvents(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
}

function refuse(event: string, reason: string, context: Record<string, unknown>): null {
  logger.warn({ event, reason, ...context }, "Notification not created");
  return null;
}

/** Fiat keeps its currency precision, such as 30.25 USD. */
function money(amount: bigint, decimals: number, unit: string): string {
  return `${formatMinorUnits(amount, decimals)} ${unit.trim()}`;
}

/** Token amounts drop trailing zeros: 5 SUI rather than 5.000000000 SUI. Exact, no rounding. */
function tokenAmount(amount: bigint, decimals: number, unit: string): string {
  const exact = formatMinorUnits(amount, decimals);
  const trimmed = exact.includes(".") ? exact.replace(/0+$/, "").replace(/\.$/, "") : exact;
  return `${trimmed} ${unit.trim()}`;
}

/** Replaces control characters with spaces, so stored text cannot carry terminal or log escapes. */
function cleanText(value: string, max: number): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? " " : char;
  }
  return out.trim().slice(0, max);
}

// ---------------------------------------------------------------- invoices

async function invoiceIssued(invoiceId: string): Promise<NotifyResult | null> {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) return refuse("invoice.issued", "invoice not found", { invoiceId });
  if (invoice.status === "DRAFT" || invoice.status === "CANCELLED") {
    return refuse("invoice.issued", "invoice is not issued", { invoiceId, status: invoice.status });
  }
  return notifyBusinessMembers(invoice.businessId, "invoice:view", {
    type: "invoice.issued",
    eventKey: `invoice.issued:${invoice.id}`,
    referenceType: "invoice",
    referenceId: invoice.id,
    content: {
      title: `Invoice ${invoice.invoiceNumber} issued`,
      message: `${invoice.invoiceNumber} for ${invoice.buyerName} (${money(invoice.totalMinor, invoice.currencyDecimals, invoice.currency)}) is due on ${formatCalendarDate(invoice.dueAt)}.`,
    },
  });
}

async function invoiceCancelled(invoiceId: string): Promise<NotifyResult | null> {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) return refuse("invoice.cancelled", "invoice not found", { invoiceId });
  if (invoice.status !== "CANCELLED") {
    return refuse("invoice.cancelled", "invoice is not cancelled", { invoiceId, status: invoice.status });
  }
  return notifyBusinessMembers(invoice.businessId, "invoice:view", {
    type: "invoice.cancelled",
    eventKey: `invoice.cancelled:${invoice.id}`,
    referenceType: "invoice",
    referenceId: invoice.id,
    content: {
      title: `Invoice ${invoice.invoiceNumber} cancelled`,
      message: `${invoice.invoiceNumber} for ${invoice.buyerName} was cancelled and can no longer be paid.`,
    },
  });
}

/** Scheduler only. The event key includes the due date so a reminder is sent once per due date. */
export async function invoiceDueSoon(invoiceId: string): Promise<NotifyResult | null> {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice || (invoice.status !== "ISSUED" && invoice.status !== "PARTIALLY_PAID")) return null;
  return notifyBusinessMembers(invoice.businessId, "invoice:view", {
    type: "invoice.due_soon",
    eventKey: `invoice.due_soon:${invoice.id}:${invoice.dueAt.toISOString().slice(0, 10)}`,
    referenceType: "invoice",
    referenceId: invoice.id,
    content: {
      title: `Invoice ${invoice.invoiceNumber} is due soon`,
      message: `${invoice.invoiceNumber} for ${invoice.buyerName} is due on ${formatCalendarDate(invoice.dueAt)} and is not paid in full.`,
    },
  });
}

/** Scheduler only. One overdue notice per invoice. */
export async function invoiceOverdue(invoiceId: string, now = new Date()): Promise<NotifyResult | null> {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice || invoice.dueAt > now) return null;
  if (!["ISSUED", "PARTIALLY_PAID", "EXPIRED"].includes(invoice.status)) return null;
  return notifyBusinessMembers(invoice.businessId, "invoice:view", {
    type: "invoice.overdue",
    eventKey: `invoice.overdue:${invoice.id}`,
    referenceType: "invoice",
    referenceId: invoice.id,
    content: {
      title: `Invoice ${invoice.invoiceNumber} is overdue`,
      message: `${invoice.invoiceNumber} for ${invoice.buyerName} was due on ${formatCalendarDate(invoice.dueAt)} and is not paid in full.`,
    },
  });
}

// ---------------------------------------------------------------- payments

/**
 * Only announces a payment that the backend verified on chain: the payment is CONFIRMED and its
 * BlockchainTransaction succeeded and matches the intent's recipient, token, network, and amount.
 */
async function paymentVerified(paymentId: string): Promise<NotifyResult | null> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      blockchainTransaction: true,
      paymentIntent: { include: { supportedAsset: { select: { symbol: true } } } },
      invoice: { select: { invoiceNumber: true, status: true } },
    },
  });
  if (!payment) return refuse("payment.received", "payment not found", { paymentId });
  const chain = payment.blockchainTransaction;
  const intent = payment.paymentIntent;
  const verified =
    payment.status === "CONFIRMED" &&
    payment.confirmedAt !== null &&
    chain !== null &&
    chain.executionStatus === "SUCCESS" &&
    chain.amountBase === payment.amountBase &&
    chain.recipientAddress === intent.recipientAddress &&
    chain.tokenType === intent.tokenType &&
    chain.network === intent.network;
  if (!verified) {
    return refuse("payment.received", "payment is not independently verified", { paymentId, status: payment.status });
  }
  const partial = payment.invoice.status === "PARTIALLY_PAID" || payment.amountBase < intent.expectedAmountBase;
  const amount = tokenAmount(payment.amountBase, intent.decimals, intent.supportedAsset?.symbol ?? "tokens");
  return notifyBusinessMembers(payment.businessId, "payment:view", {
    type: partial ? "payment.partially_received" : "payment.received",
    // One key for both types, so a payment is announced once even if its classification is re-evaluated.
    eventKey: `payment.received:${payment.id}`,
    referenceType: "payment",
    referenceId: payment.id,
    content: {
      title: partial ? `Partial payment for ${payment.invoice.invoiceNumber}` : `Payment received for ${payment.invoice.invoiceNumber}`,
      message: `${amount} received for invoice ${payment.invoice.invoiceNumber}, verified on Sui ${chain.network}.${partial ? " A balance remains on the invoice." : ""}`,
    },
  });
}

async function paymentVerificationFailed(paymentId: string): Promise<NotifyResult | null> {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { invoice: { select: { invoiceNumber: true } } },
  });
  if (!payment) return refuse("payment.verification_failed", "payment not found", { paymentId });
  if (payment.status !== "FAILED") {
    return refuse("payment.verification_failed", "payment has not failed", { paymentId, status: payment.status });
  }
  return notifyBusinessMembers(payment.businessId, "payment:view", {
    type: "payment.verification_failed",
    eventKey: `payment.verification_failed:${payment.id}`,
    referenceType: "payment",
    referenceId: payment.id,
    content: {
      title: `Payment for ${payment.invoice.invoiceNumber} could not be verified`,
      message: `A payment submitted for invoice ${payment.invoice.invoiceNumber} failed verification and was not credited.`,
    },
  });
}

async function paymentIntentExpired(intentId: string): Promise<NotifyResult | null> {
  const intent = await prisma.paymentIntent.findUnique({
    where: { id: intentId },
    include: { invoice: { select: { id: true, invoiceNumber: true } } },
  });
  if (!intent) return refuse("payment.intent_expired", "payment intent not found", { intentId });
  if (intent.status !== "EXPIRED") {
    return refuse("payment.intent_expired", "payment intent has not expired", { intentId, status: intent.status });
  }
  return notifyBusinessMembers(intent.businessId, "payment:view", {
    type: "payment.intent_expired",
    eventKey: `payment_intent.expired:${intent.id}`,
    referenceType: "invoice",
    referenceId: intent.invoice.id,
    content: {
      title: `Payment request for ${intent.invoice.invoiceNumber} expired`,
      message: `The payment request for invoice ${intent.invoice.invoiceNumber} expired before a verified payment arrived.`,
    },
  });
}

/** Scheduler only. */
export async function paymentIntentExpiring(intentId: string, now = new Date()): Promise<NotifyResult | null> {
  const intent = await prisma.paymentIntent.findUnique({
    where: { id: intentId },
    include: { invoice: { select: { id: true, invoiceNumber: true } } },
  });
  if (!intent || (intent.status !== "CREATED" && intent.status !== "PENDING") || intent.expiresAt <= now) return null;
  return notifyBusinessMembers(intent.businessId, "payment:view", {
    type: "payment.intent_expiring",
    eventKey: `payment_intent.expiring:${intent.id}`,
    referenceType: "invoice",
    referenceId: intent.invoice.id,
    content: (recipient) => ({
      title: `Payment request for ${intent.invoice.invoiceNumber} expires soon`,
      message: `The payment request for invoice ${intent.invoice.invoiceNumber} expires at ${formatInstant(intent.expiresAt, recipient.timezone)}.`,
    }),
  });
}

// ---------------------------------------------------------------- settlements

async function loadSettlement(settlementId: string) {
  return prisma.settlement.findUnique({
    where: { id: settlementId },
    include: {
      payment: { select: { invoice: { select: { invoiceNumber: true } } } },
      statusHistory: { select: { fromStatus: true, toStatus: true } },
    },
  });
}

function occurrences(history: Array<{ toStatus: string }>, status: string): number {
  return Math.max(1, history.filter((row) => row.toStatus === status).length);
}

async function settlementRequested(settlementId: string): Promise<NotifyResult | null> {
  const settlement = await loadSettlement(settlementId);
  if (!settlement) return refuse("settlement.requested", "settlement not found", { settlementId });
  if (settlement.status === "NOT_REQUESTED" || settlement.status === "CANCELLED") {
    return refuse("settlement.requested", "settlement was not requested", { settlementId, status: settlement.status });
  }
  const invoiceNumber = settlement.payment.invoice.invoiceNumber;
  return notifyBusinessMembers(settlement.businessId, "settlement:view", {
    type: "settlement.requested",
    eventKey: `settlement.requested:${settlement.id}:${occurrences(settlement.statusHistory, "QUOTE_PENDING")}`,
    referenceType: "settlement",
    referenceId: settlement.id,
    content: {
      title: `Settlement requested for ${invoiceNumber}`,
      message: `A local-currency payout was requested for the payment on invoice ${invoiceNumber}.`,
    },
  });
}

async function settlementProcessing(settlementId: string): Promise<NotifyResult | null> {
  const settlement = await loadSettlement(settlementId);
  if (!settlement) return refuse("settlement.processing", "settlement not found", { settlementId });
  if (settlement.status !== "PROCESSING") {
    return refuse("settlement.processing", "settlement is not processing", { settlementId, status: settlement.status });
  }
  const invoiceNumber = settlement.payment.invoice.invoiceNumber;
  return notifyBusinessMembers(settlement.businessId, "settlement:view", {
    type: "settlement.processing",
    eventKey: `settlement.processing:${settlement.id}:${occurrences(settlement.statusHistory, "PROCESSING")}`,
    referenceType: "settlement",
    referenceId: settlement.id,
    content: {
      title: `Settlement processing for ${invoiceNumber}`,
      message: `The payout provider is processing the settlement for invoice ${invoiceNumber}.`,
    },
  });
}

/**
 * Only announces completion that the payout provider confirmed: the settlement is COMPLETED, has a
 * completion time and a provider reference from a configured provider, and its history shows the
 * PROCESSING to COMPLETED step. A confirmed on-chain payment alone is never enough.
 */
async function settlementCompleted(settlementId: string): Promise<NotifyResult | null> {
  const settlement = await loadSettlement(settlementId);
  if (!settlement) return refuse("settlement.completed", "settlement not found", { settlementId });
  const confirmed =
    settlement.status === "COMPLETED" &&
    settlement.completedAt !== null &&
    Boolean(settlement.providerReference?.trim()) &&
    settlement.provider !== "unconfigured" &&
    settlement.statusHistory.some((row) => row.fromStatus === "PROCESSING" && row.toStatus === "COMPLETED");
  if (!confirmed) {
    return refuse("settlement.completed", "settlement completion is not confirmed by the provider", {
      settlementId,
      status: settlement.status,
    });
  }
  const invoiceNumber = settlement.payment.invoice.invoiceNumber;
  const payout =
    settlement.expectedPayoutMinor !== null && settlement.payoutCurrency && settlement.payoutDecimals !== null
      ? ` Payout: ${money(settlement.expectedPayoutMinor, settlement.payoutDecimals, settlement.payoutCurrency)}.`
      : "";
  const sandbox = settlement.simulated ? " Sandbox settlement: no real funds moved." : "";
  return notifyBusinessMembers(settlement.businessId, "settlement:view", {
    type: "settlement.completed",
    eventKey: `settlement.completed:${settlement.id}`,
    referenceType: "settlement",
    referenceId: settlement.id,
    content: {
      title: `Settlement completed for ${invoiceNumber}`,
      message: `The payout provider confirmed the settlement for invoice ${invoiceNumber}.${payout}${sandbox}`,
    },
  });
}

async function settlementFailed(settlementId: string): Promise<NotifyResult | null> {
  const settlement = await loadSettlement(settlementId);
  if (!settlement) return refuse("settlement.failed", "settlement not found", { settlementId });
  if (settlement.status !== "FAILED") {
    return refuse("settlement.failed", "settlement has not failed", { settlementId, status: settlement.status });
  }
  const invoiceNumber = settlement.payment.invoice.invoiceNumber;
  return notifyBusinessMembers(settlement.businessId, "settlement:view", {
    type: "settlement.failed",
    eventKey: `settlement.failed:${settlement.id}:${occurrences(settlement.statusHistory, "FAILED")}`,
    referenceType: "settlement",
    referenceId: settlement.id,
    content: {
      title: `Settlement failed for ${invoiceNumber}`,
      message: `The settlement for invoice ${invoiceNumber} failed. The received funds stay in place until a new request is made.`,
    },
  });
}

// ---------------------------------------------------------------- reconciliation

type DiscrepancyEvent = { businessId: string; discrepancyId: string; summary: string };

async function discrepancy(kind: "detected" | "resolved", input: DiscrepancyEvent): Promise<NotifyResult | null> {
  const type = kind === "detected" ? "reconciliation.discrepancy_detected" : "reconciliation.discrepancy_resolved";
  if (!uuid.safeParse(input.businessId).success || !uuid.safeParse(input.discrepancyId).success) {
    return refuse(type, "invalid ids", {});
  }
  const business = await prisma.business.findUnique({ where: { id: input.businessId }, select: { id: true } });
  if (!business) return refuse(type, "business not found", { businessId: input.businessId });
  const summary = cleanText(input.summary, 300);
  return notifyBusinessMembers(business.id, "report:view", {
    type,
    eventKey: `${type}:${input.discrepancyId}`,
    referenceType: "reconciliation_discrepancy",
    referenceId: input.discrepancyId,
    content: {
      title: kind === "detected" ? "Reconciliation discrepancy detected" : "Reconciliation discrepancy resolved",
      message: summary || (kind === "detected" ? "A record did not match during reconciliation." : "A reconciliation discrepancy was resolved."),
    },
  });
}

// ---------------------------------------------------------------- security

async function walletConnected(walletId: string, actorUserId: string): Promise<NotifyResult | null> {
  const wallet = await prisma.wallet.findUnique({ where: { id: walletId }, include: { business: { select: { businessName: true } } } });
  if (!wallet) return refuse("security.wallet_connected", "wallet not found", { walletId });
  const actor = await prisma.user.findUnique({ where: { id: actorUserId }, select: { fullName: true } });
  return notifyBusinessMembers(wallet.businessId, "settings:manage", {
    type: "security.wallet_connected",
    eventKey: `security.wallet_connected:${wallet.id}`,
    referenceType: "wallet",
    referenceId: wallet.id,
    content: {
      title: "New wallet added",
      message: `${actor?.fullName ?? "A team member"} added a Sui ${wallet.network} wallet ending ${walletTail(wallet.walletAddress)} to ${wallet.business.businessName}. Ownership is not verified yet.`,
    },
  });
}

async function walletVerified(walletId: string, actorUserId: string): Promise<NotifyResult | null> {
  const wallet = await prisma.wallet.findUnique({ where: { id: walletId }, include: { business: { select: { businessName: true } } } });
  if (!wallet) return refuse("security.wallet_verified", "wallet not found", { walletId });
  if (!wallet.isVerified) return refuse("security.wallet_verified", "wallet is not verified", { walletId });
  const actor = await prisma.user.findUnique({ where: { id: actorUserId }, select: { fullName: true } });
  return notifyBusinessMembers(wallet.businessId, "settings:manage", {
    type: "security.wallet_verified",
    eventKey: `security.wallet_verified:${wallet.id}`,
    referenceType: "wallet",
    referenceId: wallet.id,
    content: {
      title: "Wallet ownership verified",
      message: `${actor?.fullName ?? "A team member"} proved control of the ${wallet.network} wallet ending ${walletTail(wallet.walletAddress)} for ${wallet.business.businessName}.`,
    },
  });
}

/** Alerts when a sign-in comes from a device and network pair this account has not used before. */
async function newSignIn(userId: string, sessionId: string): Promise<NotifyResult | null> {
  const session = await prisma.session.findUnique({ where: { id: sessionId } });
  if (!session || session.userId !== userId) return refuse("security.new_sign_in", "session not found", { sessionId });
  const earlier = await prisma.session.findMany({
    where: { userId, id: { not: sessionId }, createdAt: { lte: session.createdAt } },
    select: { userAgent: true, ipAddress: true },
    take: 200,
    orderBy: { createdAt: "desc" },
  });
  if (earlier.length === 0) return null;
  const seen = earlier.some((row) => row.userAgent === session.userAgent && row.ipAddress === session.ipAddress);
  if (seen) return null;
  return notifyUsers([userId], {
    type: "security.new_sign_in",
    eventKey: `security.new_sign_in:${session.id}`,
    referenceType: "session",
    referenceId: session.id,
    content: (recipient) => ({
      title: "New sign-in to your account",
      message: `Signed in from ${describeUserAgent(session.userAgent)}${session.ipAddress ? ` (IP ${session.ipAddress})` : ""} at ${formatInstant(session.createdAt, recipient.timezone)}. If this was not you, contact support.`,
    }),
  });
}

async function ownershipTransferred(input: {
  businessId: string;
  fromUserId: string;
  toUserId: string;
  eventId: string;
}): Promise<NotifyResult | null> {
  const business = await prisma.business.findUnique({ where: { id: input.businessId }, select: { id: true, businessName: true, ownerId: true } });
  if (!business || business.ownerId !== input.toUserId) {
    return refuse("security.ownership_transferred", "ownership does not match", { businessId: input.businessId });
  }
  const people = await prisma.user.findMany({ where: { id: { in: [input.fromUserId, input.toUserId] } }, select: { id: true, fullName: true } });
  const nameOf = (id: string) => people.find((person) => person.id === id)?.fullName ?? "a team member";
  return notifyUsers([input.fromUserId, input.toUserId], {
    type: "security.ownership_transferred",
    eventKey: `security.ownership_transferred:${input.eventId}`,
    businessId: business.id,
    referenceType: "business",
    referenceId: business.id,
    content: (recipient) => ({
      title: "Business ownership transferred",
      message:
        recipient.userId === input.toUserId
          ? `${nameOf(input.fromUserId)} transferred ownership of ${business.businessName} to you.`
          : `You transferred ownership of ${business.businessName} to ${nameOf(input.toUserId)}. Your role is now Administrator.`,
    }),
  });
}

async function memberRoleChanged(input: {
  businessId: string;
  userId: string;
  fromRole: string;
  toRole: string;
  eventId: string;
}): Promise<NotifyResult | null> {
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId: input.businessId, userId: input.userId } },
    include: { business: { select: { businessName: true } } },
  });
  if (!member || member.role !== input.toRole) {
    return refuse("security.role_changed", "membership does not match", { businessId: input.businessId });
  }
  return notifyUsers([input.userId], {
    type: "security.role_changed",
    eventKey: `security.role_changed:${input.eventId}`,
    businessId: input.businessId,
    referenceType: "business",
    referenceId: input.businessId,
    content: {
      title: "Your role changed",
      message: `Your role in ${member.business.businessName} changed from ${input.fromRole.replace("_", " ").toLowerCase()} to ${input.toRole.replace("_", " ").toLowerCase()}.`,
    },
  });
}

async function memberRemoved(input: { businessId: string; userId: string; eventId: string }): Promise<NotifyResult | null> {
  const stillMember = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId: input.businessId, userId: input.userId } },
    select: { id: true },
  });
  if (stillMember) return refuse("security.member_removed", "user is still a member", { businessId: input.businessId });
  const business = await prisma.business.findUnique({ where: { id: input.businessId }, select: { businessName: true } });
  if (!business) return null;
  // No businessId: the removed user can no longer see that business's notifications, but must see this one.
  return notifyUsers([input.userId], {
    type: "security.member_removed",
    eventKey: `security.member_removed:${input.eventId}`,
    referenceType: "business",
    referenceId: input.businessId,
    content: {
      title: "Removed from a business",
      message: `Your access to ${business.businessName} was removed.`,
    },
  });
}

/** eventId is the reset token id or the audit row id, so a retry cannot notify twice. */
async function passwordChanged(userId: string, eventId: string): Promise<NotifyResult | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordChangedAt: true } });
  if (!user?.passwordChangedAt) return refuse("security.password_changed", "password was not changed", { userId });
  return notifyUsers([userId], {
    type: "security.password_changed",
    eventKey: `security.password_changed:${eventId}`,
    referenceType: null,
    referenceId: null,
    content: (recipient) => ({
      title: "Your password was changed",
      message: `Your password was changed at ${formatInstant(user.passwordChangedAt as Date, recipient.timezone)} and other sessions were signed out. If this was not you, reset your password and contact support.`,
    }),
  });
}

// ---------------------------------------------------------------- risk review
// In-app only, to risk reviewers and administrators who are not members of the business. Messages
// carry no risk details: the reviewer opens the dashboard, where access is checked and logged.

const shortId = (id: string) => id.slice(0, 8);

async function riskCriticalAlert(alertId: string): Promise<NotifyResult | null> {
  const alert = await prisma.riskAlert.findUnique({ where: { id: alertId }, select: { id: true, businessId: true, severity: true, status: true } });
  if (!alert || alert.severity !== "CRITICAL" || alert.status !== "OPEN") return refuse("risk.critical_alert", "alert is not an open critical alert", { alertId });
  const reviewers = await eligibleReviewers(alert.businessId);
  return notifyUsers(reviewers.map((user) => user.id), {
    type: "risk.critical_alert",
    eventKey: `risk.critical_alert:${alert.id}`,
    referenceType: "risk_alert",
    referenceId: alert.id,
    content: { title: "Critical risk alert needs review", message: `Alert ${shortId(alert.id)} is waiting for review in the risk dashboard.` },
  });
}

async function riskCaseEscalated(caseId: string, eventId: string): Promise<NotifyResult | null> {
  const riskCase = await prisma.riskCase.findUnique({ where: { id: caseId }, select: { id: true, businessId: true, caseStatus: true } });
  if (!riskCase || riskCase.caseStatus !== "ESCALATED") return refuse("risk.case_escalated", "case is not escalated", { caseId });
  const admins = await eligibleReviewers(riskCase.businessId, { adminsOnly: true });
  return notifyUsers(admins.map((user) => user.id), {
    type: "risk.case_escalated",
    eventKey: `risk.case_escalated:${eventId}`,
    referenceType: "risk_case",
    referenceId: riskCase.id,
    content: { title: "Risk case escalated", message: `Case ${shortId(riskCase.id)} was escalated and needs an administrator's decision.` },
  });
}

async function riskCaseReassignmentRequired(caseId: string, eventId: string): Promise<NotifyResult | null> {
  const riskCase = await prisma.riskCase.findUnique({ where: { id: caseId }, select: { id: true, businessId: true, caseStatus: true } });
  if (!riskCase || !["UNDER_REVIEW", "ESCALATED"].includes(riskCase.caseStatus)) return refuse("risk.case_reassignment_required", "case is not open", { caseId });
  const admins = await eligibleReviewers(riskCase.businessId, { adminsOnly: true });
  return notifyUsers(admins.map((user) => user.id), {
    type: "risk.case_reassignment_required",
    eventKey: `risk.case_reassignment_required:${eventId}`,
    referenceType: "risk_case",
    referenceId: riskCase.id,
    content: { title: "Risk case needs a new reviewer", message: `The reviewer assigned to case ${shortId(riskCase.id)} can no longer review it. Assign another reviewer.` },
  });
}

async function riskReviewOverdue(caseId: string, now = new Date()): Promise<NotifyResult | null> {
  const riskCase = await prisma.riskCase.findUnique({ where: { id: caseId }, select: { id: true, businessId: true, caseStatus: true, dueAt: true, assignedReviewerId: true } });
  if (!riskCase || !["UNDER_REVIEW", "ESCALATED"].includes(riskCase.caseStatus) || riskCase.dueAt > now) {
    return refuse("risk.review_overdue", "case is not overdue", { caseId });
  }
  const reviewers = await eligibleReviewers(riskCase.businessId);
  const assigned = reviewers.find((user) => user.id === riskCase.assignedReviewerId);
  const recipients = assigned ? [assigned.id] : reviewers.map((user) => user.id);
  return notifyUsers(recipients, {
    type: "risk.review_overdue",
    eventKey: `risk.review_overdue:${riskCase.id}:${riskCase.dueAt.toISOString()}`,
    referenceType: "risk_case",
    referenceId: riskCase.id,
    content: { title: "Risk review overdue", message: `Case ${shortId(riskCase.id)} passed its review due time.` },
  });
}

async function riskCaseResolved(caseId: string): Promise<NotifyResult | null> {
  const riskCase = await prisma.riskCase.findUnique({
    where: { id: caseId },
    select: { id: true, businessId: true, caseStatus: true, assignedReviewerId: true, openedByUserId: true, decidedByUserId: true },
  });
  if (!riskCase || !["RESOLVED", "FALSE_POSITIVE"].includes(riskCase.caseStatus)) return refuse("risk.case_resolved", "case is not resolved", { caseId });
  const eligible = new Set((await eligibleReviewers(riskCase.businessId)).map((user) => user.id));
  const recipients = [riskCase.assignedReviewerId, riskCase.openedByUserId].filter(
    (id): id is string => Boolean(id) && id !== riskCase.decidedByUserId && eligible.has(id as string),
  );
  if (recipients.length === 0) return refuse("risk.case_resolved", "no one else to notify", { caseId });
  return notifyUsers([...new Set(recipients)], {
    type: "risk.case_resolved",
    eventKey: `risk.case_resolved:${riskCase.id}`,
    referenceType: "risk_case",
    referenceId: riskCase.id,
    content: { title: "Risk case resolved", message: `Case ${shortId(riskCase.id)} has a recorded decision.` },
  });
}

// ---------------------------------------------------------------- disputes and refunds
// Messages carry references and statuses only: no descriptions, notes, addresses or reviewer names.

async function membersWith(businessId: string, permission: "dispute:view" | "refund:approve" | "refund:request" | "payment:view", exclude: (string | null)[] = []) {
  const members = await prisma.businessMember.findMany({ where: { businessId, user: { status: "ACTIVE" } }, select: { userId: true, role: true } });
  return members.filter((member) => roleHasPermission(member.role, permission) && !exclude.includes(member.userId)).map((member) => member.userId);
}

async function disputeOpened(disputeId: string): Promise<NotifyResult | null> {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId }, select: { id: true, businessId: true, status: true, disputeReference: true, openedByUserId: true } });
  if (!dispute || dispute.status === "CLOSED") return refuse("dispute.opened", "dispute not found or closed", { disputeId });
  const reviewers = await eligibleReviewers(dispute.businessId);
  const merchants = await membersWith(dispute.businessId, "dispute:view", [dispute.openedByUserId]);
  if (merchants.length > 0) {
    await notifyUsers(merchants, {
      type: "dispute.opened",
      eventKey: `dispute.opened:${dispute.id}`,
      businessId: dispute.businessId,
      referenceType: "dispute",
      referenceId: dispute.id,
      content: { title: `Dispute ${dispute.disputeReference} opened`, message: `A colleague opened dispute ${dispute.disputeReference}.` },
    });
  }
  return notifyUsers(reviewers.map((reviewer) => reviewer.id), {
    type: "dispute.opened",
    eventKey: `dispute.opened.review:${dispute.id}`,
    referenceType: "dispute_review",
    referenceId: dispute.id,
    content: { title: "New dispute to review", message: `Dispute ${dispute.disputeReference} is waiting in the dispute queue.` },
  });
}

async function disputeInformationRequested(disputeId: string, eventId: string): Promise<NotifyResult | null> {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId }, select: { id: true, businessId: true, status: true, disputeReference: true } });
  if (!dispute || dispute.status !== "AWAITING_INFORMATION") return refuse("dispute.information_requested", "dispute is not awaiting information", { disputeId });
  return notifyUsers(await membersWith(dispute.businessId, "dispute:view"), {
    type: "dispute.information_requested",
    eventKey: `dispute.information_requested:${eventId}`,
    businessId: dispute.businessId,
    referenceType: "dispute",
    referenceId: dispute.id,
    content: { title: `More information needed for ${dispute.disputeReference}`, message: "The review team asked a question about your dispute. Reply on the dispute page." },
  });
}

async function disputeResolved(disputeId: string): Promise<NotifyResult | null> {
  const dispute = await prisma.dispute.findUnique({ where: { id: disputeId }, select: { id: true, businessId: true, status: true, disputeReference: true } });
  if (!dispute || (dispute.status !== "RESOLVED" && dispute.status !== "REJECTED")) return refuse("dispute.resolved", "dispute is not decided", { disputeId });
  return notifyUsers(await membersWith(dispute.businessId, "dispute:view"), {
    type: "dispute.resolved",
    eventKey: `dispute.resolved:${dispute.id}`,
    businessId: dispute.businessId,
    referenceType: "dispute",
    referenceId: dispute.id,
    content: {
      title: `Dispute ${dispute.disputeReference} ${dispute.status === "RESOLVED" ? "resolved" : "rejected"}`,
      message: "A decision was recorded. Open the dispute to read it.",
    },
  });
}

async function refundApprovalRequired(refundId: string): Promise<NotifyResult | null> {
  const refund = await prisma.refund.findUnique({
    where: { id: refundId },
    select: { id: true, businessId: true, status: true, refundReference: true, initiatedByUserId: true, platformApprovalRequired: true },
  });
  if (!refund || refund.status !== "PENDING_APPROVAL") return refuse("refund.approval_required", "refund is not pending approval", { refundId });
  if (refund.platformApprovalRequired) {
    const reviewers = await eligibleReviewers(refund.businessId);
    await notifyUsers(reviewers.map((reviewer) => reviewer.id), {
      type: "refund.approval_required",
      eventKey: `refund.approval_required.review:${refund.id}`,
      referenceType: "refund_review",
      referenceId: refund.id,
      content: { title: "Refund needs platform approval", message: `Refund ${refund.refundReference} is waiting for a platform reviewer.` },
    });
  }
  return notifyUsers(await membersWith(refund.businessId, "refund:approve", [refund.initiatedByUserId]), {
    type: "refund.approval_required",
    eventKey: `refund.approval_required:${refund.id}`,
    businessId: refund.businessId,
    referenceType: "refund",
    referenceId: refund.id,
    content: { title: `Refund ${refund.refundReference} needs approval`, message: "A colleague requested a refund. Someone other than the requester must approve it." },
  });
}

async function refundRecipients(refund: { businessId: string; initiatedByUserId: string | null }) {
  const approvers = await membersWith(refund.businessId, "refund:approve");
  const viewers = await membersWith(refund.businessId, "payment:view");
  return [...new Set([...(refund.initiatedByUserId && viewers.includes(refund.initiatedByUserId) ? [refund.initiatedByUserId] : []), ...approvers])];
}

async function refundApproved(refundId: string): Promise<NotifyResult | null> {
  const refund = await prisma.refund.findUnique({ where: { id: refundId }, select: { id: true, businessId: true, status: true, refundReference: true, initiatedByUserId: true } });
  if (!refund || !["APPROVED", "PROCESSING", "COMPLETED"].includes(refund.status)) return refuse("refund.approved", "refund is not approved", { refundId });
  return notifyUsers(await refundRecipients(refund), {
    type: "refund.approved",
    eventKey: `refund.approved:${refund.id}`,
    businessId: refund.businessId,
    referenceType: "refund",
    referenceId: refund.id,
    content: { title: `Refund ${refund.refundReference} approved`, message: "The refund is approved. Sign it with the business wallet to send it." },
  });
}

async function refundFailed(refundId: string): Promise<NotifyResult | null> {
  const refund = await prisma.refund.findUnique({ where: { id: refundId }, select: { id: true, businessId: true, status: true, refundReference: true, initiatedByUserId: true } });
  if (!refund || refund.status !== "FAILED") return refuse("refund.failed", "refund has not failed", { refundId });
  return notifyUsers(await refundRecipients(refund), {
    type: "refund.failed",
    eventKey: `refund.failed:${refund.id}`,
    businessId: refund.businessId,
    referenceType: "refund",
    referenceId: refund.id,
    content: { title: `Refund ${refund.refundReference} failed`, message: "The reported transaction did not pay the refund. The amount is refundable again." },
  });
}

async function refundCompleted(refundId: string): Promise<NotifyResult | null> {
  const refund = await prisma.refund.findUnique({
    where: { id: refundId },
    select: { id: true, businessId: true, status: true, refundReference: true, initiatedByUserId: true, verifiedAt: true, simulated: true },
  });
  if (!refund || refund.status !== "COMPLETED" || !refund.verifiedAt) return refuse("refund.completed", "refund is not verified", { refundId });
  return notifyUsers(await refundRecipients(refund), {
    type: "refund.completed",
    eventKey: `refund.completed:${refund.id}`,
    businessId: refund.businessId,
    referenceType: "refund",
    referenceId: refund.id,
    content: {
      title: `Refund ${refund.refundReference} verified`,
      message: refund.simulated ? "SIMULATED: the mock refund provider accepted the simulated transaction." : "The refund transaction was verified on chain.",
    },
  });
}

/** Awaitable handlers, for the scheduler and tests. Business code should use notificationEvents. */
export const notificationHandlers = {
  invoiceIssued,
  invoiceCancelled,
  invoiceDueSoon,
  invoiceOverdue,
  paymentVerified,
  paymentVerificationFailed,
  paymentIntentExpired,
  paymentIntentExpiring,
  settlementRequested,
  settlementProcessing,
  settlementCompleted,
  settlementFailed,
  discrepancyDetected: (input: DiscrepancyEvent) => discrepancy("detected", input),
  discrepancyResolved: (input: DiscrepancyEvent) => discrepancy("resolved", input),
  walletConnected,
  walletVerified,
  newSignIn,
  ownershipTransferred,
  memberRoleChanged,
  memberRemoved,
  passwordChanged,
  riskCriticalAlert,
  riskCaseEscalated,
  riskCaseReassignmentRequired,
  riskReviewOverdue,
  riskCaseResolved,
  disputeOpened,
  disputeInformationRequested,
  disputeResolved,
  refundApprovalRequired,
  refundApproved,
  refundFailed,
  refundCompleted,
};

type Handlers = typeof notificationHandlers;

/** Fire-and-forget emitters. Call after the business transaction commits. */
export const notificationEvents = Object.fromEntries(
  Object.entries(notificationHandlers).map(([name, handler]) => [
    name,
    (...args: unknown[]) => dispatch(name, () => (handler as (...inner: unknown[]) => Promise<unknown>)(...args)),
  ]),
) as { [K in keyof Handlers]: (...args: Parameters<Handlers[K]>) => void };
