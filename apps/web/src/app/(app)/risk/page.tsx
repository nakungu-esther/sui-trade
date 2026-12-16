import type { Metadata } from "next";
import { RiskOverview } from "@/features/risk/risk-overview";

export const metadata: Metadata = { title: "Risk monitoring" };

export default function RiskPage() {
  return <RiskOverview />;
}
