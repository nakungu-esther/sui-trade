"use client";

import type { PublicInvoice } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { ApiError, api } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatInvoiceDate, InvoiceStatusBadge } from "./invoice-status";

export function PublicInvoiceView({ token }: { token: string }) {
  const invoice = useQuery({
    queryKey: ["public-invoice", token],
    queryFn: () => api<{ invoice: PublicInvoice }>(`/api/invoices/public/${token}`),
    retry: false,
  });
  const record = invoice.data?.invoice;

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-10 sm:py-14">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">SuiTrade Africa</p>

      {invoice.isLoading ? (
        <div className="mt-6 space-y-4" aria-busy="true">
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-96" />
        </div>
      ) : null}

      {invoice.isError ? (
        <Card className="mt-6 p-6">
          <h1 className="font-serif text-2xl">This invoice link is not available</h1>
          <p role="alert" className="mt-2 text-sm text-muted-foreground">
            {invoice.error instanceof ApiError && invoice.error.status === 410
              ? "The link has expired. Ask the business that sent it for a new link."
              : "The link may be incorrect or may have been replaced. Ask the business that sent it for a new link."}
          </p>
        </Card>
      ) : null}

      {record ? (
        <>
          <div
            role="note"
            className="mt-6 flex gap-3 rounded-lg border border-warning/30 bg-[#f8efd8] px-4 py-3 text-sm text-warning"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <span className="font-semibold">Online payment is not enabled yet.</span> This page is for viewing the invoice only.
              Do not send funds based on this page. Contact {record.businessName} to arrange payment.
            </p>
          </div>

          <Card className="mt-4 overflow-hidden">
            <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border px-6 py-6 sm:px-8">
              <div>
                <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Invoice</p>
                <h1 className="mt-1 font-serif text-3xl">{record.invoiceNumber}</h1>
              </div>
              <InvoiceStatusBadge status={record.status} />
            </header>

            <div className="grid gap-6 px-6 py-6 sm:grid-cols-3 sm:px-8">
              <div>
                <p className="text-xs uppercase tracking-[0.12em] text-muted-foreground">From</p>
                <p className="mt-1 font-medium">{record.businessName}</p>
                <p className="text-sm text-muted-foreground">{record.businessCountry}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Bill to</p>
                <p className="mt-1 font-medium">{record.buyerName}</p>
                {record.buyerCompany ? <p className="text-sm text-muted-foreground">{record.buyerCompany}</p> : null}
              </div>
              <dl className="text-sm">
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Issue date</dt>
                  <dd className="sm:mt-1">{formatInvoiceDate(record.issueDate)}</dd>
                </div>
                <div className="mt-2 flex justify-between gap-3 sm:block">
                  <dt className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Due date</dt>
                  <dd className="font-medium sm:mt-1">{formatInvoiceDate(record.dueDate)}</dd>
                </div>
              </dl>
            </div>

            <div className="overflow-x-auto border-t border-border">
              <table className="w-full min-w-[32rem] text-sm">
                <caption className="sr-only">Invoice items</caption>
                <thead className="bg-muted/60 text-left text-xs uppercase tracking-[0.08em] text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-6 py-3 font-medium sm:px-8">Description</th>
                    <th scope="col" className="px-3 py-3 text-right font-medium">Qty</th>
                    <th scope="col" className="px-3 py-3 text-right font-medium">Unit price</th>
                    <th scope="col" className="px-6 py-3 text-right font-medium sm:px-8">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {record.items.map((item, index) => (
                    <tr key={index}>
                      <td className="px-6 py-3 sm:px-8">{item.description}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{item.quantity}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{item.unitPrice}</td>
                      <td className="px-6 py-3 text-right tabular-nums sm:px-8">{item.lineTotal}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <dl className="ml-auto w-full max-w-xs space-y-2 border-t border-border px-6 py-5 text-sm sm:px-8">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd className="tabular-nums">{record.subtotal}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Tax</dt>
                <dd className="tabular-nums">{record.tax}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Discount</dt>
                <dd className="tabular-nums">−{record.discount}</dd>
              </div>
              <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
                <dt>Total due</dt>
                <dd className="tabular-nums">
                  {record.totalAmount} {record.currency}
                </dd>
              </div>
            </dl>

            {record.terms || record.notes ? (
              <div className="grid gap-4 border-t border-border px-6 py-5 text-sm sm:grid-cols-2 sm:px-8">
                {record.terms ? (
                  <div>
                    <p className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Payment terms</p>
                    <p className="mt-1 whitespace-pre-line">{record.terms}</p>
                  </div>
                ) : null}
                {record.notes ? (
                  <div>
                    <p className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Notes</p>
                    <p className="mt-1 whitespace-pre-line">{record.notes}</p>
                  </div>
                ) : null}
              </div>
            ) : null}
          </Card>
          <p className="mt-4 text-center text-xs text-muted-foreground">Invoice shared through SuiTrade Africa.</p>
        </>
      ) : null}
    </main>
  );
}
