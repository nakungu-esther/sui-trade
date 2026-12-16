"use client";

import type { InvoiceRecord } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { formatInvoiceDate, InvoiceStatusBadge } from "./invoice-status";

/** The Clipboard API needs a secure context. Returns false when it is unavailable or refused. */
async function copyText(value: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export function InvoiceDetail({ invoiceId }: { invoiceId: string }) {
  const queryClient = useQueryClient();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const invoice = useQuery({
    queryKey: ["invoice", invoiceId],
    queryFn: () => api<{ invoice: InvoiceRecord }>(`/api/invoices/${invoiceId}`),
  });
  const record = invoice.data?.invoice;
  const refresh = async (next?: InvoiceRecord) => {
    if (next?.publicToken) sessionStorage.setItem(`invoice-token:${invoiceId}`, next.publicToken);
    await queryClient.invalidateQueries({ queryKey: ["invoice", invoiceId] });
    await queryClient.invalidateQueries({ queryKey: ["invoices"] });
  };
  const issue = useMutation({
    mutationFn: () => api<{ invoice: InvoiceRecord }>(`/api/invoices/${invoiceId}/issue`, { method: "POST" }),
    onSuccess: async (result) => {
      await refresh(result.invoice);
      toast.success("Invoice issued");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The invoice could not be issued"),
  });
  const cancel = useMutation({
    mutationFn: () => api<{ invoice: InvoiceRecord }>(`/api/invoices/${invoiceId}/cancel`, { method: "POST" }),
    onSuccess: async (result) => {
      setCancelOpen(false);
      await refresh(result.invoice);
      toast.success("Invoice cancelled");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The invoice could not be cancelled"),
  });
  const link = useMutation({
    mutationFn: () => api<{ invoice: InvoiceRecord }>(`/api/invoices/${invoiceId}/public-link`, { method: "POST" }),
    onSuccess: async (result) => {
      await refresh(result.invoice);
      if (result.invoice.publicUrl) {
        setShareUrl(result.invoice.publicUrl);
        const copied = await copyText(result.invoice.publicUrl);
        toast.success(copied ? "New public link copied. Previous links no longer work." : "New public link created. Copy it below.");
      }
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The link could not be copied"),
  });

  async function copyStoredLink() {
    const token = sessionStorage.getItem(`invoice-token:${invoiceId}`);
    if (!token) {
      link.mutate();
      return;
    }
    const url = `${window.location.origin}/invoices/public/${token}`;
    setShareUrl(url);
    toast.success((await copyText(url)) ? "Public link copied" : "Copy the public link below");
  }

  const canManage = record ? record.status === "DRAFT" || record.status === "ISSUED" : false;

  return (
    <div className="mx-auto max-w-4xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">
        <Link href="/invoices" className="hover:underline">
          Invoices
        </Link>
      </p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-serif text-4xl">{record?.invoiceNumber ?? "Invoice"}</h1>
          {record ? <InvoiceStatusBadge status={record.status} /> : null}
        </div>
        {record ? (
          <div className="flex flex-wrap gap-2">
            {record.status === "DRAFT" ? (
              <Button asChild variant="outline">
                <Link href={`/invoices/${invoiceId}/edit`}>Edit draft</Link>
              </Button>
            ) : null}
            {record.status !== "DRAFT" && record.status !== "CANCELLED" ? (
              <Button type="button" variant="outline" disabled={link.isPending} onClick={() => void copyStoredLink()}>
                <Copy className="h-4 w-4" aria-hidden="true" />
                Copy public link
              </Button>
            ) : null}
            {record.status === "DRAFT" ? (
              <Button type="button" disabled={issue.isPending} onClick={() => issue.mutate()}>
                {issue.isPending ? "Issuing" : "Issue invoice"}
              </Button>
            ) : null}
            {canManage ? (
              <Button type="button" variant="destructive" onClick={() => setCancelOpen(true)}>
                Cancel invoice
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {invoice.isLoading ? (
        <div className="mt-6 space-y-4" aria-busy="true">
          <Skeleton className="h-32" />
          <Skeleton className="h-64" />
        </div>
      ) : null}
      {invoice.isError ? (
        <p role="alert" className="mt-6 rounded-md border border-destructive/30 bg-[#f8e4e4] px-4 py-3 text-sm text-destructive">
          {invoice.error instanceof ApiError ? invoice.error.message : "This invoice could not be loaded"}
        </p>
      ) : null}

      {record ? (
        <div className="mt-6 space-y-4">
          {record.status === "DRAFT" ? (
            <p className="rounded-md border border-border bg-muted px-4 py-3 text-sm text-muted-foreground">
              This is a draft. Buyers cannot see it until it is issued. Only drafts can be edited.
            </p>
          ) : null}
          {record.status === "EXPIRED" ? (
            <p className="rounded-md border border-warning/30 bg-[#f8efd8] px-4 py-3 text-sm text-warning">
              The due date has passed. This invoice is expired and can no longer be changed.
            </p>
          ) : null}
          {shareUrl ? (
            <Card className="p-4">
              <label htmlFor="public-link" className="text-sm font-medium">
                Public link
              </label>
              <p className="mt-1 text-xs text-muted-foreground">
                Anyone with this link can view the invoice. It is shown only now; creating a new link replaces it.
              </p>
              <input
                id="public-link"
                readOnly
                value={shareUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-2 h-10 w-full rounded-md border border-border bg-card px-3 font-mono text-xs"
              />
            </Card>
          ) : null}

          <Card className="grid gap-6 p-5 sm:grid-cols-3">
            <div>
              <p className="text-xs uppercase tracking-[0.12em] text-muted-foreground">From</p>
              <p className="mt-1 text-sm font-medium">{record.businessName}</p>
            </div>
            <div className="text-sm">
              <p className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Bill to</p>
              <p className="mt-1 font-medium">{record.buyerName}</p>
              {record.buyerCompany ? <p>{record.buyerCompany}</p> : null}
              <p className="text-muted-foreground">{record.buyerEmail}</p>
              <p className="text-muted-foreground">
                {record.buyerCountry}
                {record.buyerAddress ? ` · ${record.buyerAddress}` : ""}
              </p>
            </div>
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Issue date</dt>
                <dd>{formatInvoiceDate(record.issueDate)}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-[0.12em] text-muted-foreground">Due date</dt>
                <dd className="font-medium">{formatInvoiceDate(record.dueDate)}</dd>
              </div>
            </dl>
          </Card>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] text-sm">
                <caption className="sr-only">Invoice items</caption>
                <thead className="bg-muted/60 text-left text-xs uppercase tracking-[0.08em] text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-5 py-3 font-medium">Description</th>
                    <th scope="col" className="px-3 py-3 text-right font-medium">Qty</th>
                    <th scope="col" className="px-3 py-3 text-right font-medium">Unit price</th>
                    <th scope="col" className="px-5 py-3 text-right font-medium">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {record.items.map((item) => (
                    <tr key={item.id}>
                      <td className="px-5 py-3">{item.description}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{item.quantity}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{item.unitPrice}</td>
                      <td className="px-5 py-3 text-right tabular-nums">{item.lineTotal}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="ml-auto w-full max-w-xs space-y-2 border-t border-border px-5 py-4 text-sm">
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
                <dt>Total</dt>
                <dd className="tabular-nums">
                  {record.totalAmount} {record.currency}
                </dd>
              </div>
            </dl>
          </Card>

          {record.terms || record.notes ? (
            <Card className="grid gap-4 p-5 text-sm sm:grid-cols-2">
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
            </Card>
          ) : null}
        </div>
      ) : null}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogTitle>Cancel invoice {record?.invoiceNumber}?</DialogTitle>
          <DialogDescription>
            The invoice can no longer be paid or edited, and its public link will show it as cancelled. This cannot be undone.
          </DialogDescription>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => setCancelOpen(false)}>
              Keep invoice
            </Button>
            <Button variant="destructive" type="button" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              {cancel.isPending ? "Cancelling" : "Cancel invoice"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
