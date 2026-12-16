import type { Metadata } from "next";
import { AdminDisputeView } from "@/features/disputes/admin-views";

export const metadata: Metadata = { title: "Dispute review" };

export default async function AdminDisputePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AdminDisputeView disputeId={id} />;
}
