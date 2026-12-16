import type { Metadata } from "next";
import { RulesView } from "@/features/risk/rules-view";

export const metadata: Metadata = { title: "Monitoring rules" };

export default function RiskRulesPage() {
  return <RulesView />;
}
