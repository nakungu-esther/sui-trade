import type { Metadata } from "next";
import { BusinessCurrencyView } from "@/features/currency/business-currency-view";

export const metadata: Metadata = { title: "Currencies" };

export default async function BusinessCurrenciesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BusinessCurrencyView businessId={id} />;
}
