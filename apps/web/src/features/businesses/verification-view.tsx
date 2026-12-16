"use client";

import { documentCategoryLabels } from "@suitrade/shared";
import type { DocumentCategory } from "@suitrade/shared";
import type { AuthSession, OnboardingStatus, VerificationProfile } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { BusinessNav } from "./business-nav";
import { PageError, PageSkeleton } from "./states";
import { VerificationBadge } from "./verification-badge";

type Decision = { kind: "start-review" } | { kind: "approve" } | { kind: "reject"; reason: string } | { kind: "request-information"; message: string };

function Row({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[14rem_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm">{value || "Not provided"}</dd>
    </div>
  );
}

/** The reviewer's view of the onboarding data. Merchants manage the same data on the onboarding page. */
function ReviewerDetails({ businessId }: { businessId: string }) {
  const onboarding = useQuery({
    queryKey: ["onboarding", businessId],
    queryFn: () => api<{ onboarding: OnboardingStatus }>(`/api/onboarding/status?businessId=${businessId}`),
    select: (data) => data.onboarding,
  });
  const data = onboarding.data;
  if (!data) return null;
  const profile = data.profile;
  return (
    <>
      <Card className="p-5">
        <h2 className="font-medium">Business details</h2>
        <dl className="mt-3 divide-y">
          <Row label="Legal name" value={profile.legalName} />
          <Row label="Trading name" value={profile.tradingName} />
          <Row label="Registration number" value={profile.registrationNumber} />
          <Row label="Business type" value={profile.businessType} />
          <Row label="Industry" value={profile.industry} />
          <Row label="Country" value={profile.country} />
          <Row label="Operates in" value={profile.operatingCountries.join(", ")} />
          <Row label="Address" value={[profile.businessAddress, profile.city].filter(Boolean).join(", ")} />
          <Row label="Contact" value={[profile.contactEmail, profile.contactPhone].filter(Boolean).join(" · ")} />
          <Row label="Website" value={profile.website} />
          <Row label="Expected monthly volume" value={profile.expectedMonthlyVolume} />
          <Row label="Main activities" value={profile.mainActivities} />
        </dl>
      </Card>
      <Card className="p-5">
        <h2 className="font-medium">Owners, directors and signatories</h2>
        <ul className="mt-3 divide-y">
          {data.owners.map((owner) => (
            <li key={owner.id} className="py-2 text-sm">
              {owner.fullName} · {owner.roles.join(", ").toLowerCase()}
              {owner.ownershipBasisPoints !== null ? ` · ${(owner.ownershipBasisPoints / 100).toFixed(2)} %` : ""}
              {owner.isBeneficialOwner ? " · beneficial owner" : ""}
            </li>
          ))}
        </ul>
      </Card>
      <Card className="p-5">
        <h2 className="font-medium">Documents</h2>
        <ul className="mt-3 divide-y">
          {data.documents.map((document) => (
            <li key={document.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span className="flex items-center gap-2 text-sm">
                <FileText className="size-4 text-muted-foreground" aria-hidden />
                {documentCategoryLabels[document.category as DocumentCategory] ?? document.category} · {document.fileName}
                {document.scanStatus === "NOT_SCANNED" ? <Badge tone="warning">Not malware-scanned</Badge> : null}
              </span>
              <a
                className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                href={`/api/businesses/${businessId}/verification/documents/${document.id}/content`}
              >
                Download
              </a>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="space-y-2 p-5">
        <h2 className="font-medium">Automated checks</h2>
        {data.providerSessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No verification provider is configured. Identity and sanctions checks were not performed; this is a manual review.
          </p>
        ) : (
          data.providerSessions.map((session) => (
            <p key={session.id} className="text-sm">
              {session.simulated ? (
                <Badge tone="warning" className="mr-2">
                  Simulated, not a real verification
                </Badge>
              ) : null}
              {session.provider}: {session.status.replaceAll("_", " ").toLowerCase()}
              {session.resultSummary ? ` · ${session.resultSummary}` : ""}
            </p>
          ))
        )}
      </Card>
    </>
  );
}

export function VerificationView({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"reject" | "request-information" | null>(null);
  const [text, setText] = useState("");
  const session = useQuery({ queryKey: ["me"], queryFn: () => api<AuthSession>("/api/auth/me") });
  const verification = useQuery({
    queryKey: ["verification", businessId],
    queryFn: () => api<{ verification: VerificationProfile }>(`/api/businesses/${businessId}/verification`),
  });

  const decide = useMutation({
    mutationFn: (decision: Decision) =>
      api(`/api/businesses/${businessId}/verification/${decision.kind}`, {
        method: "POST",
        body:
          decision.kind === "reject"
            ? JSON.stringify({ reason: decision.reason })
            : decision.kind === "request-information"
              ? JSON.stringify({ message: decision.message })
              : undefined,
      }),
    onSuccess: async () => {
      setDialog(null);
      setText("");
      await queryClient.invalidateQueries({ queryKey: ["verification", businessId] });
      await queryClient.invalidateQueries({ queryKey: ["onboarding", businessId] });
      await queryClient.invalidateQueries({ queryKey: ["reviews"] });
      toast.success("Review saved");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "Review failed"),
  });

  const record = verification.data?.verification;
  const isPlatformAdmin = session.data?.user.platformRole === "PLATFORM_ADMIN";
  const reviewable = record?.status === "SUBMITTED" || record?.status === "UNDER_REVIEW";

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Verification</p>
      <h1 className="mt-2 font-serif text-4xl">Verification status</h1>
      <BusinessNav businessId={businessId} />
      <div className="mt-6 space-y-4">
        {verification.isLoading ? <PageSkeleton /> : null}
        {verification.isError ? (
          <PageError message={verification.error instanceof ApiError ? verification.error.message : "Verification could not be loaded"} />
        ) : null}
        {record ? (
          <Card className="space-y-3 p-5">
            <div className="flex items-center gap-3">
              <VerificationBadge status={record.status} />
              {record.verified ? <span className="text-sm">Approved after manual review by SuiTrade Africa.</span> : null}
            </div>
            <p className="text-sm text-muted-foreground">
              Approval means a reviewer checked the submitted details. It is not a licence or regulatory approval.
            </p>
            {record.submission?.requestedInformation && record.status === "REQUIRES_MORE_INFORMATION" ? (
              <p className="text-sm text-warning">More information requested: {record.submission.requestedInformation}</p>
            ) : null}
            {record.submission?.rejectionReason && record.status === "REJECTED" ? (
              <p className="text-sm text-destructive">Rejection reason: {record.submission.rejectionReason}</p>
            ) : null}
            {record.submission?.reviewedAt ? (
              <p className="text-sm text-muted-foreground">Last review {new Date(record.submission.reviewedAt).toLocaleString()}</p>
            ) : null}
            <Link
              href={`/businesses/${businessId}/onboarding`}
              className="inline-block text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Open onboarding
            </Link>
          </Card>
        ) : null}
        {isPlatformAdmin && record && record.status !== "NOT_STARTED" ? <ReviewerDetails businessId={businessId} /> : null}
        {isPlatformAdmin && reviewable ? (
          <div className="flex flex-wrap gap-3">
            {record?.status === "SUBMITTED" ? (
              <Button type="button" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ kind: "start-review" })}>
                Start review
              </Button>
            ) : null}
            <Button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ kind: "approve" })}>
              Approve
            </Button>
            <Button type="button" variant="outline" onClick={() => setDialog("request-information")}>
              Request more information
            </Button>
            <Button type="button" variant="outline" onClick={() => setDialog("reject")}>
              Reject
            </Button>
          </div>
        ) : null}
      </div>
      <Dialog open={dialog !== null} onOpenChange={(open) => (open ? null : setDialog(null))}>
        <DialogContent>
          <DialogTitle>{dialog === "reject" ? "Reject verification" : "Request more information"}</DialogTitle>
          <DialogDescription>
            {dialog === "reject"
              ? "The business will see this reason. It stays unverified and can start a new submission."
              : "The business will see this message and can update its details and documents, then resubmit."}
          </DialogDescription>
          <Label htmlFor="review-text" className="mt-4">
            {dialog === "reject" ? "Reason" : "What is needed"}
          </Label>
          <textarea
            id="review-text"
            className="mt-2 min-h-24 w-full rounded-md border bg-card px-3 py-2 text-sm"
            maxLength={dialog === "reject" ? 500 : 1000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            className="mt-4"
            variant={dialog === "reject" ? "destructive" : "default"}
            type="button"
            disabled={text.trim().length < 5 || decide.isPending}
            onClick={() =>
              decide.mutate(
                dialog === "reject" ? { kind: "reject", reason: text.trim() } : { kind: "request-information", message: text.trim() },
              )
            }
          >
            {dialog === "reject" ? "Confirm rejection" : "Send request"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
