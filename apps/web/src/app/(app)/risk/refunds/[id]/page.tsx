import type { Metadata } from "next";
import { AdminRefundView } from "@/features/disputes/admin-views";

export const metadata: Metadata = { title: "Refund review" };

export default async function AdminRefundPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AdminRefundView refundId={id} />;
}
