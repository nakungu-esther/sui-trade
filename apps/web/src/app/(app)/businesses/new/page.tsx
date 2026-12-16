import type { Metadata } from "next";
import { BusinessForm } from "@/features/businesses/business-form";

export const metadata: Metadata = { title: "Register a business" };

export default function NewBusinessPage() {
  return (
    <div className="mx-auto max-w-3xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Businesses</p>
      <h1 className="mt-2 font-serif text-4xl">Register a business</h1>
      <p className="mt-3 text-sm text-muted-foreground">You become the owner. The business starts unverified.</p>
      <BusinessForm mode="create" />
    </div>
  );
}
