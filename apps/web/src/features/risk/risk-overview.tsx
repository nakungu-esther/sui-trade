"use client";

import { caseDecisionLabels, riskLevels, type CaseDecision } from "@suitrade/shared";
import type { RiskSummary } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { RiskPage, SeverityBadge, errorText } from "./common";

function Stat({ label, value, href }: { label: string; value: number | string; href?: string }) {
  const body = (
    <Card className="p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 font-serif text-3xl">{value}</p>
    </Card>
  );
  return href ? <Link href={href} className="block hover:opacity-90">{body}</Link> : body;
}

export function RiskOverview() {
  const summary = useQuery({ queryKey: ["risk", "summary"], queryFn: () => api<{ summary: RiskSummary }>("/api/admin/risk/summary") });
  const data = summary.data?.summary;
  return (
    <RiskPage title="Risk monitoring">
      {summary.isLoading ? <PageSkeleton /> : null}
      {summary.isError ? <PageError message={errorText(summary.error, "The summary could not be loaded")} /> : null}
      {data ? (
        <>
          <section aria-labelledby="providers-heading" className="grid gap-3 md:grid-cols-2">
            <h2 id="providers-heading" className="sr-only">Providers</h2>
            {(["screening", "walletRisk"] as const).map((key) => {
              const provider = data.providers[key];
              return (
                <Card key={key} className="p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium">{key === "screening" ? "Sanctions screening" : "Wallet risk"}: {provider.name}</p>
                    <Badge tone={provider.available ? "success" : "neutral"}>{provider.available ? "Available" : "Unavailable"}</Badge>
                    {provider.simulated ? <Badge tone="warning">SIMULATED</Badge> : null}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{provider.detail}</p>
                </Card>
              );
            })}
          </section>

          <section aria-labelledby="alerts-heading">
            <h2 id="alerts-heading" className="font-serif text-2xl">Open alerts by severity</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[...riskLevels].reverse().map((level) => (
                <Stat key={level} label={level} value={data.openAlertsBySeverity[level]} href={`/risk/alerts?severity=${level}`} />
              ))}
            </div>
          </section>

          <section aria-labelledby="cases-heading">
            <h2 id="cases-heading" className="font-serif text-2xl">Cases</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Under review" value={data.casesByStatus.UNDER_REVIEW} href="/risk/cases?status=UNDER_REVIEW" />
              <Stat label="Escalated" value={data.casesByStatus.ESCALATED} href="/risk/cases?status=ESCALATED" />
              <Stat label="Overdue" value={data.overdueCases} href="/risk/cases" />
              <Stat label="Assigned to me" value={data.myOpenCases} href="/risk/cases?assignedToMe=true" />
              <Stat label="Unassigned" value={data.unassignedCases} />
              <Stat label="Payments under review" value={data.paymentsUnderReview} href="/risk/alerts?status=UNDER_REVIEW" />
              <Stat label="Screening results to review" value={data.screeningPendingReview} href="/risk/screening" />
            </div>
          </section>

          <section aria-labelledby="business-heading">
            <h2 id="business-heading" className="font-serif text-2xl">Businesses requiring review</h2>
            <Card className="mt-3 divide-y divide-border">
              {data.businessesRequiringReview.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">No business has open alerts.</p> : null}
              {data.businessesRequiringReview.map((business) => (
                <Link key={business.businessId} href={`/risk/alerts?businessId=${business.businessId}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-muted">
                  <span className="font-medium">{business.businessName}</span>
                  <span className="flex items-center gap-2 text-sm">
                    {business.openAlerts} open
                    <SeverityBadge level={business.highestSeverity} />
                  </span>
                </Link>
              ))}
            </Card>
          </section>

          <section aria-labelledby="resolution-heading" className="grid gap-6 md:grid-cols-2">
            <div>
              <h2 id="resolution-heading" className="font-serif text-2xl">Resolution</h2>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-muted-foreground">Resolved</dt><dd className="text-xl">{data.resolution.resolved}</dd></div>
                <div><dt className="text-muted-foreground">False positive</dt><dd className="text-xl">{data.resolution.falsePositive}</dd></div>
                <div><dt className="text-muted-foreground">Closed</dt><dd className="text-xl">{data.resolution.closed}</dd></div>
                {(Object.keys(data.resolution.decisions) as CaseDecision[]).map((decision) => (
                  <div key={decision}><dt className="text-muted-foreground">{caseDecisionLabels[decision]}</dt><dd className="text-xl">{data.resolution.decisions[decision]}</dd></div>
                ))}
              </dl>
            </div>
            <div>
              <h2 className="font-serif text-2xl">Policy in force</h2>
              <ul className="mt-3 space-y-1 text-sm">
                <li>Score bands: MEDIUM from {data.policy.thresholds.medium}, HIGH from {data.policy.thresholds.high}, CRITICAL from {data.policy.thresholds.critical}</li>
                <li>Payouts held at: {data.policy.payoutHoldLevels.join(", ")}</li>
                <li>Alerts raised from: {data.policy.alertMinimumSeverity}</li>
                <li>Screening required before payout: {data.policy.screeningRequiredForPayout ? "yes" : "no"}</li>
                <li>Case review time: {data.policy.caseReviewHours} hours</li>
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">Set by deployment configuration, not from this page.</p>
            </div>
          </section>
        </>
      ) : null}
    </RiskPage>
  );
}
