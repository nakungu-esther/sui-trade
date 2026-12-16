"use client";

import type { CurrencyInfo } from "@suitrade/shared";
import type { CurrencySummary, ExchangeProviderInfo, ExchangeQuoteRecord, ExchangeRateEntry } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BusinessNav } from "@/features/businesses/business-nav";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { QuoteStatusBadge, SimulatedBadge } from "./quote-status";

function message(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function BusinessCurrencyView({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const currencies = useQuery({
    queryKey: ["currencies"],
    queryFn: () => api<{ currencies: CurrencyInfo[] }>("/api/currencies"),
    staleTime: 5 * 60_000,
  });
  const provider = useQuery({
    queryKey: ["exchange-rates", "provider"],
    queryFn: () => api<{ provider: ExchangeProviderInfo; rates: ExchangeRateEntry[] }>("/api/exchange-rates?limit=1"),
  });
  const summary = useQuery({
    queryKey: ["currency-summary", businessId],
    queryFn: () => api<{ summary: CurrencySummary }>(`/api/businesses/${businessId}/currency-summary`),
    retry: false,
  });
  const quotes = useQuery({
    queryKey: ["exchange-quotes", businessId],
    queryFn: () => api<{ quotes: ExchangeQuoteRecord[] }>(`/api/businesses/${businessId}/exchange-quotes?limit=25`),
  });

  const [sourceCurrency, setSourceCurrency] = useState("USD");
  const [targetCurrency, setTargetCurrency] = useState("UGX");
  const [sourceAmount, setSourceAmount] = useState("100.00");
  const [latest, setLatest] = useState<ExchangeQuoteRecord | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<{ quote: ExchangeQuoteRecord }>("/api/exchange-quotes", {
        method: "POST",
        // A new key per request: retrying the same request returns the same quote instead of a second one.
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ businessId, sourceCurrency, targetCurrency, sourceAmount }),
      }),
    onSuccess: async (result) => {
      setLatest(result.quote);
      await queryClient.invalidateQueries({ queryKey: ["exchange-quotes", businessId] });
    },
  });

  const available = provider.data?.provider.available ?? false;
  const options = currencies.data?.currencies ?? [];

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Currencies</p>
      <h1 className="mt-2 font-serif text-4xl">Currencies and exchange quotes</h1>
      <BusinessNav businessId={businessId} />

      <div className="mt-6 space-y-6">
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif text-2xl">Quote preview</h2>
            {provider.data ? <SimulatedBadge simulated={provider.data.provider.simulated} /> : null}
          </div>
          {provider.data ? (
            <p className="mt-2 text-sm text-muted-foreground">
              Rate source: <span className="font-medium text-foreground">{provider.data.provider.name}</span>.{" "}
              {provider.data.provider.detail}
            </p>
          ) : null}
          {provider.data && !available ? (
            <p role="status" className="mt-3 rounded-md border border-border bg-muted px-4 py-3 text-sm">
              Currency conversion is unavailable because no exchange-rate provider is configured. Payment options that
              need a conversion stay disabled; SuiTrade never assumes a one-to-one rate.
            </p>
          ) : null}
          <form className="mt-4 grid gap-4 md:grid-cols-4" onSubmit={submit}>
            <div className="space-y-2">
              <Label htmlFor="quote-amount">Amount</Label>
              <Input id="quote-amount" inputMode="decimal" value={sourceAmount} onChange={(event) => setSourceAmount(event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="quote-source">From</Label>
              <select id="quote-source" className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm" value={sourceCurrency} onChange={(event) => setSourceCurrency(event.target.value)}>
                {options.map((currency) => (
                  <option key={currency.code} value={currency.code}>
                    {currency.code} · {currency.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="quote-target">To</Label>
              <select id="quote-target" className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm" value={targetCurrency} onChange={(event) => setTargetCurrency(event.target.value)}>
                {options.map((currency) => (
                  <option key={currency.code} value={currency.code}>
                    {currency.code} · {currency.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <Button type="submit" className="w-full" disabled={!available || create.isPending || sourceCurrency === targetCurrency}>
                {create.isPending ? "Quoting…" : "Get quote"}
              </Button>
            </div>
          </form>
          {create.isError ? <div className="mt-4"><PageError message={message(create.error, "The quote could not be created")} /></div> : null}
          {latest ? <QuoteDetails quote={latest} /> : null}
        </Card>

        <Card className="p-5">
          <h2 className="font-serif text-2xl">Totals by currency</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Each currency is shown separately. Amounts in different currencies are never added together.
          </p>
          {summary.isLoading ? <PageSkeleton /> : null}
          {summary.isError ? <div className="mt-3"><PageError message={message(summary.error, "The summary could not be loaded")} /></div> : null}
          {summary.data ? <SummaryTables summary={summary.data.summary} /> : null}
        </Card>

        <Card className="p-5">
          <h2 className="font-serif text-2xl">Recent quotes</h2>
          {quotes.isLoading ? <PageSkeleton /> : null}
          {quotes.isError ? <PageError message={message(quotes.error, "Quotes could not be loaded")} /> : null}
          {quotes.data?.quotes.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No quotes yet.</p> : null}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Created</th>
                  <th className="py-2 pr-3 font-medium">Purpose</th>
                  <th className="py-2 pr-3 font-medium">From</th>
                  <th className="py-2 pr-3 font-medium">To</th>
                  <th className="py-2 pr-3 font-medium">Rate</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {quotes.data?.quotes.map((quote) => (
                  <tr key={quote.id}>
                    <td className="py-2 pr-3">{new Date(quote.createdAt).toLocaleString()}</td>
                    <td className="py-2 pr-3">{quote.purpose}</td>
                    <td className="py-2 pr-3">{quote.sourceAmount} {quote.sourceCurrency}</td>
                    <td className="py-2 pr-3">{quote.totalAmount} {quote.targetCurrency}</td>
                    <td className="py-2 pr-3">
                      {quote.exchangeRate}
                      {quote.simulated ? <span className="ml-1 text-xs text-warning">(simulated)</span> : null}
                    </td>
                    <td className="py-2"><QuoteStatusBadge quote={quote} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}

function QuoteDetails({ quote }: { quote: ExchangeQuoteRecord }) {
  const rows: Array<[string, string]> = [
    ["You convert", `${quote.sourceAmount} ${quote.sourceCurrency}`],
    ["Exchange rate", `1 ${quote.sourceCurrency} = ${quote.exchangeRate} ${quote.targetCurrency}`],
    ["Converted amount", `${quote.targetAmount} ${quote.targetCurrency}`],
    ["Fee", `${quote.feeAmount} ${quote.targetCurrency} (${(quote.feeBasisPoints / 100).toFixed(2)}%)`],
    ["Total", `${quote.totalAmount} ${quote.targetCurrency}`],
    ["Rate source", `${quote.provider}, effective ${new Date(quote.rateEffectiveAt).toLocaleString()}`],
    ["Valid until", new Date(quote.expiresAt).toLocaleString()],
  ];
  return (
    <div className="mt-5 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">Quote {quote.id.slice(0, 8)}</h3>
        <QuoteStatusBadge quote={quote} />
        <SimulatedBadge simulated={quote.simulated} />
      </div>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">
        This is a preview. The amounts are calculated and stored by the server and cannot be edited. A payment or payout
        creates its own quote and re-checks it before use; an expired quote is never reused.
      </p>
    </div>
  );
}

function SummaryTables({ summary }: { summary: CurrencySummary }) {
  return (
    <div className="mt-4 grid gap-6 md:grid-cols-2">
      <MiniTable title="Invoices" empty="No invoices." headers={["Currency", "Status", "Count", "Total"]} rows={summary.invoices.map((row) => [row.currency, row.status, String(row.count), row.amount])} />
      <MiniTable title="Confirmed payments" empty="No confirmed payments." headers={["Asset", "Network", "Count", "Amount"]} rows={summary.payments.map((row) => [row.asset, row.network, String(row.count), row.amount])} />
      <MiniTable title="Settlements" empty="No settlements. No payout partner is connected." headers={["Currency", "Status", "Count", "Amount"]} rows={summary.settlements.map((row) => [row.currency, row.status, String(row.count), row.amount])} />
      <div>
        <h3 className="font-medium">Quotes</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {summary.quotes.length === 0 ? <p className="text-sm text-muted-foreground">No quotes.</p> : null}
          {summary.quotes.map((row) => (
            <Badge key={row.status}>{row.status}: {row.count}</Badge>
          ))}
        </div>
      </div>
    </div>
  );
}

function MiniTable({ title, empty, headers, rows }: { title: string; empty: string; headers: string[]; rows: string[][] }) {
  return (
    <div>
      <h3 className="font-medium">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <table className="mt-2 w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>{headers.map((header) => <th key={header} className="py-1 pr-2 font-medium">{header}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.join("|")}>{row.map((cell, index) => <td key={index} className="py-1 pr-2">{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
