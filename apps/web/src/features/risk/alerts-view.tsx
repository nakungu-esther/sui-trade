"use client";

import { alertStatuses } from "@suitrade/shared";
import type { RiskAlertRecord, RiskAssessmentRecord, ScreeningResultRecord } from "@suitrade/types";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { FilterBar, RiskPage, SeverityBadge, SimulatedTag, StatusBadge, errorText, formatDate, severityOptions, toQuery, type Filters } from "./common";
import { FactorTable } from "./assessments-view";

export function AlertsView({ initial }: { initial: Filters }) {
  const [filters, setFilters] = useState<Filters>(initial);
  const query = toQuery(filters);
  const alerts = useQuery({
    queryKey: ["risk", "alerts", query],
    queryFn: () => api<{ alerts: RiskAlertRecord[] }>(`/api/admin/risk/alerts?${query}`),
  });
  return (
    <RiskPage title="Risk alerts">
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "severity", label: "Severity", type: "select", options: severityOptions },
          { key: "status", label: "Status", type: "select", options: alertStatuses },
          { key: "reference", label: "Transaction reference", type: "text", placeholder: "PAY-…" },
          { key: "businessId", label: "Business id", type: "text" },
          { key: "from", label: "From", type: "date" },
          { key: "to", label: "To", type: "date" },
        ]}
      />
      {alerts.isLoading ? <PageSkeleton /> : null}
      {alerts.isError ? <PageError message={errorText(alerts.error, "Alerts could not be loaded")} /> : null}
      {alerts.data?.alerts.length === 0 ? <p className="text-sm text-muted-foreground">No alerts match these filters.</p> : null}
      {alerts.data && alerts.data.alerts.length > 0 ? (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Raised</th>
                <th className="px-4 py-2 font-medium">Severity</th>
                <th className="px-4 py-2 font-medium">Business</th>
                <th className="px-4 py-2 font-medium">Alert</th>
                <th className="px-4 py-2 font-medium">Reference</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {alerts.data.alerts.map((alert) => (
                <tr key={alert.id} className="hover:bg-muted">
                  <td className="px-4 py-2">{formatDate(alert.createdAt)}</td>
                  <td className="px-4 py-2"><SeverityBadge level={alert.severity} /></td>
                  <td className="px-4 py-2">{alert.businessName}</td>
                  <td className="px-4 py-2">
                    <Link href={`/risk/alerts/${alert.id}`} className="font-medium text-primary hover:underline">{alert.alertType.replaceAll("_", " ")}</Link>
                    <span className="block max-w-md truncate text-xs text-muted-foreground">{alert.description}</span>
                  </td>
                  <td className="px-4 py-2 font-mono text-xs">{alert.paymentReference ?? "—"}</td>
                  <td className="px-4 py-2"><StatusBadge status={alert.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
    </RiskPage>
  );
}

type AlertDetail = { alert: RiskAlertRecord; assessment: RiskAssessmentRecord | null; screening: ScreeningResultRecord | null };

export function AlertDetailView({ alertId }: { alertId: string }) {
  const router = useRouter();
  const [notes, setNotes] = useState("");
  const detail = useQuery({ queryKey: ["risk", "alert", alertId], queryFn: () => api<AlertDetail>(`/api/admin/risk/alerts/${alertId}`) });
  const open = useMutation({
    mutationFn: () => api<{ case: { id: string } }>("/api/admin/risk/cases", { method: "POST", body: JSON.stringify({ alertId, ...(notes ? { notes } : {}) }) }),
    onSuccess: (result) => {
      toast.success("Case opened and assigned to you");
      router.push(`/risk/cases/${result.case.id}`);
    },
    onError: (error) => toast.error(errorText(error, "The case could not be opened")),
  });
  const data = detail.data;
  return (
    <RiskPage title="Alert">
      {detail.isLoading ? <PageSkeleton /> : null}
      {detail.isError ? <PageError message={errorText(detail.error, "The alert could not be loaded")} /> : null}
      {data ? (
        <>
          <Card className="p-5">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge level={data.alert.severity} />
              <StatusBadge status={data.alert.status} />
              <h2 className="font-medium">{data.alert.alertType.replaceAll("_", " ")}</h2>
            </div>
            <p className="mt-3">{data.alert.description}</p>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Business</dt><dd>{data.alert.businessName}</dd></div>
              <div><dt className="text-muted-foreground">Transaction reference</dt><dd className="font-mono text-xs">{data.alert.paymentReference ?? "Not linked to a payment"}</dd></div>
              <div><dt className="text-muted-foreground">Raised</dt><dd>{formatDate(data.alert.createdAt)}</dd></div>
              <div><dt className="text-muted-foreground">Assigned to</dt><dd>{data.alert.assignedTo?.fullName ?? "Nobody"}</dd></div>
              {data.alert.resolutionReason ? <div className="sm:col-span-2"><dt className="text-muted-foreground">Resolution</dt><dd>{data.alert.resolutionReason}</dd></div> : null}
            </dl>
            {data.alert.caseId ? (
              <Link href={`/risk/cases/${data.alert.caseId}`} className="mt-4 inline-block text-sm font-medium text-primary hover:underline">Open the review case</Link>
            ) : data.alert.status === "OPEN" ? (
              <div className="mt-4 space-y-2">
                <Label htmlFor="case-notes">Notes for the case (optional)</Label>
                <textarea id="case-notes" className="min-h-20 w-full rounded-md border border-border bg-card p-3 text-sm" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={4000} />
                <Button onClick={() => open.mutate()} disabled={open.isPending}>{open.isPending ? "Opening…" : "Open a review case"}</Button>
              </div>
            ) : null}
          </Card>
          {data.screening ? (
            <Card className="p-5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-serif text-2xl">Screening result</h2>
                <StatusBadge status={data.screening.outcome} />
                <SimulatedTag simulated={data.screening.simulated} />
              </div>
              <p className="mt-2 text-sm">{data.screening.summary}. Provider {data.screening.provider}, reference {data.screening.providerReference ?? "none"}, {formatDate(data.screening.screenedAt)}.</p>
              <p className="mt-1 text-sm text-muted-foreground">A potential match is not a confirmed match. Record a decision on the <Link href="/risk/screening" className="text-primary hover:underline">screening page</Link>.</p>
            </Card>
          ) : null}
          {data.assessment ? (
            <Card className="p-5">
              <h2 className="font-serif text-2xl">Assessment</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {data.assessment.assessmentType} assessment, score {data.assessment.riskScore} ({data.assessment.riskLevel}), {formatDate(data.assessment.assessedAt)}.
              </p>
              <FactorTable assessment={data.assessment} />
            </Card>
          ) : null}
        </>
      ) : null}
    </RiskPage>
  );
}
