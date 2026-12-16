"use client";

import type { ExchangeProviderInfo, ExchangeRateEntry } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { SimulatedBadge } from "./quote-status";

const statusTone = { ACTIVE: "success", EXPIRED: "neutral", REVOKED: "danger" } as const;

export function ExchangeRateView() {
  const [base, setBase] = useState("");
  const [quote, setQuote] = useState("");
  const params = new URLSearchParams({ limit: "100" });
  if (/^[A-Z]{3,10}$/.test(base)) params.set("base", base);
  if (/^[A-Z]{3,10}$/.test(quote)) params.set("quote", quote);
  const rates = useQuery({
    queryKey: ["exchange-rates", params.toString()],
    queryFn: () => api<{ provider: ExchangeProviderInfo; rates: ExchangeRateEntry[] }>(`/api/exchange-rates?${params.toString()}`),
  });

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Exchange rates</p>
      <h1 className="mt-2 font-serif text-4xl">Exchange-rate history</h1>
      <p className="mt-4 text-sm text-muted-foreground">
        Every rate used for a quote is recorded with its source and time. Recorded rates cannot be edited; a rate can only
        be revoked, and a revoked or expired rate is never used.
      </p>
      {rates.data ? (
        <Card className="mt-6 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-medium">Rate source: {rates.data.provider.name}</h2>
            <Badge tone={rates.data.provider.available ? "success" : "neutral"}>
              {rates.data.provider.available ? "Available" : "Unavailable"}
            </Badge>
            <SimulatedBadge simulated={rates.data.provider.simulated} />
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{rates.data.provider.detail}</p>
        </Card>
      ) : null}
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="rate-base">Base currency</Label>
          <Input id="rate-base" placeholder="USD" maxLength={10} value={base} onChange={(event) => setBase(event.target.value.toUpperCase())} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="rate-quote">Quote currency</Label>
          <Input id="rate-quote" placeholder="UGX" maxLength={10} value={quote} onChange={(event) => setQuote(event.target.value.toUpperCase())} />
        </div>
      </div>
      <div className="mt-6">
        {rates.isLoading ? <PageSkeleton /> : null}
        {rates.isError ? <PageError message={rates.error instanceof ApiError ? rates.error.message : "Rates could not be loaded"} /> : null}
        {rates.data?.rates.length === 0 ? <p className="text-sm text-muted-foreground">No rates have been recorded.</p> : null}
        {rates.data && rates.data.rates.length > 0 ? (
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Pair</th>
                  <th className="px-4 py-2 font-medium">Rate</th>
                  <th className="px-4 py-2 font-medium">Source</th>
                  <th className="px-4 py-2 font-medium">Effective</th>
                  <th className="px-4 py-2 font-medium">Expires</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rates.data.rates.map((rate) => (
                  <tr key={rate.id}>
                    <td className="px-4 py-2">{rate.baseCurrency}/{rate.quoteCurrency}</td>
                    <td className="px-4 py-2 font-mono">{rate.rate}</td>
                    <td className="px-4 py-2">
                      {rate.provider}
                      {rate.simulated ? <span className="ml-1 text-xs text-warning">(simulated, not a market rate)</span> : null}
                      {rate.sourceReference && !rate.simulated ? <span className="block text-xs text-muted-foreground">{rate.sourceReference}</span> : null}
                    </td>
                    <td className="px-4 py-2">{new Date(rate.effectiveAt).toLocaleString()}</td>
                    <td className="px-4 py-2">{new Date(rate.expiresAt).toLocaleString()}</td>
                    <td className="px-4 py-2">
                      <Badge tone={statusTone[rate.status]}>{rate.status}</Badge>
                      {rate.revocationReason ? <span className="block text-xs text-muted-foreground">{rate.revocationReason}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
