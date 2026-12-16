"use client";

import type { ExchangeQuoteRecord } from "@suitrade/types";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";

/** Seconds until the server-recorded expiry. Display only: the server decides whether a quote is usable. */
export function useSecondsLeft(expiresAt: string | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!expiresAt) return 0;
  return Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000));
}

export function QuoteStatusBadge({ quote }: { quote: ExchangeQuoteRecord }) {
  const secondsLeft = useSecondsLeft(quote.expiresAt);
  if (quote.status === "USED") return <Badge tone="success">Used</Badge>;
  if (quote.status === "CANCELLED") return <Badge tone="danger">Cancelled</Badge>;
  if (quote.status === "EXPIRED" || secondsLeft === 0) return <Badge>Expired</Badge>;
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, "0");
  return <Badge tone={secondsLeft < 60 ? "warning" : "success"}>Active · {minutes}:{seconds} left</Badge>;
}

export function SimulatedBadge({ simulated }: { simulated: boolean }) {
  return simulated ? <Badge tone="warning">Simulated rate, not a market rate</Badge> : null;
}
