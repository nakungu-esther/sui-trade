import type { Metadata } from "next";
import { VerificationView } from "@/features/businesses/verification-view";

export const metadata: Metadata = { title: "Verification" };

export default async function VerificationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <VerificationView businessId={id} />;
}
