"use client";

import { refundStatuses } from "@suitrade/shared";
import type { RefundDetail, RefundRecord, RefundSigningInstruction } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { usePayments } from "./disputes-view";
import {
  BalanceCard,
  Notice,
  RefundHistory,
  RefundStatusBadge,
  SimulatedBadge,
  amountText,
  errorText,
  formatDate,
  selectClass,
  shortAddress,
  textareaClass,
} from "./shared";

export function RefundsView({ initialPaymentId, disputeId }: { initialPaymentId?: string; disputeId?: string }) {
  const [status, setStatus] = useState("");
  const refunds = useQuery({
    queryKey: ["refunds", status],
    queryFn: () => api<{ refunds: RefundRecord[] }>(`/api/refunds${status ? `?status=${status}` : ""}`),
  });
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Refunds</p>
        <h1 className="mt-2 font-serif text-4xl">Refunds</h1>
        <div className="mt-2">
          <Notice />
        </div>
      </div>
      <RequestRefundForm initialPaymentId={initialPaymentId} disputeId={disputeId} />
      <div className="w-60 space-y-1">
        <Label htmlFor="refund-status">Status</Label>
        <select id="refund-status" className={selectClass} value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">All statuses</option>
          {refundStatuses.map((value) => (
            <option key={value} value={value}>
              {value.replaceAll("_", " ").toLowerCase()}
            </option>
          ))}
        </select>
      </div>
      {refunds.isLoading ? <PageSkeleton /> : null}
      {refunds.isError ? <PageError message={errorText(refunds.error, "Refunds could not be loaded")} /> : null}
      {refunds.data?.refunds.length === 0 ? <p className="text-sm text-muted-foreground">No refunds yet.</p> : null}
      <div className="grid gap-3">
        {refunds.data?.refunds.map((refund) => (
          <Link key={refund.id} href={`/refunds/${refund.id}`}>
            <Card className="flex flex-wrap items-center gap-3 p-4 hover:bg-muted">
              <RefundStatusBadge status={refund.status} />
              <SimulatedBadge simulated={refund.simulated} />
              <span className="font-medium">{refund.refundReference}</span>
              <span className="font-mono text-sm">{amountText(refund.requested)}</span>
              <span className="text-sm text-muted-foreground">
                {refund.businessName} · payment {refund.paymentReference} · {formatDate(refund.createdAt)}
              </span>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}

function RequestRefundForm({ initialPaymentId, disputeId }: { initialPaymentId?: string; disputeId?: string }) {
  const router = useRouter();
  const payments = usePayments();
  const [paymentId, setPaymentId] = useState(initialPaymentId ?? "");
  const [refundType, setRefundType] = useState<"FULL" | "PARTIAL">("PARTIAL");
  const [amount, setAmount] = useState("");
  const [destination, setDestination] = useState("");
  const [reason, setReason] = useState("");
  const payment = payments.data?.payments.find((item) => item.id === paymentId);
  const request = useMutation({
    mutationFn: () =>
      api<{ refund: RefundDetail }>("/api/refunds", {
        method: "POST",
        headers: { "idempotency-key": `refund-${crypto.randomUUID()}` },
        body: JSON.stringify({
          paymentId,
          refundType,
          reason,
          ...(refundType === "PARTIAL" ? { amount } : {}),
          ...(destination.trim() ? { destinationAddress: destination.trim() } : {}),
          ...(disputeId ? { disputeId } : {}),
        }),
      }),
    onSuccess: (data) => {
      toast.success("Refund requested. Another approver must approve it.");
      router.push(`/refunds/${data.refund.id}`);
    },
    onError: (error) => toast.error(errorText(error, "The refund could not be requested")),
  });
  return (
    <Card className="space-y-3 p-5">
      <h2 className="font-medium">Request a refund</h2>
      {disputeId ? <p className="text-sm text-muted-foreground">Linked to a dispute.</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="refund-payment">Payment</Label>
          <select id="refund-payment" className={selectClass} value={paymentId} onChange={(event) => setPaymentId(event.target.value)}>
            <option value="">Choose a verified payment</option>
            {payments.data?.payments.map((item) => (
              <option key={item.id} value={item.id}>
                {item.reference} · {amountText(item.balance.remaining)} left · {item.businessName}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="refund-type">Refund type</Label>
          <select id="refund-type" className={selectClass} value={refundType} onChange={(event) => setRefundType(event.target.value as "FULL" | "PARTIAL")}>
            <option value="PARTIAL">Partial</option>
            <option value="FULL">Full payment amount</option>
          </select>
        </div>
        {refundType === "PARTIAL" ? (
          <div className="space-y-1">
            <Label htmlFor="refund-amount">Amount{payment ? ` (${amountText(payment.balance.remaining)} refundable)` : ""}</Label>
            <Input id="refund-amount" inputMode="decimal" placeholder="1.5" value={amount} onChange={(event) => setAmount(event.target.value.trim())} />
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="refund-destination">Destination (optional)</Label>
          <Input id="refund-destination" placeholder="Defaults to the payer's address" value={destination} onChange={(event) => setDestination(event.target.value)} />
        </div>
      </div>
      {payment ? <BalanceCard payment={payment} /> : null}
      <p className="text-xs text-muted-foreground">
        Any destination other than the original payer, larger amounts and payments already paid out need a platform reviewer&apos;s approval too.
      </p>
      <div className="space-y-1">
        <Label htmlFor="refund-reason">Reason</Label>
        <textarea id="refund-reason" className={textareaClass} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
      </div>
      <Button
        disabled={!paymentId || reason.trim().length < 10 || (refundType === "PARTIAL" && !amount) || Boolean(payment?.refundBlockedReason) || request.isPending}
        onClick={() => request.mutate()}
      >
        Request refund
      </Button>
    </Card>
  );
}

export function RefundDetailView({ refundId }: { refundId: string }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [digest, setDigest] = useState("");
  const [instruction, setInstruction] = useState<RefundSigningInstruction | null>(null);
  const refund = useQuery({ queryKey: ["refund", refundId], queryFn: () => api<{ refund: RefundDetail }>(`/api/refunds/${refundId}`) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["refund", refundId] });
  const act = useMutation({
    mutationFn: ({ path, body, headers }: { path: string; body?: unknown; headers?: Record<string, string> }) =>
      api<{ refund?: RefundDetail; instruction?: RefundSigningInstruction }>(`/api/refunds/${refundId}/${path}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) }),
    onSuccess: async (data) => {
      if (data.instruction) setInstruction(data.instruction);
      toast.success("Refund updated");
      setReason("");
      await refresh();
    },
    onError: (error) => toast.error(errorText(error, "The refund could not be updated")),
  });
  if (refund.isLoading) return <PageSkeleton />;
  if (refund.isError || !refund.data) return <PageError message={errorText(refund.error, "The refund could not be loaded")} />;
  const r = refund.data.refund;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <Link href="/refunds" className="text-sm text-primary underline">
          All refunds
        </Link>
        <h1 className="mt-2 font-serif text-4xl">{r.refundReference}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <RefundStatusBadge status={r.status} /> <SimulatedBadge simulated={r.simulated} /> {r.refundType.toLowerCase()} refund · requested{" "}
          {formatDate(r.createdAt)} by {r.initiatedBy?.fullName ?? "a former member"}
        </div>
      </div>
      <Notice />
      <BalanceCard payment={r.payment} requested={r.requested} />
      <Card className="space-y-2 p-5 text-sm">
        <h2 className="font-medium">Details</h2>
        <p>Reason: {r.reason}</p>
        <p>
          From business wallet <span className="font-mono">{shortAddress(r.sourceAddress)}</span> to{" "}
          <span className="font-mono">{shortAddress(r.destinationAddress)}</span>{" "}
          {r.destinationIsOriginalSender ? <Badge tone="neutral">original payer</Badge> : <Badge tone="warning">not the original payer</Badge>}
        </p>
        <p>
          Business approval: {r.approvedBy ? `${r.approvedBy.fullName}, ${formatDate(r.approvedAt)}` : "waiting"} · Platform approval:{" "}
          {r.platformApprovalRequired ? (r.platformApproved ? `recorded ${formatDate(r.platformApprovedAt)}` : "required, waiting") : r.platformApproved ? "recorded" : "not required"}
        </p>
        {r.rejectionReason ? <p className="text-destructive">Rejected: {r.rejectionReason}</p> : null}
        {r.failureReason ? <p className="text-destructive">Failed: {r.failureReason.replaceAll("_", " ").toLowerCase()}. The amount is refundable again.</p> : null}
        {r.blockchainTransactionDigest ? (
          <p>
            Transaction: <span className="font-mono break-all">{r.blockchainTransactionDigest}</span>
            {r.verifiedAt ? ` · verified ${formatDate(r.verifiedAt)}` : " · not verified yet"}
          </p>
        ) : null}
      </Card>

      {r.actions.approve || r.actions.reject || r.actions.cancel ? (
        <Card className="space-y-3 p-5">
          <h2 className="font-medium">Decision</h2>
          <div className="flex flex-wrap gap-2">
            {r.actions.approve ? (
              <Button disabled={act.isPending} onClick={() => act.mutate({ path: "approve" })}>
                Approve refund
              </Button>
            ) : null}
          </div>
          {r.actions.reject || r.actions.cancel ? (
            <div className="space-y-2">
              <Label htmlFor="refund-decision-reason">Reason (required to reject or cancel)</Label>
              <textarea id="refund-decision-reason" className={textareaClass} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
              <div className="flex flex-wrap gap-2">
                {r.actions.reject ? (
                  <Button variant="outline" disabled={reason.trim().length < 10 || act.isPending} onClick={() => act.mutate({ path: "reject", body: { reason } })}>
                    Reject
                  </Button>
                ) : null}
                {r.actions.cancel ? (
                  <Button variant="outline" disabled={reason.trim().length < 10 || act.isPending} onClick={() => act.mutate({ path: "cancel", body: { reason } })}>
                    Cancel refund
                  </Button>
                ) : null}
              </div>
              {r.status === "PROCESSING" ? (
                <p className="text-xs text-warning">If you already signed this refund in your wallet, do not cancel: submit the transaction digest instead.</p>
              ) : null}
            </div>
          ) : null}
        </Card>
      ) : null}

      {r.actions.execute || r.actions.submitTransaction || r.actions.verify ? (
        <Card className="space-y-3 p-5">
          <h2 className="font-medium">Send the refund</h2>
          {r.actions.execute ? (
            <Button
              disabled={act.isPending}
              onClick={() => act.mutate({ path: "execute", headers: { "idempotency-key": `execute-${r.id}` } })}
            >
              {r.status === "APPROVED" ? "Prepare refund for signing" : "Show signing details"}
            </Button>
          ) : null}
          {instruction ? (
            <div className="space-y-1 rounded-md border border-border p-3 text-sm">
              <p className="font-medium">Sign this transfer in the business wallet {instruction.simulated ? <Badge tone="warning">SIMULATED</Badge> : null}</p>
              <p>
                Network: {instruction.network} · Amount: <span className="font-mono">{instruction.amount}</span> ({instruction.amountBase} base units)
              </p>
              <p className="break-all">Coin type: <span className="font-mono">{instruction.coinType}</span></p>
              <p className="break-all">From: <span className="font-mono">{instruction.sender}</span></p>
              <p className="break-all">To: <span className="font-mono">{instruction.recipient}</span></p>
              {instruction.simulatedDigest ? (
                <Button variant="outline" onClick={() => setDigest(instruction.simulatedDigest ?? "")}>
                  Use the simulated wallet digest
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">Send exactly this amount from exactly this wallet. SuiTrade never asks for your keys or seed phrase.</p>
              )}
            </div>
          ) : null}
          {r.actions.submitTransaction ? (
            <div className="space-y-2">
              <Label htmlFor="refund-digest">Transaction digest from your wallet</Label>
              <Input id="refund-digest" value={digest} onChange={(event) => setDigest(event.target.value.trim())} />
              <Button disabled={!digest || act.isPending} onClick={() => act.mutate({ path: "transaction", body: { transactionDigest: digest } })}>
                Submit for verification
              </Button>
            </div>
          ) : null}
          {r.actions.verify ? (
            <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ path: "verify" })}>
              Check the transaction again
            </Button>
          ) : null}
        </Card>
      ) : null}

      <Card className="space-y-3 p-5">
        <h2 className="font-medium">Status history</h2>
        <RefundHistory history={r.history} />
      </Card>
    </div>
  );
}
