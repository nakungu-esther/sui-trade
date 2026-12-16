"use client";

import { caseDecisionLabels, caseDecisions, caseStatuses, type CaseDecision } from "@suitrade/shared";
import type { RiskCaseRecord } from "@suitrade/types";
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
import { FilterBar, RiskPage, SeverityBadge, StatusBadge, errorText, formatDate, selectClass, toQuery, useSession, type Filters } from "./common";

export function CasesView({ initial }: { initial: Filters }) {
  const [filters, setFilters] = useState<Filters>(initial);
  const query = toQuery(filters);
  const cases = useQuery({ queryKey: ["risk", "cases", query], queryFn: () => api<{ cases: RiskCaseRecord[] }>(`/api/admin/risk/cases?${query}`) });
  return (
    <RiskPage title="Review cases">
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "status", label: "Case status", type: "select", options: caseStatuses },
          { key: "assignedToMe", label: "Assigned to me", type: "select", options: ["true"] },
          { key: "businessId", label: "Business id", type: "text" },
          { key: "from", label: "From", type: "date" },
          { key: "to", label: "To", type: "date" },
        ]}
      />
      {cases.isLoading ? <PageSkeleton /> : null}
      {cases.isError ? <PageError message={errorText(cases.error, "Cases could not be loaded")} /> : null}
      {cases.data?.cases.length === 0 ? <p className="text-sm text-muted-foreground">No cases match these filters.</p> : null}
      <div className="grid gap-3">
        {cases.data?.cases.map((riskCase) => (
          <Link key={riskCase.id} href={`/risk/cases/${riskCase.id}`}>
            <Card className="flex flex-wrap items-center gap-2 p-4 hover:bg-muted">
              <SeverityBadge level={riskCase.alert.severity} />
              <StatusBadge status={riskCase.caseStatus} />
              {riskCase.overdue ? <Badge tone="danger">Overdue</Badge> : null}
              <span className="font-medium">{riskCase.businessName}</span>
              <span className="text-sm text-muted-foreground">
                {riskCase.alert.alertType.replaceAll("_", " ")} · {riskCase.assignedReviewer?.fullName ?? "Unassigned"} · due {formatDate(riskCase.dueAt)}
              </span>
            </Card>
          </Link>
        ))}
      </div>
    </RiskPage>
  );
}

type Reviewer = { id: string; fullName: string; platformRole: string };

export function CaseDetailView({ caseId }: { caseId: string }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const detail = useQuery({ queryKey: ["risk", "case", caseId], queryFn: () => api<{ case: RiskCaseRecord }>(`/api/admin/risk/cases/${caseId}`) });
  const riskCase = detail.data?.case;
  const isAdmin = session.data?.user.platformRole === "PLATFORM_ADMIN";
  const reviewers = useQuery({
    queryKey: ["risk", "reviewers", riskCase?.businessId],
    queryFn: () => api<{ reviewers: Reviewer[] }>(`/api/admin/risk/reviewers?businessId=${riskCase?.businessId}`),
    enabled: Boolean(riskCase && isAdmin),
  });
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [decision, setDecision] = useState<CaseDecision>("CLEARED");
  const [assignee, setAssignee] = useState("");

  const act = useMutation({
    mutationFn: (action: { path: string; method: "POST" | "PATCH"; body: Record<string, unknown> }) =>
      api<{ case: RiskCaseRecord }>(`/api/admin/risk/cases/${caseId}${action.path}`, { method: action.method, body: JSON.stringify(action.body) }),
    onSuccess: async () => {
      setReason("");
      setNotes("");
      toast.success("Case updated");
      await queryClient.invalidateQueries({ queryKey: ["risk"] });
    },
    onError: (error) => toast.error(errorText(error, "The case could not be updated")),
  });

  const open = riskCase && (riskCase.caseStatus === "UNDER_REVIEW" || riskCase.caseStatus === "ESCALATED");
  const reasonOk = reason.trim().length >= 10;

  return (
    <RiskPage title="Review case">
      {detail.isLoading ? <PageSkeleton /> : null}
      {detail.isError ? <PageError message={errorText(detail.error, "The case could not be loaded")} /> : null}
      {riskCase ? (
        <>
          <Card className="p-5">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge level={riskCase.alert.severity} />
              <StatusBadge status={riskCase.caseStatus} />
              {riskCase.overdue ? <Badge tone="danger">Overdue</Badge> : null}
              <h2 className="font-medium">{riskCase.businessName}</h2>
            </div>
            <p className="mt-3">{riskCase.alert.description}</p>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-muted-foreground">Reviewer</dt><dd>{riskCase.assignedReviewer?.fullName ?? "Unassigned"}</dd></div>
              <div><dt className="text-muted-foreground">Due</dt><dd>{formatDate(riskCase.dueAt)}</dd></div>
              <div><dt className="text-muted-foreground">Decision</dt><dd>{riskCase.decision ? caseDecisionLabels[riskCase.decision] : "None yet"}</dd></div>
              {riskCase.decisionReason ? <div className="sm:col-span-3"><dt className="text-muted-foreground">Decision reason</dt><dd>{riskCase.decisionReason}</dd></div> : null}
              {riskCase.reviewNotes ? <div className="sm:col-span-3"><dt className="text-muted-foreground">Latest notes</dt><dd className="whitespace-pre-wrap">{riskCase.reviewNotes}</dd></div> : null}
            </dl>
            <Link href={`/risk/alerts/${riskCase.alertId}`} className="mt-3 inline-block text-sm font-medium text-primary hover:underline">View the alert and its assessment</Link>
          </Card>

          {riskCase.caseStatus !== "CLOSED" ? (
            <Card className="space-y-4 p-5">
              <h2 className="font-serif text-2xl">Actions</h2>
              <div className="space-y-1">
                <Label htmlFor="case-reason">Reason (required for decisions and status changes, at least 10 characters)</Label>
                <textarea id="case-reason" className="min-h-20 w-full rounded-md border border-border bg-card p-3 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={2000} />
              </div>
              {open ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="flex-1 space-y-1">
                    <Label htmlFor="case-decision">Decision</Label>
                    <select id="case-decision" className={selectClass} value={decision} onChange={(event) => setDecision(event.target.value as CaseDecision)}>
                      {caseDecisions.map((option) => <option key={option} value={option}>{caseDecisionLabels[option]}</option>)}
                    </select>
                  </div>
                  <Button disabled={!reasonOk || act.isPending} onClick={() => act.mutate({ path: "/resolve", method: "POST", body: { decision, reason } })}>Record decision</Button>
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Decisions never move, freeze or return funds. Restricted and referred decisions keep payouts for the business held until a later case clears it.
              </p>
              <div className="flex flex-wrap gap-2">
                {riskCase.caseStatus === "UNDER_REVIEW" ? (
                  <Button variant="outline" disabled={!reasonOk || act.isPending} onClick={() => act.mutate({ path: "", method: "PATCH", body: { status: "ESCALATED", reason } })}>Escalate</Button>
                ) : null}
                {riskCase.caseStatus === "ESCALATED" && isAdmin ? (
                  <Button variant="outline" disabled={!reasonOk || act.isPending} onClick={() => act.mutate({ path: "", method: "PATCH", body: { status: "UNDER_REVIEW", reason } })}>Return to review</Button>
                ) : null}
                {riskCase.caseStatus === "RESOLVED" || riskCase.caseStatus === "FALSE_POSITIVE" ? (
                  <Button variant="outline" disabled={!reasonOk || act.isPending} onClick={() => act.mutate({ path: "", method: "PATCH", body: { status: "CLOSED", reason } })}>Close case</Button>
                ) : null}
              </div>
              <div className="space-y-1">
                <Label htmlFor="case-notes">Add notes</Label>
                <textarea id="case-notes" className="min-h-20 w-full rounded-md border border-border bg-card p-3 text-sm" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={4000} />
                <Button variant="outline" disabled={!notes.trim() || act.isPending} onClick={() => act.mutate({ path: "", method: "PATCH", body: { notes } })}>Save notes</Button>
              </div>
              {isAdmin && open ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="flex-1 space-y-1">
                    <Label htmlFor="case-assignee">Assign to</Label>
                    <select id="case-assignee" className={selectClass} value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                      <option value="">Choose a reviewer</option>
                      {reviewers.data?.reviewers.map((person) => <option key={person.id} value={person.id}>{person.fullName}</option>)}
                    </select>
                  </div>
                  <Button variant="outline" disabled={!assignee || !reasonOk || act.isPending} onClick={() => act.mutate({ path: "/assign", method: "POST", body: { reviewerId: assignee, reason } })}>Assign</Button>
                </div>
              ) : null}
            </Card>
          ) : null}

          <Card className="p-5">
            <h2 className="font-serif text-2xl">History</h2>
            <p className="text-xs text-muted-foreground">Append-only. Entries cannot be edited or deleted.</p>
            <ol className="mt-3 space-y-3">
              {riskCase.history?.map((entry) => (
                <li key={entry.id} className="border-l-2 border-border pl-3 text-sm">
                  <p className="font-medium">{entry.action.replaceAll("_", " ")} {entry.previousStatus !== entry.newStatus && entry.newStatus ? `(${entry.previousStatus ?? "new"} → ${entry.newStatus})` : ""}</p>
                  <p className="text-muted-foreground">{entry.actor?.fullName ?? "System"} · {formatDate(entry.createdAt)}</p>
                  {entry.notes ? <p className="mt-1 whitespace-pre-wrap">{entry.notes}</p> : null}
                </li>
              ))}
            </ol>
          </Card>
        </>
      ) : null}
    </RiskPage>
  );
}
