/**
 * Notification catalog shared by the API and the web app.
 * A type belongs to one category. A category maps to one preference toggle.
 * Only types listed in emailNotificationTypes are ever sent by email.
 */

export const notificationCategories = [
  "invoice",
  "payment",
  "settlement",
  "reconciliation",
  "security",
  "risk",
  "dispute",
  "refund",
  "account",
] as const;
export type NotificationCategory = (typeof notificationCategories)[number];

export const notificationTypes = [
  "invoice.issued",
  "invoice.due_soon",
  "invoice.overdue",
  "invoice.cancelled",
  "payment.received",
  "payment.partially_received",
  "payment.verification_failed",
  "payment.intent_expiring",
  "payment.intent_expired",
  "settlement.requested",
  "settlement.processing",
  "settlement.completed",
  "settlement.failed",
  "reconciliation.discrepancy_detected",
  "reconciliation.discrepancy_resolved",
  "security.wallet_connected",
  "security.wallet_verified",
  "security.new_sign_in",
  "security.ownership_transferred",
  "security.role_changed",
  "security.member_removed",
  "security.password_changed",
  "risk.critical_alert",
  "risk.case_escalated",
  "risk.case_reassignment_required",
  "risk.review_overdue",
  "risk.case_resolved",
  "dispute.opened",
  "dispute.information_requested",
  "dispute.resolved",
  "refund.approval_required",
  "refund.approved",
  "refund.failed",
  "refund.completed",
  "account.created",
] as const;
export type NotificationType = (typeof notificationTypes)[number];

export const notificationTypeLabels: Record<NotificationType, string> = {
  "invoice.issued": "Invoice issued",
  "invoice.due_soon": "Invoice due soon",
  "invoice.overdue": "Invoice overdue",
  "invoice.cancelled": "Invoice cancelled",
  "payment.received": "Payment received",
  "payment.partially_received": "Partial payment received",
  "payment.verification_failed": "Payment verification failed",
  "payment.intent_expiring": "Payment request expiring",
  "payment.intent_expired": "Payment request expired",
  "settlement.requested": "Settlement requested",
  "settlement.processing": "Settlement processing",
  "settlement.completed": "Settlement completed",
  "settlement.failed": "Settlement failed",
  "reconciliation.discrepancy_detected": "Discrepancy detected",
  "reconciliation.discrepancy_resolved": "Discrepancy resolved",
  "security.wallet_connected": "Wallet connected",
  "security.wallet_verified": "Wallet verified",
  "security.new_sign_in": "New sign-in",
  "security.ownership_transferred": "Ownership transferred",
  "security.role_changed": "Role changed",
  "security.member_removed": "Removed from business",
  "security.password_changed": "Password changed",
  "risk.critical_alert": "Critical risk alert",
  "risk.case_escalated": "Risk case escalated",
  "risk.case_reassignment_required": "Risk case needs reassignment",
  "risk.review_overdue": "Risk review overdue",
  "risk.case_resolved": "Risk case resolved",
  "dispute.opened": "Dispute opened",
  "dispute.information_requested": "Information requested",
  "dispute.resolved": "Dispute decided",
  "refund.approval_required": "Refund needs approval",
  "refund.approved": "Refund approved",
  "refund.failed": "Refund failed",
  "refund.completed": "Refund verified",
  "account.created": "Account created",
};

export const notificationCategoryLabels: Record<NotificationCategory, string> = {
  invoice: "Invoices",
  payment: "Payments",
  settlement: "Settlements",
  reconciliation: "Reconciliation",
  security: "Security",
  risk: "Risk review",
  dispute: "Disputes",
  refund: "Refunds",
  account: "Account",
};

/** Types that may be emailed. Everything else is in-app only. */
export const emailNotificationTypes: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "invoice.issued",
  "invoice.due_soon",
  "invoice.overdue",
  "payment.received",
  "payment.partially_received",
  "settlement.completed",
  "settlement.failed",
  "security.wallet_connected",
  "security.wallet_verified",
  "security.new_sign_in",
  "security.ownership_transferred",
  "security.role_changed",
  "security.member_removed",
  "security.password_changed",
]);

export function notificationCategory(type: NotificationType): NotificationCategory {
  return type.slice(0, type.indexOf(".")) as NotificationCategory;
}

export function isNotificationType(value: string): value is NotificationType {
  return (notificationTypes as readonly string[]).includes(value);
}

export function typesInCategory(category: NotificationCategory): NotificationType[] {
  return notificationTypes.filter((type) => notificationCategory(type) === category);
}

/** Preference toggle that controls a category. Account notices cannot be switched off. */
export const categoryPreferenceKey = {
  invoice: "invoiceAlerts",
  payment: "paymentAlerts",
  settlement: "settlementAlerts",
  reconciliation: "reconciliationAlerts",
  security: "securityAlerts",
  // Reviewer duty notices cannot be switched off. They go only to risk reviewers and administrators.
  risk: null,
  // Disputes and refunds follow the payment alerts toggle.
  dispute: "paymentAlerts",
  refund: "paymentAlerts",
  account: null,
} as const satisfies Record<NotificationCategory, string | null>;
