"use client";

import type { AdminApiMonitoring } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { errorText, formatDate, selectClass } from "@/features/disputes/shared";

/** Platform administrators only (enforced by the API). Shows hosts, never full webhook URLs or payloads. */
export function ApiMonitoringView() {
  const [hours, setHours] = useState("24");
  const data = useQuery({ queryKey: ["admin-api-monitoring", hours], queryFn: () => api<AdminApiMonitoring>(`/api/admin/developer/monitoring?hours=${hours}`) });
  return (
    <div className="mx-auto max-w-6xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Platform</p>
      <h1 className="mt-2 font-serif text-4xl">Merchant API monitoring</h1>
      <div className="mt-4 w-48">
        <Label htmlFor="monitoring-hours">Period</Label>
        <select id="monitoring-hours" className={selectClass} value={hours} onChange={(event) => setHours(event.target.value)}>
          <option value="1">Last hour</option>
          <option value="24">Last 24 hours</option>
          <option value="168">Last 7 days</option>
        </select>
      </div>
      {data.isLoading ? <PageSkeleton /> : null}
      {data.isError ? <PageError message={errorText(data.error, "Monitoring could not be loaded")} /> : null}
      {data.data ? <Monitoring data={data.data} /> : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-serif text-2xl">{value}</p>
    </Card>
  );
}

function Monitoring({ data }: { data: AdminApiMonitoring }) {
  return (
    <div className="mt-6 grid gap-6">
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Requests" value={data.requests} />
        <Stat label="Errors" value={data.errors} />
        <Stat label="Rate limited" value={data.rateLimited} />
        <Stat label="Rejected authentication" value={data.rejectedAuth} />
        <Stat label="Keys created" value={data.keysCreated} />
        <Stat label="Keys revoked" value={data.keysRevoked} />
        <Stat label="Active keys (TEST / LIVE)" value={`${data.activeKeys.TEST} / ${data.activeKeys.LIVE}`} />
        <Stat label="Retry queue / exhausted" value={`${data.retryQueue} / ${data.exhausted}`} />
      </div>

      <Card className="p-5">
        <h2 className="font-medium">Suspicious activity</h2>
        <p className="mt-1 text-xs text-muted-foreground">Signals for review, not findings.</p>
        {data.suspicious.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nothing flagged in this period.</p> : null}
        <ul className="mt-3 grid gap-2 text-sm">
          {data.suspicious.map((item, index) => (
            <li key={`${item.kind}-${index}`} className="flex flex-wrap items-center gap-2">
              <Badge tone="warning">{item.kind}</Badge>
              <span>{item.detail}</span>
              <span className="text-muted-foreground">
                {item.businessName ?? "unknown business"} · {item.keyPrefix ?? "no key"} · {item.count}×
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <Card className="overflow-x-auto p-0">
        <h2 className="p-4 font-medium">Webhook endpoint health</h2>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted-foreground">
            <tr>
              <th className="p-3">Business</th>
              <th className="p-3">Host</th>
              <th className="p-3">Env</th>
              <th className="p-3">Status</th>
              <th className="p-3">Failures in a row</th>
              <th className="p-3">Last failure</th>
              <th className="p-3">Last success</th>
            </tr>
          </thead>
          <tbody>
            {data.endpoints.map((endpoint) => (
              <tr key={endpoint.id} className="border-b border-border">
                <td className="p-3">{endpoint.businessName}</td>
                <td className="p-3 font-mono text-xs">{endpoint.host}</td>
                <td className="p-3">{endpoint.environment}</td>
                <td className="p-3">{endpoint.status}</td>
                <td className="p-3">{endpoint.consecutiveFailures}</td>
                <td className="p-3 text-xs">{formatDate(endpoint.lastFailureAt)}</td>
                <td className="p-3 text-xs">{formatDate(endpoint.lastSuccessAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.endpoints.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No failing or disabled endpoints.</p> : null}
      </Card>

      <Card className="overflow-x-auto p-0">
        <h2 className="p-4 font-medium">Busiest businesses</h2>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted-foreground">
            <tr>
              <th className="p-3">Business</th>
              <th className="p-3">Requests</th>
              <th className="p-3">Errors</th>
              <th className="p-3">Rate limited</th>
            </tr>
          </thead>
          <tbody>
            {data.topBusinesses.map((row) => (
              <tr key={row.businessId} className="border-b border-border">
                <td className="p-3">{row.businessName}</td>
                <td className="p-3">{row.requests}</td>
                <td className="p-3">{row.errors}</td>
                <td className="p-3">{row.rateLimited}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="text-xs text-muted-foreground">Delivery counts by status: {Object.entries(data.deliveries).map(([status, count]) => `${status} ${count}`).join(", ") || "none"}. Since {formatDate(data.since)}.</p>
    </div>
  );
}
