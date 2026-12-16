import type { Metadata } from "next";
import { InvoiceEdit } from "@/features/invoices/invoice-edit";

export const metadata: Metadata = { title: "Edit invoice" };

export default async function EditInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InvoiceEdit invoiceId={id} />;
}
