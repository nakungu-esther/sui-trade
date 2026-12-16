import type { Metadata } from "next";
import { EmptyModule } from "@/components/shell/empty-module";

export const metadata: Metadata = { title: "Reports" };

export default function ReportsPage() {
  return (
    <EmptyModule
      eyebrow="Phase 4"
      title="Reports"
      description="Payment, invoice, settlement, and reconciliation exports will be generated from recorded activity. This page will not display sample financial figures."
    />
  );
}
