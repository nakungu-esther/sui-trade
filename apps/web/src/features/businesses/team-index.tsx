"use client";

import type { BusinessProfile } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ApiError, api } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { PageError, PageSkeleton } from "./states";

export function TeamIndex() {
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => api<{ businesses: BusinessProfile[] }>("/api/businesses/me"),
  });

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Team</p>
      <h1 className="mt-2 font-serif text-4xl">Choose a business</h1>
      <p className="mt-3 text-sm text-muted-foreground">Invitations and role changes stay inside the selected business.</p>
      <div className="mt-6">
        {businesses.isLoading ? <PageSkeleton /> : null}
        {businesses.isError ? (
          <PageError message={businesses.error instanceof ApiError ? businesses.error.message : "Businesses could not be loaded"} />
        ) : null}
        <div className="grid gap-3">
          {businesses.data?.businesses.map((business) => (
            <Link key={business.id} href={`/businesses/${business.id}/team`}>
              <Card className="p-5 hover:bg-muted">
                <p className="font-medium">{business.businessName}</p>
                <p className="mt-1 text-sm text-muted-foreground">Open team management</p>
              </Card>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
