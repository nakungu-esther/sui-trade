import type { Metadata } from "next";
import { DisputeReportView } from "@/features/disputes/admin-views";

export const metadata: Metadata = { title: "Dispute report" };

export default function DisputeReportPage() {
  return <DisputeReportView />;
}
