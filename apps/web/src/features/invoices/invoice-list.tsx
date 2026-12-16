"use client";

import type { InvoiceStatus } from "@suitrade/shared";
import type { InvoiceRecord } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { invoiceStatusLabel, InvoiceStatusBadge } from "./invoice-status";

type Page = { invoices: InvoiceRecord[]; page: number; limit: number; total: number };

const statuses = ["", "DRAFT", "ISSUED", "EXPIRED", "CANCELLED", "PARTIALLY_PAID", "PAID"];

export function InvoiceList() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const invoices = useQuery({
    queryKey: ["invoices", q, status, page],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: "20" });
      if (q) params.set("q", q);
      if (status) params.set("status", status);
      return api<Page>(`/api/invoices?${params.toString()}`);
    },
  });
  const totalPages = Math.max(1, Math.ceil((invoices.data?.total ?? 0) / 20));

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Invoices</p>
          <h1 className="mt-2 font-serif text-4xl">Invoices</h1>
        </div>
        <Button asChild>
          <Link href="/invoices/new">Create invoice</Link>
        </Button>
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        <Input
          placeholder="Search invoice number or buyer"
          aria-label="Search invoices by number or buyer"
          value={q}
          onChange={(event) => {
            setPage(1);
            setQ(event.target.value);
          }}
        />
        <select
          aria-label="Filter by status"
          className="h-10 rounded-md border border-border bg-card px-3 text-sm"
          value={status}
          onChange={(event) => {
            setPage(1);
            setStatus(event.target.value);
          }}
        >
          {statuses.map((value) => (
            <option key={value || "all"} value={value}>
              {value ? invoiceStatusLabel(value as InvoiceStatus) : "All statuses"}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-4">
        {invoices.isLoading ? <p className="text-sm text-muted-foreground">Loading invoices</p> : null}
        {invoices.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {invoices.error instanceof ApiError ? invoices.error.message : "Invoices could not be loaded"}
          </p>
        ) : null}
        <div className="grid gap-3">
          {invoices.data?.invoices.map((invoice) => (
            <Link key={invoice.id} href={`/invoices/${invoice.id}`}>
              <Card className="flex flex-wrap items-center justify-between gap-3 p-5 hover:bg-muted">
                <div>
                  <p className="font-medium">{invoice.invoiceNumber}</p>
                  <p className="text-sm text-muted-foreground">
                    {invoice.buyerName} · {invoice.businessName}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-sm">
                    {invoice.totalAmount} {invoice.currency}
                  </span>
                  <InvoiceStatusBadge status={invoice.status} />
                </div>
              </Card>
            </Link>
          ))}
        </div>
        {invoices.data && invoices.data.total === 0 ? <p className="mt-4 text-sm text-muted-foreground">No invoices match this view.</p> : null}
        <div className="mt-4 flex items-center gap-3">
          <Button type="button" variant="outline" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {page} of {totalPages}
          </span>
          <Button type="button" variant="outline" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)}>
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
