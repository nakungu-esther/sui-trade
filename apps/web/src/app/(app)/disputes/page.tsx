import type { Metadata } from "next";
import { DisputesView } from "@/features/disputes/disputes-view";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Disputes" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DisputesPage({ searchParams }: { searchParams: SearchParams }) {
  const { paymentId } = pickFilters(await searchParams, ["paymentId"]);
  return <DisputesView initialPaymentId={paymentId} />;
}
