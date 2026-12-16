import type { Metadata } from "next";
import { RefundDetailView } from "@/features/disputes/refunds-view";

export const metadata: Metadata = { title: "Refund" };

export default async function RefundPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RefundDetailView refundId={id} />;
}
