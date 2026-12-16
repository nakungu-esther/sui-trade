import type { Metadata } from "next";
import { BusinessEdit } from "@/features/businesses/business-edit";

export const metadata: Metadata = { title: "Edit business" };

export default async function EditBusinessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BusinessEdit businessId={id} />;
}
