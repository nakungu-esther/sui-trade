import type { Metadata } from "next";
import { EmptyModule } from "@/components/shell/empty-module";

export const metadata: Metadata = { title: "Invoices" };

export default function InvoicesPage() {
  return (
    <EmptyModule
      eyebrow="Phase 2"
      title="Invoices"
      description="Invoice drafts, numbering, and buyer payment links are not available yet. Amounts will be stored as integer minor units, and invoice numbers will be unique inside each business."
    />
  );
}
