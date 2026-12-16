import type { Metadata } from "next";
import { ExchangeRateView } from "@/features/currency/exchange-rate-view";

export const metadata: Metadata = { title: "Exchange rates" };

export default function ExchangeRatesPage() {
  return <ExchangeRateView />;
}
