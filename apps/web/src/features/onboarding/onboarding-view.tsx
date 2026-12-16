"use client";

import {
  documentCategories,
  documentCategoryLabels,
  expectedMonthlyVolumeLabels,
  expectedMonthlyVolumes,
  onboardingCountries,
  ownerRoles,
} from "@suitrade/shared";
import type { DocumentCategory } from "@suitrade/shared";
import type { BusinessOwnerProfile, OnboardingProfile, OnboardingStatus, VerificationEventEntry } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, FileText, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResendEmailButton } from "@/features/auth/email-verification";
import { BusinessNav } from "@/features/businesses/business-nav";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { VerificationBadge } from "@/features/businesses/verification-badge";

const ACCEPTED = ["application/pdf", "image/jpeg", "image/png"];
const MAX_BYTES = 5 * 1024 * 1024;

function errorText(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  const details = error.details;
  if (details && typeof details === "object" && "problems" in details && Array.isArray(details.problems)) {
    return `${error.message}: ${details.problems.join("; ")}`;
  }
  if (Array.isArray(details) && details.length > 0) {
    const first = details[0] as { path?: string; message?: string };
    return first.path ? `${first.path}: ${first.message ?? error.message}` : (first.message ?? error.message);
  }
  return error.message;
}

/** "12.5" -> 1250 basis points, using integers only. Returns null for invalid input. */
function percentToBasisPoints(value: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const basisPoints = whole * 100 + fraction;
  return basisPoints >= 1 && basisPoints <= 10_000 ? basisPoints : null;
}

function basisPointsToPercent(value: number): string {
  const fraction = value % 100;
  return fraction === 0 ? `${Math.floor(value / 100)} %` : `${Math.floor(value / 100)}.${String(fraction).padStart(2, "0")} %`;
}

function Section({ step, title, done, children }: { step: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-center gap-3">
        <span
          className={`flex size-7 items-center justify-center rounded-full text-sm font-medium ${done ? "bg-primary text-primary-foreground" : "bg-muted"}`}
          aria-hidden
        >
          {done ? <Check className="size-4" /> : step}
        </span>
        <h2 className="font-medium">
          {title}
          <span className="sr-only">{done ? " (complete)" : " (to do)"}</span>
        </h2>
      </div>
      {children}
    </Card>
  );
}

type ProfileDraft = Record<keyof OnboardingProfile, string>;

function toDraft(profile: OnboardingProfile): ProfileDraft {
  return {
    businessName: profile.businessName,
    legalName: profile.legalName,
    tradingName: profile.tradingName ?? "",
    registrationNumber: profile.registrationNumber ?? "",
    businessType: profile.businessType,
    industry: profile.industry ?? "",
    country: profile.country,
    operatingCountries: profile.operatingCountries.join(", "),
    businessAddress: profile.businessAddress ?? "",
    city: profile.city ?? "",
    contactEmail: profile.contactEmail ?? "",
    contactPhone: profile.contactPhone ?? "",
    website: profile.website ?? "",
    description: profile.description ?? "",
    expectedMonthlyVolume: profile.expectedMonthlyVolume ?? "",
    mainActivities: profile.mainActivities ?? "",
  };
}

const TEXT_FIELDS: Array<{ key: keyof ProfileDraft; label: string; hint?: string; type?: string }> = [
  { key: "businessName", label: "Business name" },
  { key: "legalName", label: "Registered legal name", hint: "As it appears on the certificate of registration" },
  { key: "tradingName", label: "Trading name (optional)" },
  { key: "registrationNumber", label: "Registration number" },
  { key: "businessType", label: "Business type", hint: "For example: private limited company, sole proprietorship" },
  { key: "industry", label: "Industry" },
  { key: "operatingCountries", label: "Countries of operation", hint: "Two-letter codes separated by commas, for example UG, KE" },
  { key: "businessAddress", label: "Business address" },
  { key: "city", label: "City" },
  { key: "contactEmail", label: "Contact email", type: "email" },
  { key: "contactPhone", label: "Contact phone", hint: "With country code, for example +256…", type: "tel" },
  { key: "website", label: "Website (optional)", type: "url" },
];

function ProfileForm({ businessId, status }: { businessId: string; status: OnboardingStatus }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ProfileDraft>(() => toDraft(status.profile));
  const save = useMutation({
    mutationFn: () =>
      api<{ onboarding: OnboardingStatus }>("/api/onboarding/profile", {
        method: "PATCH",
        body: JSON.stringify({
          businessId,
          businessName: draft.businessName,
          legalName: draft.legalName,
          tradingName: draft.tradingName,
          registrationNumber: draft.registrationNumber,
          businessType: draft.businessType,
          industry: draft.industry,
          country: draft.country,
          operatingCountries: draft.operatingCountries
            .split(",")
            .map((code) => code.trim())
            .filter(Boolean),
          businessAddress: draft.businessAddress,
          city: draft.city,
          contactEmail: draft.contactEmail,
          contactPhone: draft.contactPhone,
          website: draft.website,
          description: draft.description,
          expectedMonthlyVolume: draft.expectedMonthlyVolume || null,
          mainActivities: draft.mainActivities,
        }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(["onboarding", businessId], data);
      toast.success("Business details saved");
    },
    onError: (error) => toast.error(errorText(error, "The details could not be saved")),
  });
  const disabled = !status.editable || save.isPending;

  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      {TEXT_FIELDS.map((field) => (
        <div key={field.key} className="space-y-1.5">
          <Label htmlFor={`profile-${field.key}`}>{field.label}</Label>
          <Input
            id={`profile-${field.key}`}
            type={field.type ?? "text"}
            value={draft[field.key]}
            disabled={disabled}
            onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
          />
          {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
        </div>
      ))}
      <div className="space-y-1.5">
        <Label htmlFor="profile-country">Country of registration</Label>
        <select
          id="profile-country"
          className="h-10 w-full rounded-md border bg-card px-3 text-sm"
          value={draft.country}
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, country: event.target.value })}
        >
          {onboardingCountries.some((country) => country.code === draft.country) ? null : (
            <option value={draft.country}>{draft.country} (onboarding not available yet)</option>
          )}
          {onboardingCountries.map((country) => (
            <option key={country.code} value={country.code}>
              {country.name}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="profile-volume">Expected monthly volume</Label>
        <select
          id="profile-volume"
          className="h-10 w-full rounded-md border bg-card px-3 text-sm"
          value={draft.expectedMonthlyVolume}
          disabled={disabled}
          onChange={(event) => setDraft({ ...draft, expectedMonthlyVolume: event.target.value })}
        >
          <option value="">Choose a range</option>
          {expectedMonthlyVolumes.map((volume) => (
            <option key={volume} value={volume}>
              {expectedMonthlyVolumeLabels[volume]}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="profile-activities">Main business activities</Label>
        <textarea
          id="profile-activities"
          className="min-h-20 w-full rounded-md border bg-card px-3 py-2 text-sm"
          value={draft.mainActivities}
          disabled={disabled}
          maxLength={1000}
          onChange={(event) => setDraft({ ...draft, mainActivities: event.target.value })}
        />
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="profile-description">Description (optional)</Label>
        <textarea
          id="profile-description"
          className="min-h-20 w-full rounded-md border bg-card px-3 py-2 text-sm"
          value={draft.description}
          disabled={disabled}
          maxLength={1000}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        />
      </div>
      {status.editable ? (
        <div className="sm:col-span-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving" : "Save details"}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function OwnerRow({ businessId, owner, editable }: { businessId: string; owner: BusinessOwnerProfile; editable: boolean }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api(`/api/onboarding/owners/${owner.id}?businessId=${businessId}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["onboarding", businessId] }),
    onError: (error) => toast.error(errorText(error, "The person could not be removed")),
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div>
        <p className="text-sm font-medium">{owner.fullName}</p>
        <p className="text-xs text-muted-foreground">
          {owner.roles.map((role) => role.toLowerCase()).join(", ")}
          {owner.ownershipBasisPoints !== null ? ` · ${basisPointsToPercent(owner.ownershipBasisPoints)}` : ""}
          {owner.isBeneficialOwner ? " · beneficial owner" : ""}
        </p>
      </div>
      {editable ? (
        <Button type="button" size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>
          <Trash2 className="size-4" aria-hidden />
          Remove
        </Button>
      ) : null}
    </li>
  );
}

function OwnersSection({ businessId, status }: { businessId: string; status: OnboardingStatus }) {
  const queryClient = useQueryClient();
  const [fullName, setFullName] = useState("");
  const [roles, setRoles] = useState<string[]>(["DIRECTOR"]);
  const [percent, setPercent] = useState("");
  const [beneficial, setBeneficial] = useState(false);
  const add = useMutation({
    mutationFn: () => {
      const basisPoints = percent.trim() ? percentToBasisPoints(percent) : null;
      if (percent.trim() && basisPoints === null) throw new Error("Enter ownership between 0.01 and 100, up to two decimals");
      return api("/api/onboarding/owners", {
        method: "POST",
        body: JSON.stringify({ businessId, fullName, roles, ownershipBasisPoints: basisPoints, isBeneficialOwner: beneficial }),
      });
    },
    onSuccess: async () => {
      setFullName("");
      setPercent("");
      setBeneficial(false);
      await queryClient.invalidateQueries({ queryKey: ["onboarding", businessId] });
    },
    onError: (error) => toast.error(error instanceof ApiError ? errorText(error, "") : (error as Error).message),
  });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        List the directors, signatories and anyone who owns part of the business. Total declared ownership:{" "}
        {basisPointsToPercent(status.ownershipBasisPointsTotal)}.
      </p>
      {status.owners.length ? (
        <ul className="divide-y border-y">
          {status.owners.map((owner) => (
            <OwnerRow key={owner.id} businessId={businessId} owner={owner} editable={status.editable} />
          ))}
        </ul>
      ) : null}
      {status.editable ? (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="owner-name">Full name</Label>
            <Input id="owner-name" value={fullName} onChange={(event) => setFullName(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="owner-percent">Ownership % (optional)</Label>
            <Input id="owner-percent" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} />
          </div>
          <fieldset className="space-y-1.5 sm:col-span-2">
            <legend className="text-sm font-medium">Roles</legend>
            <div className="flex flex-wrap gap-4">
              {ownerRoles.map((role) => (
                <label key={role} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={roles.includes(role)}
                    onChange={(event) => setRoles(event.target.checked ? [...roles, role] : roles.filter((item) => item !== role))}
                  />
                  {role.charAt(0) + role.slice(1).toLowerCase()}
                </label>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={beneficial} onChange={(event) => setBeneficial(event.target.checked)} />
                Beneficial owner
              </label>
            </div>
          </fieldset>
          <div>
            <Button type="submit" variant="outline" disabled={add.isPending || fullName.trim().length < 2 || roles.length === 0}>
              Add person
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function DocumentsSection({ businessId, status }: { businessId: string; status: OnboardingStatus }) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<DocumentCategory>(
    (status.missingDocuments[0] as DocumentCategory | undefined) ?? "REGISTRATION_CERTIFICATE",
  );
  const upload = useMutation({
    mutationFn: (file: File) =>
      api(
        `/api/onboarding/documents?businessId=${businessId}&category=${category}&fileName=${encodeURIComponent(file.name)}`,
        { method: "POST", body: file, headers: { "content-type": file.type } },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["onboarding", businessId] });
      toast.success("Document uploaded");
    },
    onError: (error) => toast.error(errorText(error, "Upload failed")),
  });
  const remove = useMutation({
    mutationFn: (documentId: string) => api(`/api/onboarding/documents/${documentId}?businessId=${businessId}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["onboarding", businessId] }),
    onError: (error) => toast.error(errorText(error, "The document could not be deleted")),
  });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        SuiTrade Africa asks for these documents before a manual review. This is our review policy, not a statement of what the
        law requires. PDF, JPEG or PNG, up to 5 MB. Files are stored privately and only you, your administrators and reviewers
        can open them.
      </p>
      <ul className="space-y-1 text-sm">
        {status.requiredDocuments.map((required) => (
          <li key={required} className="flex items-center gap-2">
            {status.missingDocuments.includes(required) ? (
              <CircleAlert className="size-4 text-warning" aria-hidden />
            ) : (
              <Check className="size-4 text-success" aria-hidden />
            )}
            {documentCategoryLabels[required as DocumentCategory] ?? required}
            <span className="sr-only">{status.missingDocuments.includes(required) ? " (missing)" : " (uploaded)"}</span>
          </li>
        ))}
      </ul>
      {status.documents.length ? (
        <ul className="divide-y border-y">
          {status.documents.map((document) => (
            <li key={document.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{document.fileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {documentCategoryLabels[document.category as DocumentCategory] ?? document.category}
                    {document.scanStatus === "NOT_SCANNED" ? " · not malware-scanned" : ` · scan: ${document.scanStatus.toLowerCase()}`}
                    {document.submitted ? " · submitted" : " · draft"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <a
                  className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                  href={`/api/businesses/${businessId}/verification/documents/${document.id}/content`}
                >
                  Download
                </a>
                {status.editable && !document.submitted ? (
                  <Button type="button" size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(document.id)}>
                    <Trash2 className="size-4" aria-hidden />
                    Delete
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {status.editable ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="document-category">Document type</Label>
            <select
              id="document-category"
              className="h-10 rounded-md border bg-card px-3 text-sm"
              value={category}
              onChange={(event) => setCategory(event.target.value as DocumentCategory)}
            >
              {documentCategories.map((item) => (
                <option key={item} value={item}>
                  {documentCategoryLabels[item]}
                </option>
              ))}
            </select>
          </div>
          <input
            ref={input}
            type="file"
            className="sr-only"
            accept={ACCEPTED.join(",")}
            aria-label="Choose a document to upload"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (!ACCEPTED.includes(file.type)) toast.error("Use a PDF, JPEG or PNG file");
              else if (file.size === 0 || file.size > MAX_BYTES) toast.error("Files must be under 5 MB");
              else upload.mutate(file);
            }}
          />
          <Button type="button" variant="outline" disabled={upload.isPending} onClick={() => input.current?.click()}>
            <Upload className="size-4" aria-hidden />
            {upload.isPending ? "Uploading" : "Upload document"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SubmitSection({ businessId, status }: { businessId: string; status: OnboardingStatus }) {
  const queryClient = useQueryClient();
  const [confirmed, setConfirmed] = useState(false);
  const submit = useMutation({
    mutationFn: () => api("/api/onboarding/submit", { method: "POST", body: JSON.stringify({ businessId, confirmAccuracy: true }) }),
    onSuccess: async () => {
      setConfirmed(false);
      await queryClient.invalidateQueries({ queryKey: ["onboarding", businessId] });
      await queryClient.invalidateQueries({ queryKey: ["onboarding-history", businessId] });
      toast.success("Submitted for manual review. The business is not verified yet.");
    },
    onError: (error) => toast.error(errorText(error, "Submission failed")),
  });
  const canSubmit = status.verificationStatus === "IN_PROGRESS" || status.verificationStatus === "REQUIRES_MORE_INFORMATION";
  if (!canSubmit) {
    return (
      <p className="text-sm text-muted-foreground">
        {status.verificationStatus === "APPROVED"
          ? "A reviewer approved this business."
          : status.verificationStatus === "NOT_STARTED"
            ? "Start by saving your business details."
            : status.verificationStatus === "REJECTED"
              ? "Update your details and documents to start a new submission."
              : "Your submission is with a reviewer. You will be able to edit again if they ask for more information."}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I confirm the information and documents are accurate and that I am authorised to submit them for this business.
      </label>
      <Button type="button" disabled={!confirmed || submit.isPending} onClick={() => submit.mutate()}>
        {submit.isPending ? "Submitting" : status.verificationStatus === "REQUIRES_MORE_INFORMATION" ? "Resubmit for review" : "Submit for review"}
      </Button>
      <p className="text-xs text-muted-foreground">
        Submitting asks for a manual review. It does not verify the business, and approval is not a licence or regulatory
        approval.
      </p>
    </div>
  );
}

function History({ businessId }: { businessId: string }) {
  const history = useQuery({
    queryKey: ["onboarding-history", businessId],
    queryFn: () => api<{ events: VerificationEventEntry[] }>(`/api/onboarding/history?businessId=${businessId}`),
  });
  if (!history.data?.events.length) return null;
  return (
    <Card className="space-y-3 p-5">
      <h2 className="font-medium">History</h2>
      <ol className="space-y-2 text-sm">
        {history.data.events.map((event) => (
          <li key={event.id}>
            <span className="text-muted-foreground">{new Date(event.createdAt).toLocaleString()}</span> ·{" "}
            {event.toStatus.replaceAll("_", " ").toLowerCase()} by {event.actorType.toLowerCase()}
            {event.note ? <span className="block text-muted-foreground">{event.note}</span> : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

export function OnboardingView({ businessId }: { businessId: string }) {
  const status = useQuery({
    queryKey: ["onboarding", businessId],
    queryFn: () => api<{ onboarding: OnboardingStatus }>(`/api/onboarding/status?businessId=${businessId}`),
    select: (data) => data.onboarding,
  });
  const data = status.data;

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Onboarding</p>
      <h1 className="mt-2 font-serif text-4xl">Merchant onboarding</h1>
      <BusinessNav businessId={businessId} />
      <div className="mt-6 space-y-4">
        {status.isLoading ? <PageSkeleton /> : null}
        {status.isError ? <PageError message={errorText(status.error, "Onboarding could not be loaded")} /> : null}
        {data ? (
          <>
            <Card className="space-y-3 p-5">
              <div className="flex flex-wrap items-center gap-3">
                <VerificationBadge status={data.verificationStatus} />
                <Badge tone={data.readiness.state === "READY" ? "success" : data.readiness.state === "BLOCKED" ? "danger" : "neutral"}>
                  {data.readiness.mode === "production" ? "Production" : "Testnet demonstration"} ·{" "}
                  {data.readiness.state.replaceAll("_", " ").toLowerCase()}
                </Badge>
              </div>
              <p className="text-sm">{data.readiness.summary}</p>
              {data.requestedInformation ? (
                <p role="alert" className="text-sm text-warning">
                  A reviewer asked for more information: {data.requestedInformation}
                </p>
              ) : null}
              {data.rejectionReason ? (
                <p role="alert" className="text-sm text-destructive">
                  Rejected: {data.rejectionReason}
                </p>
              ) : null}
            </Card>

            <Section step={1} title="Confirm your email" done={data.emailVerified}>
              {data.emailVerified ? (
                <p className="text-sm text-muted-foreground">Your email address is confirmed.</p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">We sent a link when you registered. Confirm it before submitting.</p>
                  <ResendEmailButton />
                </>
              )}
            </Section>

            <Section step={2} title="Business details" done={data.missingProfileFields.length === 0}>
              {data.missingProfileFields.length ? (
                <p className="text-sm text-muted-foreground">Still needed: {data.missingProfileFields.join(", ")}.</p>
              ) : null}
              <ProfileForm key={data.verificationStatus} businessId={businessId} status={data} />
            </Section>

            <Section step={3} title="Owners, directors and signatories" done={data.owners.length > 0}>
              <OwnersSection businessId={businessId} status={data} />
            </Section>

            <Section step={4} title="Documents" done={data.missingDocuments.length === 0}>
              <DocumentsSection businessId={businessId} status={data} />
            </Section>

            <Section step={5} title="Submit for review" done={["SUBMITTED", "UNDER_REVIEW", "APPROVED"].includes(data.verificationStatus)}>
              <SubmitSection businessId={businessId} status={data} />
            </Section>

            <Section step={6} title="Activation checklist" done={data.readiness.state === "READY"}>
              <p className="text-sm text-muted-foreground">
                Worked out by the server. Payments stay off until every check passes.{" "}
                <Link href={`/businesses/${businessId}/wallets`} className="font-medium text-primary underline-offset-4 hover:underline">
                  Manage wallets
                </Link>
              </p>
              <ul className="space-y-2">
                {data.readiness.checks.map((check) => (
                  <li key={check.key} className="flex items-start gap-2 text-sm">
                    {check.passed ? (
                      <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                    ) : (
                      <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                    )}
                    <span>
                      <span className="font-medium">{check.label}</span>
                      <span className="sr-only">{check.passed ? " (passed)" : " (not yet)"}</span>
                      <span className="block text-muted-foreground">{check.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Section>

            {data.providerSessions.length ? (
              <Card className="space-y-2 p-5">
                <h2 className="font-medium">Automated verification</h2>
                {data.providerSessions.map((session) => (
                  <p key={session.id} className="text-sm">
                    {session.simulated ? (
                      <Badge tone="warning" className="mr-2">
                        Simulated, not a real verification
                      </Badge>
                    ) : null}
                    {session.provider}: {session.status.replaceAll("_", " ").toLowerCase()}
                  </p>
                ))}
              </Card>
            ) : null}

            <History businessId={businessId} />
          </>
        ) : null}
      </div>
    </div>
  );
}
