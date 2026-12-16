"use client";

import { disputeStatusLabels, disputeTypeLabels, refundStatusLabels, type DisputeStatus, type DisputeType, type RefundStatus } from "@suitrade/shared";
import type { AssetAmount, DisputeEvidenceRecord, DisputeEventRecord, RefundablePayment, RefundHistoryEntry } from "@suitrade/types";
import { ApiError } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

export const textareaClass = "min-h-24 w-full rounded-md border border-border bg-card p-3 text-sm";
export const selectClass = "h-10 w-full rounded-md border border-border bg-card px-3 text-sm";

export function errorText(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  if (Array.isArray(error.details)) {
    const first = (error.details as Array<{ message?: string }>)[0]?.message;
    if (first) return `${error.message}: ${first}`;
  }
  return error.message;
}

export function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

/** Exact decimal from the API, trailing zeros trimmed for reading. Never converted to a number. */
export function amountText(value: AssetAmount): string {
  const trimmed = value.amount.includes(".") ? value.amount.replace(/0+$/, "").replace(/\.$/, "") : value.amount;
  return `${trimmed} ${value.currency ?? assetName(value.assetType)}`;
}

export function assetName(assetType: string): string {
  return assetType.split("::").pop() ?? assetType;
}

export function shortAddress(address: string): string {
  return address.length > 14 ? `${address.slice(0, 8)}…${address.slice(-6)}` : address;
}

export function DisputeStatusBadge({ status }: { status: string }) {
  const tone = status === "RESOLVED" ? "success" : status === "REJECTED" || status === "CLOSED" ? "neutral" : status === "ESCALATED" ? "danger" : "warning";
  return <Badge tone={tone}>{disputeStatusLabels[status as DisputeStatus] ?? status}</Badge>;
}

export function RefundStatusBadge({ status }: { status: string }) {
  const tone = status === "COMPLETED" ? "success" : ["FAILED", "REJECTED"].includes(status) ? "danger" : status === "CANCELLED" ? "neutral" : "warning";
  return <Badge tone={tone}>{refundStatusLabels[status as RefundStatus] ?? status}</Badge>;
}

export function disputeTypeLabel(type: string): string {
  return disputeTypeLabels[type as DisputeType] ?? type;
}

export function SimulatedBadge({ simulated }: { simulated: boolean }) {
  return simulated ? <Badge tone="warning">SIMULATED</Badge> : null;
}

/** Original, refunded, held and remaining amounts for one payment. */
export function BalanceCard({ payment, requested }: { payment: RefundablePayment; requested?: AssetAmount }) {
  const rows: Array<[string, AssetAmount]> = [
    ["Original payment", payment.balance.original],
    ["Already refunded (verified)", payment.balance.refunded],
    ["Held by refunds in progress", payment.balance.reserved],
    ["Remaining refundable", payment.balance.remaining],
  ];
  if (requested) rows.push(["This refund", requested]);
  return (
    <Card className="p-5">
      <h2 className="font-medium">Payment {payment.reference}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {payment.businessName} · invoice {payment.invoiceNumber} · {payment.network}
      </p>
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3 border-b border-border pb-1">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono">{amountText(value)}</dd>
          </div>
        ))}
      </dl>
      {payment.settlement ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Fiat settlement: {payment.settlement.status.toLowerCase()}.
          {payment.settlement.payoutCompleted
            ? " A completed payout is not reversed by a blockchain refund; recovering it needs a separate process with the payout provider."
            : null}
          {payment.settlement.needsRecoveryReview ? " The payout and refunds together exceed the payment, so the platform team reviews it." : null}
        </p>
      ) : null}
      {payment.refundBlockedReason ? <p className="mt-3 text-sm text-warning">{payment.refundBlockedReason}</p> : null}
    </Card>
  );
}

export function DisputeTimeline({ events }: { events: DisputeEventRecord[] }) {
  return (
    <ol className="space-y-3">
      {events.map((event) => (
        <li key={event.id} className={event.visibility === "INTERNAL" ? "rounded-md border border-dashed border-warning p-3" : "rounded-md border border-border p-3"}>
          <p className="text-sm">
            <span className="font-medium">{event.kind.replaceAll("_", " ").toLowerCase()}</span>
            {event.toStatus ? <span className="text-muted-foreground"> → {event.toStatus.replaceAll("_", " ").toLowerCase()}</span> : null}
            {event.visibility === "INTERNAL" ? <Badge tone="warning" className="ml-2">Internal</Badge> : null}
          </p>
          {event.message ? <p className="mt-1 whitespace-pre-wrap text-sm">{event.message}</p> : null}
          <p className="mt-1 text-xs text-muted-foreground">
            {event.actorName ?? "System"} · {formatDate(event.createdAt)}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function EvidenceList({ evidence, basePath }: { evidence: DisputeEvidenceRecord[]; basePath: string }) {
  if (evidence.length === 0) return <p className="text-sm text-muted-foreground">No evidence uploaded yet.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {evidence.map((item) => (
        <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
          <span>
            {item.fileName} <span className="text-muted-foreground">({Math.ceil(item.sizeBytes / 1024)} KB · {item.uploadedByName ?? "Unknown"} · {formatDate(item.uploadedAt)})</span>
          </span>
          <a className="text-primary underline" href={`${basePath}/${item.id}`} download>
            Download
          </a>
        </li>
      ))}
    </ul>
  );
}

export function RefundHistory({ history }: { history: RefundHistoryEntry[] }) {
  return (
    <ol className="space-y-2 text-sm">
      {history.map((entry) => (
        <li key={entry.id} className="rounded-md border border-border p-3">
          <span className="font-medium">{entry.toStatus.replaceAll("_", " ").toLowerCase()}</span>
          {entry.reason ? <span className="text-muted-foreground"> · {entry.reason}</span> : null}
          <p className="text-xs text-muted-foreground">
            {entry.actorName ?? "System"} · {formatDate(entry.createdAt)}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function Notice() {
  return (
    <p className="text-sm text-muted-foreground">
      Testnet only. A refund is a new transaction from your business wallet to the payer; it does not reverse the original payment or any
      fiat payout. SuiTrade never holds your keys and marks a refund complete only after checking the transaction itself.
    </p>
  );
}
