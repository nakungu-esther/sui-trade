import type { Metadata } from "next";
import { ApiMonitoringView } from "@/features/developers/monitoring";

export const metadata: Metadata = { title: "API monitoring" };

export default function ApiMonitoringPage() {
  return <ApiMonitoringView />;
}
