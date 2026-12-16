import type { Metadata } from "next";
import { RefundsView } from "@/features/disputes/refunds-view";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Refunds" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RefundsPage({ searchParams }: { searchParams: SearchParams }) {
  const { paymentId, disputeId } = pickFilters(await searchParams, ["paymentId", "disputeId"]);
  return <RefundsView initialPaymentId={paymentId} disputeId={disputeId} />;
}
