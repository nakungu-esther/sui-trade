/**
 * Dispute and refund vocabulary shared by the API and the web app.
 *
 * A refund on Sui is a new outgoing transaction from the merchant's wallet. It never reverses the
 * original payment, and it never reverses a fiat payout. Nothing here moves money by itself.
 */

export const disputeTypes = [
  "PAYMENT_NOT_RECEIVED",
  "DUPLICATE_PAYMENT",
  "INCORRECT_AMOUNT",
  "WRONG_RECIPIENT",
  "SERVICE_NOT_DELIVERED",
  "UNAUTHORIZED_PAYMENT",
  "OTHER",
] as const;
export type DisputeType = (typeof disputeTypes)[number];

export const disputeTypeLabels: Record<DisputeType, string> = {
  PAYMENT_NOT_RECEIVED: "Payment not received",
  DUPLICATE_PAYMENT: "Duplicate payment",
  INCORRECT_AMOUNT: "Incorrect amount",
  WRONG_RECIPIENT: "Wrong recipient",
  SERVICE_NOT_DELIVERED: "Service not delivered",
  UNAUTHORIZED_PAYMENT: "Unauthorized payment",
  OTHER: "Other",
};

export const disputeStatuses = [
  "OPEN",
  "UNDER_REVIEW",
  "AWAITING_INFORMATION",
  "ESCALATED",
  "RESOLVED",
  "REJECTED",
  "CLOSED",
] as const;
export type DisputeStatus = (typeof disputeStatuses)[number];

export const disputeStatusLabels: Record<DisputeStatus, string> = {
  OPEN: "Open",
  UNDER_REVIEW: "Under review",
  AWAITING_INFORMATION: "Awaiting information",
  ESCALATED: "Escalated",
  RESOLVED: "Resolved",
  REJECTED: "Rejected",
  CLOSED: "Closed",
};

/** Statuses in which a dispute is still being worked on. One active dispute per payment and type. */
export const activeDisputeStatuses: readonly DisputeStatus[] = ["OPEN", "UNDER_REVIEW", "AWAITING_INFORMATION", "ESCALATED"];

export const disputeTransitions: Record<DisputeStatus, readonly DisputeStatus[]> = {
  OPEN: ["UNDER_REVIEW", "AWAITING_INFORMATION", "ESCALATED", "RESOLVED", "REJECTED"],
  UNDER_REVIEW: ["AWAITING_INFORMATION", "ESCALATED", "RESOLVED", "REJECTED"],
  AWAITING_INFORMATION: ["UNDER_REVIEW", "ESCALATED", "RESOLVED", "REJECTED"],
  ESCALATED: ["UNDER_REVIEW", "AWAITING_INFORMATION", "RESOLVED", "REJECTED"],
  RESOLVED: ["CLOSED"],
  REJECTED: ["CLOSED"],
  CLOSED: [],
};

export function canTransitionDispute(from: DisputeStatus, to: DisputeStatus): boolean {
  return disputeTransitions[from].includes(to);
}

export const disputePriorities = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type DisputePriority = (typeof disputePriorities)[number];

/** A recorded decision. None of them moves funds: a refund is always a separate, approved request. */
export const disputeResolutions = [
  "REFUND_AUTHORIZED",
  "NO_REFUND",
  "INFORMATION_CORRECTED",
  "REFERRED_EXTERNALLY",
  "OTHER",
] as const;
export type DisputeResolution = (typeof disputeResolutions)[number];

export const disputeResolutionLabels: Record<DisputeResolution, string> = {
  REFUND_AUTHORIZED: "Refund may be requested",
  NO_REFUND: "No refund",
  INFORMATION_CORRECTED: "Information corrected",
  REFERRED_EXTERNALLY: "Referred elsewhere",
  OTHER: "Other",
};

export const disputeEventKinds = [
  "OPENED",
  "STATUS_CHANGED",
  "ASSIGNED",
  "INFORMATION_REQUESTED",
  "MERCHANT_RESPONSE",
  "INTERNAL_NOTE",
  "EVIDENCE_ADDED",
  "RESOLVED",
] as const;
export type DisputeEventKind = (typeof disputeEventKinds)[number];

export const refundTypes = ["FULL", "PARTIAL"] as const;
export type RefundType = (typeof refundTypes)[number];

export const refundStatuses = [
  "REQUESTED",
  "PENDING_APPROVAL",
  "APPROVED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "REJECTED",
  "CANCELLED",
] as const;
export type RefundStatus = (typeof refundStatuses)[number];

export const refundStatusLabels: Record<RefundStatus, string> = {
  REQUESTED: "Requested",
  PENDING_APPROVAL: "Pending approval",
  APPROVED: "Approved",
  PROCESSING: "Processing",
  COMPLETED: "Completed",
  FAILED: "Failed",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

/** Statuses that hold part of the payment's refundable balance until they finish. */
export const reservingRefundStatuses: readonly RefundStatus[] = ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "PROCESSING"];

export const refundTransitions: Record<RefundStatus, readonly RefundStatus[]> = {
  REQUESTED: ["PENDING_APPROVAL", "REJECTED", "CANCELLED"],
  PENDING_APPROVAL: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["PROCESSING", "CANCELLED"],
  PROCESSING: ["COMPLETED", "FAILED", "CANCELLED"],
  COMPLETED: [],
  FAILED: [],
  REJECTED: [],
  CANCELLED: [],
};

export function canTransitionRefund(from: RefundStatus, to: RefundStatus): boolean {
  return refundTransitions[from].includes(to);
}

export type RefundBalance = {
  original: bigint;
  /** Completed refunds only: verified on chain. */
  refunded: bigint;
  /** Refunds still in flight. They hold balance but are not refunded yet. */
  reserved: bigint;
  /** What a new refund request may still ask for. Never negative. */
  remaining: bigint;
};

/**
 * Refundable balance in base units. Completed refunds reduce it; requests still in flight reserve
 * it; failed, rejected and cancelled refunds release it. Integer arithmetic only.
 */
export function refundBalance(original: bigint, refunds: readonly { status: RefundStatus; amount: bigint }[]): RefundBalance {
  let refunded = BigInt(0);
  let reserved = BigInt(0);
  for (const refund of refunds) {
    if (refund.status === "COMPLETED") refunded += refund.amount;
    else if (reservingRefundStatuses.includes(refund.status)) reserved += refund.amount;
  }
  const left = original - refunded - reserved;
  return { original, refunded, reserved, remaining: left > BigInt(0) ? left : BigInt(0) };
}
