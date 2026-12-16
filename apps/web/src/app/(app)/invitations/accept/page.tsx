import { Suspense } from "react";
import type { Metadata } from "next";
import { InvitationAccept } from "@/features/businesses/invitation-accept";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Accept invitation" };

export default function AcceptInvitationPage() {
  return (
    <Suspense fallback={<Skeleton className="h-48" />}>
      <InvitationAccept />
    </Suspense>
  );
}
