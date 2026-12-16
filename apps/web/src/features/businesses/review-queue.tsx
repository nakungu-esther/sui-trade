"use client";

import type { AuthSession, BusinessVerificationState } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ApiError, api } from "@/lib/api";
import { Card } from "@/components/ui/card";
import { PageError, PageSkeleton } from "./states";
import { VerificationBadge } from "./verification-badge";

type Review = { id: string; businessId: string; businessName: string; country: string; status: BusinessVerificationState; createdAt: string };

export function ReviewQueue() {
  const session = useQuery({ queryKey: ["me"], queryFn: () => api<AuthSession>("/api/auth/me") });
  const reviews = useQuery({
    queryKey: ["reviews"],
    queryFn: () => api<{ reviews: Review[] }>("/api/verifications"),
    enabled: session.data?.user.platformRole === "PLATFORM_ADMIN",
  });

  if (session.data && session.data.user.platformRole !== "PLATFORM_ADMIN") {
    return <PageError message="Verification review is limited to platform administrators." />;
  }

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Review</p>
      <h1 className="mt-2 font-serif text-4xl">Verification queue</h1>
      <div className="mt-6">
        {reviews.isLoading ? <PageSkeleton /> : null}
        {reviews.isError ? (
          <PageError message={reviews.error instanceof ApiError ? reviews.error.message : "Reviews could not be loaded"} />
        ) : null}
        {reviews.data?.reviews.length === 0 ? <p className="text-sm text-muted-foreground">No verification is waiting.</p> : null}
        <div className="grid gap-3">
          {reviews.data?.reviews.map((review) => (
            <Link key={review.id} href={`/businesses/${review.businessId}/verification`}>
              <Card className="p-5 hover:bg-muted">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-medium">{review.businessName}</p>
                  <VerificationBadge status={review.status} />
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {review.country} · submitted {new Date(review.createdAt).toLocaleString()}
                </p>
              </Card>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
