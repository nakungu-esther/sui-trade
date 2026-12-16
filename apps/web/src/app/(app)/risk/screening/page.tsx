import type { Metadata } from "next";
import { ScreeningView } from "@/features/risk/screening-view";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Screening results" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RiskScreeningPage({ searchParams }: { searchParams: SearchParams }) {
  return <ScreeningView initial={pickFilters(await searchParams, ["outcome", "pendingReview", "businessId", "from", "to"])} />;
}
