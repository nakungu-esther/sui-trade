import type { Metadata } from "next";
import { RefundMonitorView } from "@/features/disputes/admin-views";
import { pickFilters } from "@/features/risk/search-params";

export const metadata: Metadata = { title: "Refund monitoring" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RefundMonitorPage({ searchParams }: { searchParams: SearchParams }) {
  return <RefundMonitorView initial={pickFilters(await searchParams, ["status", "awaitingPlatformApproval", "reference", "businessId", "from", "to"])} />;
}
