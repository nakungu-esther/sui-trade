import type { Metadata } from "next";
import { AssessmentsView } from "@/features/risk/assessments-view";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Risk assessments" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RiskAssessmentsPage({ searchParams }: { searchParams: SearchParams }) {
  return <AssessmentsView initial={pickFilters(await searchParams, ["assessmentType", "riskLevel", "reference", "businessId", "from", "to"])} />;
}
