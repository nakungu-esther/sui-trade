import { isNotificationType, notificationCategory, type NotificationType } from "@suitrade/shared";
import type { NotificationItem, NotificationPreferences } from "@suitrade/types";

export const referenceTypes = ["invoice", "payment", "payment_intent", "settlement", "reconciliation_discrepancy", "wallet", "business", "session", "risk_alert", "risk_case", "dispute", "dispute_review", "refund", "refund_review"] as const;
export type ReferenceType = (typeof referenceTypes)[number];

type Row = {
  id: string;
  type: string;
  title: string;
  message: string;
  businessId: string | null;
  referenceType: string | null;
  referenceId: string | null;
  readAt: Date | null;
  createdAt: Date;
  business?: { businessName: string } | null;
};

/** Path inside the web app for the related record. Ids come from our own rows, never from user input. */
export function notificationLink(row: Pick<Row, "type" | "referenceType" | "referenceId" | "businessId">): string | null {
  // A removed member can no longer open the business, so there is nothing to link to.
  if (row.type === "security.member_removed") return null;
  if (row.type === "security.password_changed") return "/settings/security";
  const id = row.referenceId;
  switch (row.referenceType) {
    case "invoice":
      return id ? `/invoices/${id}` : null;
    case "payment":
    case "payment_intent":
      return id ? `/payments?ref=${encodeURIComponent(id)}` : "/payments";
    case "settlement":
      return id ? `/settlements?ref=${encodeURIComponent(id)}` : "/settlements";
    case "reconciliation_discrepancy":
      return "/reports";
    case "wallet":
      return row.businessId ? `/businesses/${row.businessId}/wallets` : null;
    case "business":
      return id ? `/businesses/${id}` : null;
    case "session":
      return "/settings";
    case "risk_alert":
      return id ? `/risk/alerts/${id}` : "/risk";
    case "risk_case":
      return id ? `/risk/cases/${id}` : "/risk";
    case "dispute":
      return id ? `/disputes/${id}` : "/disputes";
    case "dispute_review":
      return id ? `/risk/disputes/${id}` : "/risk/disputes";
    case "refund":
      return id ? `/refunds/${id}` : "/refunds";
    case "refund_review":
      return id ? `/risk/refunds/${id}` : "/risk/refunds";
    default:
      return null;
  }
}

export function toNotificationItem(row: Row): NotificationItem {
  const type: NotificationType = isNotificationType(row.type) ? row.type : "account.created";
  return {
    id: row.id,
    type,
    category: notificationCategory(type),
    title: row.title,
    message: row.message,
    businessId: row.businessId,
    businessName: row.business?.businessName ?? null,
    referenceType: row.referenceType,
    referenceId: row.referenceId,
    link: notificationLink(row),
    read: row.readAt !== null,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export const defaultPreferences: Omit<NotificationPreferences, "updatedAt"> = {
  emailEnabled: true,
  inAppEnabled: true,
  paymentAlerts: true,
  invoiceAlerts: true,
  settlementAlerts: true,
  reconciliationAlerts: true,
  securityAlerts: true,
  timezone: "UTC",
};

export function toPreferences(
  row: (Omit<NotificationPreferences, "updatedAt"> & { updatedAt: Date }) | null,
): NotificationPreferences {
  if (!row) return { ...defaultPreferences, updatedAt: null };
  return {
    emailEnabled: row.emailEnabled,
    inAppEnabled: row.inAppEnabled,
    paymentAlerts: row.paymentAlerts,
    invoiceAlerts: row.invoiceAlerts,
    settlementAlerts: row.settlementAlerts,
    reconciliationAlerts: row.reconciliationAlerts,
    securityAlerts: row.securityAlerts,
    timezone: row.timezone,
    updatedAt: row.updatedAt.toISOString(),
  };
}
