import type { InvoiceStatus } from "@suitrade/shared";
import { Badge } from "@/components/ui/badge";

const labels: Record<InvoiceStatus, string> = {
  DRAFT: "Draft",
  ISSUED: "Issued",
  EXPIRED: "Expired",
  CANCELLED: "Cancelled",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
};

const tones: Record<InvoiceStatus, "neutral" | "success" | "warning" | "danger"> = {
  DRAFT: "neutral",
  ISSUED: "success",
  EXPIRED: "warning",
  CANCELLED: "danger",
  PARTIALLY_PAID: "warning",
  PAID: "success",
};

export function invoiceStatusLabel(status: InvoiceStatus): string {
  return labels[status];
}

export function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  return <Badge tone={tones[status]}>{labels[status]}</Badge>;
}

/** Shows a YYYY-MM-DD calendar date without shifting it through the browser's time zone. */
export function formatInvoiceDate(value: string): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}
