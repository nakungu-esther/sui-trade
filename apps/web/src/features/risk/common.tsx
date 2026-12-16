"use client";

import { riskLevels, riskReviewRoles, type RiskLevel } from "@suitrade/shared";
import type { AuthSession } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";

const links = [
  { href: "/risk", label: "Overview" },
  { href: "/risk/alerts", label: "Alerts" },
  { href: "/risk/cases", label: "Cases" },
  { href: "/risk/assessments", label: "Assessments" },
  { href: "/risk/screening", label: "Screening" },
  { href: "/risk/rules", label: "Rules" },
  { href: "/risk/disputes", label: "Disputes" },
  { href: "/risk/refunds", label: "Refunds" },
  { href: "/risk/disputes/report", label: "Dispute report" },
];

export function useSession() {
  return useQuery({ queryKey: ["me"], queryFn: () => api<AuthSession>("/api/auth/me") });
}

/**
 * Client-side gate for layout only. The API enforces access on every request; this just avoids
 * showing an empty dashboard to someone who cannot use it.
 */
export function RiskPage({ title, eyebrow = "Risk review", children }: { title: string; eyebrow?: string; children: ReactNode }) {
  const session = useSession();
  const pathname = usePathname();
  if (session.isLoading) return <PageSkeleton />;
  const role = session.data?.user.platformRole;
  if (!role || !riskReviewRoles.includes(role)) {
    return <PageError message="Risk review is limited to risk reviewers and platform administrators." />;
  }
  return (
    <div className="mx-auto max-w-6xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">{eyebrow}</p>
      <h1 className="mt-2 font-serif text-4xl">{title}</h1>
      <nav aria-label="Risk sections" className="mt-6 flex gap-2 overflow-x-auto pb-1">
        {links.map((link) => {
          const active =
            link.href === "/risk"
              ? pathname === "/risk"
              : link.href === "/risk/disputes"
                ? pathname.startsWith("/risk/disputes") && !pathname.startsWith("/risk/disputes/report")
                : pathname.startsWith(link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "rounded-full border px-3 py-1.5 text-sm whitespace-nowrap",
                active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground",
              )}
            >
              {link.label}
            </Link>
          );
        })}
      </nav>
      <p className="mt-4 text-sm text-muted-foreground">
        Risk scores and alerts are review aids. They do not show that anyone did anything wrong, and the thresholds are
        platform settings, not legal standards. Decisions here never move or freeze funds.
      </p>
      <div className="mt-6 space-y-6">{children}</div>
    </div>
  );
}

const tones: Record<RiskLevel, "neutral" | "success" | "warning" | "danger"> = {
  LOW: "neutral",
  MEDIUM: "warning",
  HIGH: "danger",
  CRITICAL: "danger",
};

export function SeverityBadge({ level }: { level: RiskLevel }) {
  return <Badge tone={tones[level]} className={level === "CRITICAL" ? "font-semibold uppercase" : undefined}>{level}</Badge>;
}

export function StatusBadge({ status }: { status: string }) {
  const tone = ["RESOLVED", "ASSESSED", "CLEAR"].includes(status)
    ? "success"
    : ["FALSE_POSITIVE", "CLOSED"].includes(status)
      ? "neutral"
      : ["ESCALATED", "POTENTIAL_MATCH", "FLAGGED"].includes(status)
        ? "danger"
        : "warning";
  return <Badge tone={tone}>{status.replaceAll("_", " ")}</Badge>;
}

export function SimulatedTag({ simulated }: { simulated: boolean }) {
  return simulated ? <Badge tone="warning">SIMULATED</Badge> : null;
}

export function errorText(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  if (Array.isArray(error.details)) {
    const first = (error.details as Array<{ message?: string }>)[0]?.message;
    if (first) return `${error.message}: ${first}`;
  }
  return error.message;
}

export type Filters = Record<string, string>;

/** Builds a query string from non-empty filters. Dates are sent as the start or end of the chosen day. */
export function toQuery(filters: Filters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (!value) continue;
    if (key === "from") params.set(key, new Date(`${value}T00:00:00`).toISOString());
    else if (key === "to") params.set(key, new Date(`${value}T23:59:59.999`).toISOString());
    else params.set(key, value);
  }
  return params.toString();
}

const selectClass = "h-10 w-full rounded-md border border-border bg-card px-3 text-sm";

export function FilterBar({
  filters,
  onChange,
  fields,
}: {
  filters: Filters;
  onChange: (next: Filters) => void;
  fields: Array<{ key: string; label: string; type: "date" | "text" | "select"; options?: readonly string[]; placeholder?: string }>;
}) {
  return (
    <div className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
      {fields.map((field) => (
        <div key={field.key} className="space-y-1">
          <Label htmlFor={`filter-${field.key}`}>{field.label}</Label>
          {field.type === "select" ? (
            <select
              id={`filter-${field.key}`}
              className={selectClass}
              value={filters[field.key] ?? ""}
              onChange={(event) => onChange({ ...filters, [field.key]: event.target.value })}
            >
              <option value="">Any</option>
              {(field.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          ) : (
            <Input
              id={`filter-${field.key}`}
              type={field.type}
              placeholder={field.placeholder}
              value={filters[field.key] ?? ""}
              onChange={(event) => onChange({ ...filters, [field.key]: event.target.value.trim() })}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export const severityOptions = riskLevels;

export function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

export { selectClass };
