"use client";

import { disputePriorities, disputeResolutionLabels, disputeResolutions, disputeStatuses, disputeTypes, refundStatuses, type DisputeResolution } from "@suitrade/shared";
import type { DisputeDetail, DisputeRecord, DisputeReport, RefundDetail, RefundRecord } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { FilterBar, RiskPage, toQuery, useSession, type Filters } from "@/features/risk/common";
import { EvidenceUpload } from "./disputes-view";
import {
  BalanceCard,
  DisputeStatusBadge,
  DisputeTimeline,
  EvidenceList,
  RefundHistory,
  RefundStatusBadge,
  SimulatedBadge,
  amountText,
  disputeTypeLabel,
  errorText,
  formatDate,
  selectClass,
  shortAddress,
  textareaClass,
} from "./shared";

export function DisputeQueueView({ initial }: { initial: Filters }) {
  const [filters, setFilters] = useState<Filters>(initial);
  const query = toQuery(filters);
  const disputes = useQuery({ queryKey: ["admin-disputes", query], queryFn: () => api<{ disputes: DisputeRecord[] }>(`/api/admin/disputes?${query}`) });
  return (
    <RiskPage title="Dispute queue" eyebrow="Disputes">
      <div className="flex flex-wrap gap-2 text-sm">
        <Button variant="outline" onClick={() => setFilters({ ...filters, status: "ESCALATED" })}>
          Escalated cases
        </Button>
        <Button variant="outline" onClick={() => setFilters({ ...filters, status: "OPEN" })}>
          Unassigned (open)
        </Button>
        <Button variant="outline" onClick={() => setFilters({ ...filters, assignedToMe: "true" })}>
          Assigned to me
        </Button>
      </div>
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "status", label: "Status", type: "select", options: disputeStatuses },
          { key: "disputeType", label: "Type", type: "select", options: disputeTypes },
          { key: "priority", label: "Priority", type: "select", options: disputePriorities },
          { key: "assignedToMe", label: "Assigned to me", type: "select", options: ["true"] },
          { key: "reference", label: "Dispute or payment reference", type: "text" },
          { key: "businessId", label: "Business id", type: "text" },
          { key: "from", label: "From", type: "date" },
          { key: "to", label: "To", type: "date" },
        ]}
      />
      {disputes.isLoading ? <PageSkeleton /> : null}
      {disputes.isError ? <PageError message={errorText(disputes.error, "Disputes could not be loaded")} /> : null}
      {disputes.data?.disputes.length === 0 ? <p className="text-sm text-muted-foreground">No disputes match these filters.</p> : null}
      <div className="grid gap-3">
        {disputes.data?.disputes.map((dispute) => (
          <Link key={dispute.id} href={`/risk/disputes/${dispute.id}`}>
            <Card className="flex flex-wrap items-center gap-2 p-4 hover:bg-muted">
              <DisputeStatusBadge status={dispute.status} />
              {dispute.priority !== "NORMAL" ? <Badge tone={dispute.priority === "LOW" ? "neutral" : "danger"}>{dispute.priority}</Badge> : null}
              <span className="font-medium">{dispute.disputeReference}</span>
              <span className="text-sm text-muted-foreground">
                {disputeTypeLabel(dispute.disputeType)} · {dispute.businessName} · {dispute.assignedReviewer?.fullName ?? "Unassigned"} · {formatDate(dispute.openedAt)}
              </span>
            </Card>
          </Link>
        ))}
      </div>
    </RiskPage>
  );
}

type Reviewer = { id: string; fullName: string; platformRole: string };

export function AdminDisputeView({ disputeId }: { disputeId: string }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const [text, setText] = useState("");
  const [resolution, setResolution] = useState<DisputeResolution>("NO_REFUND");
  const [assignee, setAssignee] = useState("");
  const dispute = useQuery({ queryKey: ["admin-dispute", disputeId], queryFn: () => api<{ dispute: DisputeDetail }>(`/api/admin/disputes/${disputeId}`) });
  const businessId = dispute.data?.dispute.businessId;
  const reviewers = useQuery({
    queryKey: ["risk", "reviewers", businessId],
    enabled: Boolean(businessId) && session.data?.user.platformRole === "PLATFORM_ADMIN",
    queryFn: () => api<{ reviewers: Reviewer[] }>(`/api/admin/risk/reviewers?businessId=${businessId}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-dispute", disputeId] });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => api(`/api/admin/disputes/${disputeId}/${path}`, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: async () => {
      toast.success("Dispute updated");
      setText("");
      await refresh();
    },
    onError: (error) => toast.error(errorText(error, "The dispute could not be updated")),
  });
  if (dispute.isLoading) return <RiskPage title="Dispute"><PageSkeleton /></RiskPage>;
  if (dispute.isError || !dispute.data) return <RiskPage title="Dispute"><PageError message={errorText(dispute.error, "The dispute could not be loaded")} /></RiskPage>;
  const d = dispute.data.dispute;
  const me = session.data?.user.id;
  const isAdmin = session.data?.user.platformRole === "PLATFORM_ADMIN";
  const active = ["OPEN", "UNDER_REVIEW", "AWAITING_INFORMATION", "ESCALATED"].includes(d.status);
  const canDecide = active && (isAdmin || (d.assignedReviewer?.id === me && d.status !== "ESCALATED"));
  const enough = text.trim().length >= 10;
  return (
    <RiskPage title={d.disputeReference} eyebrow="Dispute review">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <DisputeStatusBadge status={d.status} /> <Badge tone={d.priority === "NORMAL" ? "neutral" : "danger"}>{d.priority}</Badge>
        {disputeTypeLabel(d.disputeType)} · {d.businessName} · reviewer {d.assignedReviewer?.fullName ?? "unassigned"}
      </div>
      <Card className="space-y-2 p-5">
        <h2 className="font-medium">Merchant description</h2>
        <p className="whitespace-pre-wrap text-sm">{d.description}</p>
        {d.resolution ? <p className="text-sm">Decision: {disputeResolutionLabels[d.resolution as DisputeResolution]} — {d.resolutionNotes}</p> : null}
      </Card>
      <BalanceCard payment={d.payment} />
      <Card className="space-y-3 p-5">
        <h2 className="font-medium">Evidence</h2>
        <EvidenceList evidence={d.evidence} basePath={`/api/admin/disputes/${d.id}/evidence`} />
        {active ? <EvidenceUpload endpoint={`/api/admin/disputes/${d.id}/evidence`} onUploaded={refresh} /> : null}
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-medium">Actions</h2>
        {active ? (
          <div className="flex flex-wrap items-end gap-2">
            {d.assignedReviewer?.id !== me ? (
              <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ path: "assign", body: { reviewerId: me } })}>
                Assign to me
              </Button>
            ) : null}
            {isAdmin ? (
              <>
                <select aria-label="Reviewer to assign" className={`${selectClass} w-60`} value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                  <option value="">Choose a reviewer</option>
                  {reviewers.data?.reviewers.map((reviewer) => (
                    <option key={reviewer.id} value={reviewer.id}>
                      {reviewer.fullName}
                    </option>
                  ))}
                </select>
                <Button variant="outline" disabled={!assignee || act.isPending} onClick={() => act.mutate({ path: "assign", body: { reviewerId: assignee, ...(enough ? { reason: text } : {}) } })}>
                  Assign
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
        <Label htmlFor="dispute-action-text">Message, note or reason</Label>
        <textarea id="dispute-action-text" className={textareaClass} value={text} maxLength={4000} onChange={(event) => setText(event.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={text.trim().length < 2 || d.status === "CLOSED" || act.isPending} onClick={() => act.mutate({ path: "notes", body: { note: text } })}>
            Add internal note
          </Button>
          {canDecide ? (
            <>
              <Button variant="outline" disabled={text.trim().length < 2 || act.isPending} onClick={() => act.mutate({ path: "request-information", body: { message: text } })}>
                Ask the merchant
              </Button>
              {d.status !== "ESCALATED" ? (
                <Button variant="outline" disabled={!enough || act.isPending} onClick={() => act.mutate({ path: "escalate", body: { reason: text } })}>
                  Escalate
                </Button>
              ) : null}
            </>
          ) : null}
          {d.status === "RESOLVED" || d.status === "REJECTED" ? (
            <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ path: "close", body: enough ? { reason: text } : {} })}>
              Close dispute
            </Button>
          ) : null}
        </div>
        {canDecide ? (
          <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
            <div className="space-y-1">
              <Label htmlFor="dispute-resolution">Decision</Label>
              <select id="dispute-resolution" className={`${selectClass} w-64`} value={resolution} onChange={(event) => setResolution(event.target.value as DisputeResolution)}>
                {disputeResolutions.map((value) => (
                  <option key={value} value={value}>
                    {disputeResolutionLabels[value]}
                  </option>
                ))}
              </select>
            </div>
            <Button disabled={!enough || act.isPending} onClick={() => act.mutate({ path: "resolve", body: { outcome: "RESOLVED", resolution, notes: text } })}>
              Resolve
            </Button>
            <Button variant="outline" disabled={!enough || act.isPending} onClick={() => act.mutate({ path: "resolve", body: { outcome: "REJECTED", resolution, notes: text } })}>
              Reject dispute
            </Button>
            <p className="w-full text-xs text-muted-foreground">The decision text is shown to the merchant. A decision never creates or approves a refund.</p>
          </div>
        ) : d.status === "ESCALATED" && !isAdmin ? (
          <p className="text-sm text-muted-foreground">Escalated disputes are decided by a platform administrator.</p>
        ) : null}
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-medium">History (internal entries are not shown to the merchant)</h2>
        <DisputeTimeline events={d.events} />
      </Card>
      {d.refunds.length > 0 ? (
        <Card className="space-y-2 p-5">
          <h2 className="font-medium">Linked refunds</h2>
          {d.refunds.map((refund) => (
            <Link key={refund.id} href={`/risk/refunds/${refund.id}`} className="flex items-center gap-2 text-sm">
              <RefundStatusBadge status={refund.status} /> {refund.refundReference} · {amountText(refund.requested)}
            </Link>
          ))}
        </Card>
      ) : null}
    </RiskPage>
  );
}

export function RefundMonitorView({ initial }: { initial: Filters }) {
  const [filters, setFilters] = useState<Filters>(initial);
  const query = toQuery(filters);
  const refunds = useQuery({ queryKey: ["admin-refunds", query], queryFn: () => api<{ refunds: RefundRecord[] }>(`/api/admin/refunds?${query}`) });
  return (
    <RiskPage title="Refunds" eyebrow="Refund approval and monitoring">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setFilters({ ...filters, awaitingPlatformApproval: "true" })}>
          Awaiting platform approval
        </Button>
        <Button variant="outline" onClick={() => setFilters({ ...filters, status: "FAILED" })}>
          Failed
        </Button>
        <Button variant="outline" onClick={() => setFilters({ ...filters, status: "PROCESSING" })}>
          Processing
        </Button>
      </div>
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "status", label: "Status", type: "select", options: refundStatuses },
          { key: "awaitingPlatformApproval", label: "Awaiting platform approval", type: "select", options: ["true"] },
          { key: "reference", label: "Refund or payment reference", type: "text" },
          { key: "businessId", label: "Business id", type: "text" },
          { key: "from", label: "From", type: "date" },
          { key: "to", label: "To", type: "date" },
        ]}
      />
      {refunds.isLoading ? <PageSkeleton /> : null}
      {refunds.isError ? <PageError message={errorText(refunds.error, "Refunds could not be loaded")} /> : null}
      {refunds.data?.refunds.length === 0 ? <p className="text-sm text-muted-foreground">No refunds match these filters.</p> : null}
      <div className="grid gap-3">
        {refunds.data?.refunds.map((refund) => (
          <Link key={refund.id} href={`/risk/refunds/${refund.id}`}>
            <Card className="flex flex-wrap items-center gap-2 p-4 hover:bg-muted">
              <RefundStatusBadge status={refund.status} />
              <SimulatedBadge simulated={refund.simulated} />
              {refund.platformApprovalRequired && !refund.platformApproved ? <Badge tone="warning">Needs platform approval</Badge> : null}
              <span className="font-medium">{refund.refundReference}</span>
              <span className="font-mono text-sm">{amountText(refund.requested)}</span>
              <span className="text-sm text-muted-foreground">
                {refund.businessName} · {formatDate(refund.createdAt)}
              </span>
            </Card>
          </Link>
        ))}
      </div>
    </RiskPage>
  );
}

export function AdminRefundView({ refundId }: { refundId: string }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const refund = useQuery({ queryKey: ["admin-refund", refundId], queryFn: () => api<{ refund: RefundDetail }>(`/api/admin/refunds/${refundId}`) });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => api(`/api/admin/refunds/${refundId}/${path}`, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: async () => {
      toast.success("Refund updated");
      setReason("");
      await queryClient.invalidateQueries({ queryKey: ["admin-refund", refundId] });
    },
    onError: (error) => toast.error(errorText(error, "The refund could not be updated")),
  });
  if (refund.isLoading) return <RiskPage title="Refund"><PageSkeleton /></RiskPage>;
  if (refund.isError || !refund.data) return <RiskPage title="Refund"><PageError message={errorText(refund.error, "The refund could not be loaded")} /></RiskPage>;
  const r = refund.data.refund;
  return (
    <RiskPage title={r.refundReference} eyebrow="Refund review">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <RefundStatusBadge status={r.status} /> <SimulatedBadge simulated={r.simulated} /> {r.businessName} · requested by {r.initiatedBy?.fullName ?? "a former member"}
      </div>
      <BalanceCard payment={r.payment} requested={r.requested} />
      <Card className="space-y-2 p-5 text-sm">
        <p>Reason: {r.reason}</p>
        <p>
          To <span className="font-mono">{shortAddress(r.destinationAddress)}</span>{" "}
          {r.destinationIsOriginalSender ? <Badge tone="neutral">original payer</Badge> : <Badge tone="danger">not the original payer</Badge>}
        </p>
        <p>
          Business approval: {r.approvedBy ? r.approvedBy.fullName : "waiting"} · Platform approval: {r.platformApprovalRequired ? "required" : "not required"}
          {r.platformApproved ? ", recorded" : ""}
        </p>
        {r.blockchainTransactionDigest ? <p className="break-all">Transaction: <span className="font-mono">{r.blockchainTransactionDigest}</span></p> : null}
        {r.failureReason ? <p className="text-destructive">Failed: {r.failureReason}</p> : null}
      </Card>
      {r.actions.approve || r.actions.reject ? (
        <Card className="space-y-3 p-5">
          <h2 className="font-medium">Platform decision</h2>
          {r.actions.approve ? (
            <Button disabled={act.isPending} onClick={() => act.mutate({ path: "approve", body: {} })}>
              Approve refund
            </Button>
          ) : null}
          {r.actions.reject ? (
            <div className="space-y-2">
              <Label htmlFor="admin-refund-reason">Reason for rejecting</Label>
              <textarea id="admin-refund-reason" className={textareaClass} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
              <Button variant="outline" disabled={reason.trim().length < 10 || act.isPending} onClick={() => act.mutate({ path: "reject", body: { reason } })}>
                Reject refund
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}
      <Card className="space-y-3 p-5">
        <h2 className="font-medium">Status history</h2>
        <RefundHistory history={r.history} />
      </Card>
    </RiskPage>
  );
}

export function DisputeReportView() {
  const [filters, setFilters] = useState<Filters>({});
  const query = toQuery(filters);
  const report = useQuery({ queryKey: ["dispute-report", query], queryFn: () => api<{ report: DisputeReport }>(`/api/admin/disputes/report?${query}`) });
  const r = report.data?.report;
  const table = (title: string, values: Record<string, number>) => (
    <Card className="p-5">
      <h2 className="font-medium">{title}</h2>
      {Object.keys(values).length === 0 ? <p className="mt-2 text-sm text-muted-foreground">None.</p> : null}
      <dl className="mt-2 space-y-1 text-sm">
        {Object.entries(values).map(([key, count]) => (
          <div key={key} className="flex justify-between">
            <dt>{key.replaceAll("_", " ").toLowerCase()}</dt>
            <dd className="font-mono">{count}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
  return (
    <RiskPage title="Dispute resolution report" eyebrow="Disputes">
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "from", label: "Opened from", type: "date" },
          { key: "to", label: "Opened to", type: "date" },
        ]}
      />
      {report.isLoading ? <PageSkeleton /> : null}
      {report.isError ? <PageError message={errorText(report.error, "The report could not be loaded")} /> : null}
      {r ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              ["Disputes", r.total],
              ["Decided", r.decided],
              ["Escalated", r.escalated],
              ["Average hours to decision", r.averageHoursToDecision ?? "—"],
              ["Refunds linked", r.refundsLinked],
              ["Refunds verified", r.refundsCompleted],
            ].map(([label, value]) => (
              <Card key={String(label)} className="p-4">
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="mt-1 font-serif text-3xl">{value}</p>
              </Card>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {table("By status", r.byStatus)}
            {table("By type", r.byType)}
            {table("By decision", r.byResolution)}
          </div>
        </>
      ) : null}
    </RiskPage>
  );
}
