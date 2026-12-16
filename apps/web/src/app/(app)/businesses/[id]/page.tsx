import type { Metadata } from "next";
import { BusinessProfileView } from "@/features/businesses/business-profile";

export const metadata: Metadata = { title: "Business profile" };

export default async function BusinessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BusinessProfileView businessId={id} />;
}
