import type { Metadata } from "next";
import { CaseDetailView } from "@/features/risk/cases-view";

export const metadata: Metadata = { title: "Review case" };

export default async function RiskCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CaseDetailView caseId={id} />;
}
