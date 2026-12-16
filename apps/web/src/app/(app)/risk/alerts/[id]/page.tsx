import type { Metadata } from "next";
import { AlertDetailView } from "@/features/risk/alerts-view";

export const metadata: Metadata = { title: "Risk alert" };

export default async function RiskAlertPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AlertDetailView alertId={id} />;
}
