"use client";

import type { BusinessProfile } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "@/lib/api";
import { BusinessForm } from "./business-form";
import { BusinessNav } from "./business-nav";
import { PageError, PageSkeleton } from "./states";

export function BusinessEdit({ businessId }: { businessId: string }) {
  const business = useQuery({
    queryKey: ["business", businessId],
    queryFn: () => api<{ business: BusinessProfile }>(`/api/businesses/${businessId}`),
  });
  const profile = business.data?.business;
  const canEdit = profile?.viewerRole === "OWNER" || profile?.viewerRole === "ADMINISTRATOR";

  return (
    <div className="mx-auto max-w-3xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Business</p>
      <h1 className="mt-2 font-serif text-4xl">Edit details</h1>
      <BusinessNav businessId={businessId} />
      <div className="mt-6">
        {business.isLoading ? <PageSkeleton /> : null}
        {business.isError ? (
          <PageError message={business.error instanceof ApiError ? business.error.message : "This business could not be loaded"} />
        ) : null}
        {profile && canEdit ? <BusinessForm mode="edit" business={profile} /> : null}
        {profile && !canEdit ? <PageError message="Only an owner or administrator can edit these details." /> : null}
      </div>
    </div>
  );
}
