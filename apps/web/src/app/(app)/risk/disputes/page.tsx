import type { Metadata } from "next";
import { DisputeQueueView } from "@/features/disputes/admin-views";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Dispute queue" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DisputeQueuePage({ searchParams }: { searchParams: SearchParams }) {
  return <DisputeQueueView initial={pickFilters(await searchParams, ["status", "disputeType", "priority", "assignedToMe", "reference", "businessId", "from", "to"])} />;
}
