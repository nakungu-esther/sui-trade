import type { Metadata } from "next";
import { DeveloperPortal } from "@/features/developers/portal";

export const metadata: Metadata = { title: "Developers" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function DevelopersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const business = typeof params.business === "string" ? params.business : undefined;
  const tab = typeof params.tab === "string" ? params.tab : undefined;
  return <DeveloperPortal initialBusinessId={business} initialTab={tab} />;
}
