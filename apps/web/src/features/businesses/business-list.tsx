"use client";

import type { BusinessProfile } from "@suitrade/types";
import { businessRoleLabels } from "@suitrade/shared";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ApiError, api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageError, PageSkeleton } from "./states";
import { VerificationBadge } from "./verification-badge";

export function BusinessList() {
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => api<{ businesses: BusinessProfile[] }>("/api/businesses/me"),
  });

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Businesses</p>
          <h1 className="mt-2 font-serif text-4xl">Your businesses</h1>
        </div>
        <Button asChild>
          <Link href="/businesses/new">Register a business</Link>
        </Button>
      </div>
      <div className="mt-6">
        {businesses.isLoading ? <PageSkeleton /> : null}
        {businesses.isError ? (
          <PageError message={businesses.error instanceof ApiError ? businesses.error.message : "Businesses could not be loaded"} />
        ) : null}
        {businesses.data?.businesses.length === 0 ? (
          <Card className="p-6">
            <p className="text-sm text-muted-foreground">No business is linked to this account yet.</p>
          </Card>
        ) : null}
        <div className="grid gap-4">
          {businesses.data?.businesses.map((business) => (
            <Link key={business.id} href={`/businesses/${business.id}`} className="block">
              <Card className="flex flex-wrap items-center justify-between gap-4 p-5 hover:bg-muted">
                <div>
                  <p className="font-medium">{business.businessName}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {business.country} · {business.businessType}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Badge>{businessRoleLabels[business.viewerRole]}</Badge>
                  <VerificationBadge status={business.verificationStatus} />
                </div>
              </Card>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
