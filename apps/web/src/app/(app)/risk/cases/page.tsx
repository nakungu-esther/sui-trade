import type { Metadata } from "next";
import { CasesView } from "@/features/risk/cases-view";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Review cases" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RiskCasesPage({ searchParams }: { searchParams: SearchParams }) {
  return <CasesView initial={pickFilters(await searchParams, ["status", "assignedToMe", "businessId", "from", "to"])} />;
}
