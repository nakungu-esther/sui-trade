"use client";

import type { InvoiceRecord } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "@/lib/api";
import { InvoiceForm } from "./invoice-form";

export function InvoiceEdit({ invoiceId }: { invoiceId: string }) {
  const invoice = useQuery({
    queryKey: ["invoice", invoiceId],
    queryFn: () => api<{ invoice: InvoiceRecord }>(`/api/invoices/${invoiceId}`),
  });
  const record = invoice.data?.invoice;
  return (
    <div className="mx-auto max-w-4xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Invoices</p>
      <h1 className="mt-2 font-serif text-4xl">Edit draft</h1>
      {invoice.isLoading ? <p className="mt-6 text-sm text-muted-foreground">Loading invoice</p> : null}
      {invoice.isError ? (
        <p className="mt-6 text-sm text-destructive">{invoice.error instanceof ApiError ? invoice.error.message : "This invoice could not be loaded"}</p>
      ) : null}
      {record && record.status !== "DRAFT" ? <p className="mt-6 text-sm">Only a draft invoice can be edited.</p> : null}
      {record && record.status === "DRAFT" ? <InvoiceForm invoice={record} /> : null}
    </div>
  );
}
