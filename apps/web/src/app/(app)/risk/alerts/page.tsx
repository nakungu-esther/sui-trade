import type { Metadata } from "next";
import { AlertsView } from "@/features/risk/alerts-view";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Risk alerts" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RiskAlertsPage({ searchParams }: { searchParams: SearchParams }) {
  return <AlertsView initial={pickFilters(await searchParams, ["severity", "status", "reference", "businessId", "from", "to"])} />;
}
