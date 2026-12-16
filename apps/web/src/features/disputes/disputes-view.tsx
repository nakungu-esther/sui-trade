"use client";

import { disputeStatuses, disputeTypes } from "@suitrade/shared";
import type { DisputeDetail, DisputeRecord, RefundablePayment } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import {
  BalanceCard,
  DisputeStatusBadge,
  DisputeTimeline,
  EvidenceList,
  RefundStatusBadge,
  amountText,
  disputeTypeLabel,
  errorText,
  formatDate,
  selectClass,
  textareaClass,
} from "./shared";

export function usePayments() {
  return useQuery({ queryKey: ["refundable-payments"], queryFn: () => api<{ payments: RefundablePayment[] }>("/api/refunds/payments") });
}

export function DisputesView({ initialPaymentId }: { initialPaymentId?: string }) {
  const [status, setStatus] = useState("");
  const disputes = useQuery({
    queryKey: ["disputes", status],
    queryFn: () => api<{ disputes: DisputeRecord[] }>(`/api/disputes${status ? `?status=${status}` : ""}`),
  });
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Disputes</p>
        <h1 className="mt-2 font-serif text-4xl">Payment disputes</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Raise a problem with a payment verified on chain. The SuiTrade review team looks at it and records a decision. A decision never
          moves funds by itself; refunds are requested separately.
        </p>
      </div>
      <OpenDisputeForm initialPaymentId={initialPaymentId} />
      <div className="flex items-end gap-3">
        <div className="w-60 space-y-1">
          <Label htmlFor="dispute-status">Status</Label>
          <select id="dispute-status" className={selectClass} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option>
            {disputeStatuses.map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ").toLowerCase()}
              </option>
            ))}
          </select>
        </div>
      </div>
      {disputes.isLoading ? <PageSkeleton /> : null}
      {disputes.isError ? <PageError message={errorText(disputes.error, "Disputes could not be loaded")} /> : null}
      {disputes.data?.disputes.length === 0 ? <p className="text-sm text-muted-foreground">No disputes yet.</p> : null}
      <div className="grid gap-3">
        {disputes.data?.disputes.map((dispute) => (
          <Link key={dispute.id} href={`/disputes/${dispute.id}`}>
            <Card className="flex flex-wrap items-center gap-3 p-4 hover:bg-muted">
              <DisputeStatusBadge status={dispute.status} />
              <span className="font-medium">{dispute.disputeReference}</span>
              <span className="text-sm text-muted-foreground">
                {disputeTypeLabel(dispute.disputeType)} · {dispute.businessName} · payment {dispute.paymentReference} · opened {formatDate(dispute.openedAt)}
              </span>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}

function OpenDisputeForm({ initialPaymentId }: { initialPaymentId?: string }) {
  const router = useRouter();
  const payments = usePayments();
  const [paymentId, setPaymentId] = useState(initialPaymentId ?? "");
  const [disputeType, setDisputeType] = useState<string>("OTHER");
  const [description, setDescription] = useState("");
  const open = useMutation({
    mutationFn: () => api<{ dispute: DisputeDetail }>("/api/disputes", { method: "POST", body: JSON.stringify({ paymentId, disputeType, description }) }),
    onSuccess: (data) => {
      toast.success("Dispute opened");
      router.push(`/disputes/${data.dispute.id}`);
    },
    onError: (error) => toast.error(errorText(error, "The dispute could not be opened")),
  });
  return (
    <Card className="space-y-3 p-5">
      <h2 className="font-medium">Open a dispute</h2>
      {payments.data?.payments.length === 0 ? <p className="text-sm text-muted-foreground">No verified payments yet.</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="dispute-payment">Payment</Label>
          <select id="dispute-payment" className={selectClass} value={paymentId} onChange={(event) => setPaymentId(event.target.value)}>
            <option value="">Choose a verified payment</option>
            {payments.data?.payments.map((payment) => (
              <option key={payment.id} value={payment.id}>
                {payment.reference} · {amountText(payment.balance.original)} · {payment.businessName}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="dispute-type">Problem</Label>
          <select id="dispute-type" className={selectClass} value={disputeType} onChange={(event) => setDisputeType(event.target.value)}>
            {disputeTypes.map((value) => (
              <option key={value} value={value}>
                {disputeTypeLabel(value)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="dispute-description">What happened?</Label>
        <textarea id="dispute-description" className={textareaClass} value={description} maxLength={4000} onChange={(event) => setDescription(event.target.value)} />
      </div>
      <Button disabled={!paymentId || description.trim().length < 10 || open.isPending} onClick={() => open.mutate()}>
        Open dispute
      </Button>
    </Card>
  );
}

export function EvidenceUpload({ endpoint, onUploaded }: { endpoint: string; onUploaded: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Choose a file");
      return api(`${endpoint}?fileName=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": file.type }, body: file });
    },
    onSuccess: async () => {
      toast.success("Evidence uploaded");
      setFile(null);
      await onUploaded();
    },
    onError: (error) => toast.error(errorText(error, "The file could not be uploaded")),
  });
  return (
    <div className="flex flex-wrap items-center gap-3">
      <input
        aria-label="Evidence file (PDF, JPEG or PNG, up to 5 MB)"
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        className="text-sm"
      />
      <Button variant="outline" disabled={!file || upload.isPending} onClick={() => upload.mutate()}>
        Upload evidence
      </Button>
    </div>
  );
}

export function DisputeDetailView({ disputeId }: { disputeId: string }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const dispute = useQuery({ queryKey: ["dispute", disputeId], queryFn: () => api<{ dispute: DisputeDetail }>(`/api/disputes/${disputeId}`) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["dispute", disputeId] });
  const respond = useMutation({
    mutationFn: () => api(`/api/disputes/${disputeId}/respond`, { method: "POST", body: JSON.stringify({ message }) }),
    onSuccess: async () => {
      setMessage("");
      toast.success("Reply sent");
      await refresh();
    },
    onError: (error) => toast.error(errorText(error, "The reply could not be sent")),
  });
  if (dispute.isLoading) return <PageSkeleton />;
  if (dispute.isError || !dispute.data) return <PageError message={errorText(dispute.error, "The dispute could not be loaded")} />;
  const d = dispute.data.dispute;
  const active = ["OPEN", "UNDER_REVIEW", "AWAITING_INFORMATION", "ESCALATED"].includes(d.status);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <Link href="/disputes" className="text-sm text-primary underline">
          All disputes
        </Link>
        <h1 className="mt-2 font-serif text-4xl">{d.disputeReference}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <DisputeStatusBadge status={d.status} /> {disputeTypeLabel(d.disputeType)} · opened {formatDate(d.openedAt)} by {d.openedByName ?? "a former member"}
        </div>
      </div>
      {d.status === "AWAITING_INFORMATION" ? (
        <p className="rounded-md border border-warning bg-[#f8efd8] p-3 text-sm">The review team asked for more information. Reply below.</p>
      ) : null}
      <Card className="space-y-2 p-5">
        <h2 className="font-medium">Description</h2>
        <p className="whitespace-pre-wrap text-sm">{d.description}</p>
        {d.resolution ? (
          <div className="mt-3 rounded-md border border-border p-3 text-sm">
            <p className="font-medium">Decision: {d.resolution.replaceAll("_", " ").toLowerCase()}</p>
            <p className="mt-1 whitespace-pre-wrap">{d.resolutionNotes}</p>
          </div>
        ) : null}
      </Card>
      <BalanceCard payment={d.payment} />
      <Card className="space-y-3 p-5">
        <h2 className="font-medium">Evidence</h2>
        <EvidenceList evidence={d.evidence} basePath={`/api/disputes/${d.id}/evidence`} />
        {active ? <EvidenceUpload endpoint={`/api/disputes/${d.id}/evidence`} onUploaded={refresh} /> : null}
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-medium">Progress</h2>
        <DisputeTimeline events={d.events} />
        {active ? (
          <div className="space-y-2">
            <Label htmlFor="dispute-reply">Reply to the review team</Label>
            <textarea id="dispute-reply" className={textareaClass} value={message} maxLength={4000} onChange={(event) => setMessage(event.target.value)} />
            <Button disabled={message.trim().length < 2 || respond.isPending} onClick={() => respond.mutate()}>
              Send reply
            </Button>
          </div>
        ) : null}
      </Card>
      <Card className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-medium">Refunds for this dispute</h2>
          {!d.payment.refundBlockedReason && d.status !== "REJECTED" && d.status !== "CLOSED" ? (
            <Link className="text-sm text-primary underline" href={`/refunds?paymentId=${d.paymentId}&disputeId=${d.id}`}>
              Request a refund
            </Link>
          ) : null}
        </div>
        {d.refunds.length === 0 ? <p className="text-sm text-muted-foreground">No refunds linked.</p> : null}
        {d.refunds.map((refund) => (
          <Link key={refund.id} href={`/refunds/${refund.id}`} className="flex flex-wrap items-center gap-2 text-sm">
            <RefundStatusBadge status={refund.status} /> {refund.refundReference} · {amountText(refund.requested)}
          </Link>
        ))}
      </Card>
    </div>
  );
}
