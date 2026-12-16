"use client";

import type { BusinessProfile } from "@suitrade/types";
import { businessRoleLabels } from "@suitrade/shared";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { BusinessNav } from "./business-nav";
import { PageError, PageSkeleton } from "./states";
import { VerificationBadge } from "./verification-badge";

export function BusinessProfileView({ businessId }: { businessId: string }) {
  const business = useQuery({
    queryKey: ["business", businessId],
    queryFn: () => api<{ business: BusinessProfile }>(`/api/businesses/${businessId}`),
  });
  const profile = business.data?.business;
  const canEdit = profile?.viewerRole === "OWNER" || profile?.viewerRole === "ADMINISTRATOR";

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Business</p>
      <h1 className="mt-2 font-serif text-4xl">{profile?.businessName ?? "Business profile"}</h1>
      <BusinessNav businessId={businessId} />
      <div className="mt-6">
        {business.isLoading ? <PageSkeleton /> : null}
        {business.isError ? (
          <PageError message={business.error instanceof ApiError ? business.error.message : "This business could not be loaded"} />
        ) : null}
        {profile ? (
          <Card className="divide-y divide-border">
            <Row label="Your role" value={businessRoleLabels[profile.viewerRole]} />
            <Row label="Registration number" value={profile.registrationNumber ?? "Not provided"} />
            <Row label="Type" value={profile.businessType} />
            <Row label="Country" value={profile.country} />
            <Row label="Address" value={profile.businessAddress ?? "Not provided"} />
            <Row label="Contact email" value={profile.contactEmail ?? "Not provided"} />
            <Row label="Contact phone" value={profile.contactPhone ?? "Not provided"} />
            <Row label="Website" value={profile.website ?? "Not provided"} />
            <Row label="Description" value={profile.description ?? "Not provided"} />
            <div className="flex items-center justify-between gap-4 px-5 py-4">
              <div>
                <p className="text-sm text-muted-foreground">Verification</p>
                <p className="mt-1 text-sm">Only a reviewer&apos;s approval verifies a business. Submitting does not.</p>
              </div>
              <VerificationBadge status={profile.verificationStatus} />
            </div>
          </Card>
        ) : null}
        {canEdit ? (
          <Button asChild className="mt-4">
            <Link href={`/businesses/${businessId}/edit`}>Edit details</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-5 py-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm">{value}</p>
    </div>
  );
}
