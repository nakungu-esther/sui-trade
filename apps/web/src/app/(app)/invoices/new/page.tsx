import type { Metadata } from "next";
import { InvoiceForm } from "@/features/invoices/invoice-form";

export const metadata: Metadata = { title: "Create invoice" };

export default function NewInvoicePage() {
  return (
    <div className="mx-auto max-w-4xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Invoices</p>
      <h1 className="mt-2 font-serif text-4xl">Create invoice</h1>
      <p className="mt-3 text-sm text-muted-foreground">Totals are calculated by the server when the draft is saved.</p>
      <InvoiceForm />
    </div>
  );
}
