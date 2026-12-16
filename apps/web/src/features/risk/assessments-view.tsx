"use client";

import { assessmentTypes } from "@suitrade/shared";
import type { RiskAssessmentRecord } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { FilterBar, RiskPage, SeverityBadge, StatusBadge, errorText, formatDate, severityOptions, toQuery, type Filters } from "./common";

/** Every factor with its outcome and explanation, so the score can always be explained. */
export function FactorTable({ assessment }: { assessment: RiskAssessmentRecord }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">Rule</th>
            <th className="py-1 pr-3 font-medium">Outcome</th>
            <th className="py-1 pr-3 font-medium">Points</th>
            <th className="py-1 font-medium">Explanation</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {assessment.riskFactors.map((factor) => (
            <tr key={factor.ruleId} className={factor.outcome === "TRIGGERED" ? "bg-[#f8efd8]/40" : undefined}>
              <td className="py-1 pr-3">
                {factor.ruleName}
                <span className="block text-xs text-muted-foreground">v{factor.ruleVersion} · {factor.severity}</span>
              </td>
              <td className="py-1 pr-3"><StatusBadge status={factor.outcome} /></td>
              <td className="py-1 pr-3">{factor.points}</td>
              <td className="py-1">{factor.explanation}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {assessment.incompleteChecks.length > 0 ? (
        <p className="mt-2 text-sm text-warning">
          {assessment.incompleteChecks.length} check(s) could not run. An incomplete check is never treated as clean.
        </p>
      ) : null}
    </div>
  );
}

export function AssessmentsView({ initial }: { initial: Filters }) {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<Filters>(initial);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const query = toQuery(filters);
  const assessments = useQuery({
    queryKey: ["risk", "assessments", query],
    queryFn: () => api<{ assessments: RiskAssessmentRecord[] }>(`/api/admin/risk/assessments?${query}`),
  });
  const reassess = useMutation({
    mutationFn: (id: string) => api(`/api/admin/risk/assessments/${id}/reassess`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: async () => {
      setReason("");
      toast.success("Reassessed. The earlier assessment is kept unchanged.");
      await queryClient.invalidateQueries({ queryKey: ["risk"] });
    },
    onError: (error) => toast.error(errorText(error, "The reassessment failed")),
  });
  return (
    <RiskPage title="Assessment history">
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "assessmentType", label: "Assessment type", type: "select", options: assessmentTypes },
          { key: "riskLevel", label: "Risk level", type: "select", options: severityOptions },
          { key: "reference", label: "Transaction reference", type: "text", placeholder: "PAY-…" },
          { key: "businessId", label: "Business id", type: "text" },
          { key: "from", label: "From", type: "date" },
          { key: "to", label: "To", type: "date" },
        ]}
      />
      {assessments.isLoading ? <PageSkeleton /> : null}
      {assessments.isError ? <PageError message={errorText(assessments.error, "Assessments could not be loaded")} /> : null}
      {assessments.data?.assessments.length === 0 ? <p className="text-sm text-muted-foreground">No assessments match these filters.</p> : null}
      <div className="space-y-3">
        {assessments.data?.assessments.map((assessment) => (
          <Card key={assessment.id} className="p-4">
            <button type="button" className="flex w-full flex-wrap items-center gap-2 text-left" aria-expanded={expanded === assessment.id} onClick={() => setExpanded(expanded === assessment.id ? null : assessment.id)}>
              <SeverityBadge level={assessment.riskLevel} />
              <span className="font-medium">{assessment.assessmentType}</span>
              <span>score {assessment.riskScore}</span>
              <StatusBadge status={assessment.assessmentStatus} />
              <span className="text-sm text-muted-foreground">{assessment.businessName} · {assessment.paymentReference ?? assessment.walletAddress ?? assessment.settlementId ?? "business"} · {formatDate(assessment.assessedAt)}</span>
              {assessment.supersedesId ? <span className="text-xs text-muted-foreground">(reassessment: {assessment.reason})</span> : null}
            </button>
            {expanded === assessment.id ? (
              <>
                <FactorTable assessment={assessment} />
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <Input aria-label="Reason for reassessment" placeholder="Reason for reassessment (at least 10 characters)" value={reason} onChange={(event) => setReason(event.target.value)} />
                  <Button onClick={() => reassess.mutate(assessment.id)} disabled={reassess.isPending || reason.trim().length < 10}>Reassess</Button>
                </div>
              </>
            ) : null}
          </Card>
        ))}
      </div>
    </RiskPage>
  );
}
