import type { Metadata } from "next";
import { TeamView } from "@/features/businesses/team-view";

export const metadata: Metadata = { title: "Team" };

export default async function BusinessTeamPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TeamView businessId={id} />;
}
