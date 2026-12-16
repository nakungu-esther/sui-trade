import type { Metadata } from "next";
import { DisputeDetailView } from "@/features/disputes/disputes-view";

export const metadata: Metadata = { title: "Dispute" };

export default async function DisputePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DisputeDetailView disputeId={id} />;
}
