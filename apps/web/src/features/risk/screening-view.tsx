"use client";

import { screeningOutcomes } from "@suitrade/shared";
import type { ScreeningResultRecord } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { FilterBar, RiskPage, SimulatedTag, StatusBadge, errorText, formatDate, selectClass, toQuery, type Filters } from "./common";

export function ScreeningView({ initial }: { initial: Filters }) {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<Filters>(initial);
  const [businessId, setBusinessId] = useState("");
  const [wallet, setWallet] = useState({ walletAddress: "", network: "testnet" });
  const [review, setReview] = useState<{ id: string; decision: "CONFIRMED_MATCH" | "FALSE_POSITIVE"; reason: string } | null>(null);
  const query = toQuery(filters);
  const results = useQuery({
    queryKey: ["risk", "screening", query],
    queryFn: () => api<{ results: ScreeningResultRecord[] }>(`/api/admin/screening/results?${query}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["risk"] });
  const screenBusiness = useMutation({
    mutationFn: () => api(`/api/admin/screening/businesses/${businessId.trim()}`, { method: "POST", body: "{}" }),
    onSuccess: async () => {
      toast.success("Business and beneficial owners screened");
      await refresh();
    },
    onError: (error) => toast.error(errorText(error, "Screening failed")),
  });
  const screenWallet = useMutation({
    mutationFn: () => api("/api/admin/screening/wallets", { method: "POST", body: JSON.stringify(wallet) }),
    onSuccess: async () => {
      toast.success("Wallet screened");
      await refresh();
    },
    onError: (error) => toast.error(errorText(error, "Screening failed")),
  });
  const decide = useMutation({
    mutationFn: () => api(`/api/admin/screening/results/${review?.id}/review`, { method: "POST", body: JSON.stringify({ decision: review?.decision, reason: review?.reason }) }),
    onSuccess: async () => {
      setReview(null);
      toast.success("Decision recorded. It cannot be changed; screen again for a new result.");
      await refresh();
    },
    onError: (error) => toast.error(errorText(error, "The decision could not be recorded")),
  });

  return (
    <RiskPage title="Screening results">
      <Card className="p-5 text-sm">
        <p>
          Screening results are shown as the provider returned them. A provider can report only a <strong>potential</strong> match;
          only a reviewer can confirm one. Unavailable or inconclusive results are never treated as clear. SuiTrade does not keep
          its own sanctions list, and no real screening provider is connected: results marked SIMULATED come from the development mock.
        </p>
      </Card>
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="space-y-2 p-5">
          <h2 className="font-medium">Screen a business</h2>
          <Label htmlFor="screen-business">Business id</Label>
          <Input id="screen-business" value={businessId} onChange={(event) => setBusinessId(event.target.value)} />
          <Button disabled={!businessId.trim() || screenBusiness.isPending} onClick={() => screenBusiness.mutate()}>Screen business and owners</Button>
        </Card>
        <Card className="space-y-2 p-5">
          <h2 className="font-medium">Screen a wallet</h2>
          <Label htmlFor="screen-wallet">Sui address</Label>
          <Input id="screen-wallet" placeholder="0x…" value={wallet.walletAddress} onChange={(event) => setWallet({ ...wallet, walletAddress: event.target.value.trim() })} />
          <select aria-label="Network" className={selectClass} value={wallet.network} onChange={(event) => setWallet({ ...wallet, network: event.target.value })}>
            <option value="testnet">testnet</option>
            <option value="devnet">devnet</option>
            <option value="mainnet">mainnet</option>
          </select>
          <Button disabled={!wallet.walletAddress || screenWallet.isPending} onClick={() => screenWallet.mutate()}>Screen wallet</Button>
        </Card>
      </div>
      <FilterBar
        filters={filters}
        onChange={setFilters}
        fields={[
          { key: "outcome", label: "Outcome", type: "select", options: screeningOutcomes },
          { key: "pendingReview", label: "Needs review", type: "select", options: ["true"] },
          { key: "businessId", label: "Business id", type: "text" },
          { key: "from", label: "From", type: "date" },
          { key: "to", label: "To", type: "date" },
        ]}
      />
      {results.isLoading ? <PageSkeleton /> : null}
      {results.isError ? <PageError message={errorText(results.error, "Screening results could not be loaded")} /> : null}
      {results.data?.results.length === 0 ? <p className="text-sm text-muted-foreground">No screening results match these filters.</p> : null}
      <div className="space-y-3">
        {results.data?.results.map((row) => (
          <Card key={row.id} className="p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={row.outcome} />
              <SimulatedTag simulated={row.simulated} />
              <span className="font-medium">{row.subjectType.replaceAll("_", " ")}: {row.subjectLabel}</span>
              <span className="text-muted-foreground">{row.checkType.replaceAll("_", " ")} · {row.businessName ?? "No business"} · {formatDate(row.screenedAt)}</span>
            </div>
            <p className="mt-1">{row.summary}. Provider {row.provider}, reference {row.providerReference ?? "none"}.</p>
            {row.reviewDecision ? (
              <p className="mt-1 text-muted-foreground">Reviewed: {row.reviewDecision.replaceAll("_", " ")} by {row.reviewedBy?.fullName ?? "a reviewer"} — {row.reviewReason}</p>
            ) : row.outcome === "POTENTIAL_MATCH" || row.outcome === "INCONCLUSIVE" ? (
              review?.id === row.id ? (
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <select aria-label="Decision" className={selectClass} value={review.decision} onChange={(event) => setReview({ ...review, decision: event.target.value as "CONFIRMED_MATCH" | "FALSE_POSITIVE" })}>
                    <option value="FALSE_POSITIVE">False positive</option>
                    <option value="CONFIRMED_MATCH">Confirmed match</option>
                  </select>
                  <Input aria-label="Reason" placeholder="Reason (at least 10 characters)" value={review.reason} onChange={(event) => setReview({ ...review, reason: event.target.value })} />
                  <Button disabled={review.reason.trim().length < 10 || decide.isPending} onClick={() => decide.mutate()}>Record</Button>
                </div>
              ) : (
                <Button variant="outline" className="mt-2" onClick={() => setReview({ id: row.id, decision: "FALSE_POSITIVE", reason: "" })}>Record a review decision</Button>
              )
            ) : null}
          </Card>
        ))}
      </div>
    </RiskPage>
  );
}
