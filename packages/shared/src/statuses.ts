export const invoiceStatuses = [
  "DRAFT",
  "ISSUED",
  "PARTIALLY_PAID",
  "PAID",
  "EXPIRED",
  "CANCELLED",
] as const;
export type InvoiceStatus = (typeof invoiceStatuses)[number];

export const paymentStatuses = [
  "CREATED",
  "PENDING",
  "CONFIRMING",
  "CONFIRMED",
  "FAILED",
  "EXPIRED",
] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];

export const settlementStatuses = [
  "NOT_REQUESTED",
  "QUOTE_PENDING",
  "QUOTED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export type SettlementStatus = (typeof settlementStatuses)[number];

export const pendingPaymentStatuses = ["CREATED", "PENDING", "CONFIRMING"] as const;

export const userAccountStatuses = ["ACTIVE", "SUSPENDED", "DEACTIVATED"] as const;
export type UserAccountStatus = (typeof userAccountStatuses)[number];

export const businessVerificationStatuses = [
  "NOT_STARTED",
  "IN_PROGRESS",
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
  "REJECTED",
  "REQUIRES_MORE_INFORMATION",
] as const;
export type BusinessVerificationStatus = (typeof businessVerificationStatuses)[number];
